import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "http";
import path from "path";
import { fileURLToPath } from "url";
import env from "./config/env.js";
import db from "./config/mongo.js";
import apiRoutes from "./routes/api.js";
import exportRoutes from "./routes/exportRoutes.js";
import { createAiRouter } from "./routes/aiRoutes.js";
import { generateIncubatorAdvice } from "./services/aiAdvisor.js";
import { flushBuffer, startFlushInterval } from "./pipelines/telemetryPipeline.js";
import { startRollupInterval } from "./pipelines/hourlyRollupJob.js";
import { createLiveSocketController, setLiveEmitter } from "./sockets/liveStream.js";
import {
  updatePresence,
  getDeviceStatus,
  startWatchdog,
  stopWatchdog,
  setDeviceStatusEmitter,
  DEFAULT_DEVICE_ID,
  DEVICE_STATUS_EVENT,
} from "./services/devicePresence.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const FRONTEND_DIR = path.join(ROOT, "frontend");

const app = express();
const httpServer = createServer(app);
const wsClients = new Set();
const wsHolder = { socket: null };
const wss = new WebSocketServer({ server: httpServer });
const wsHolderSet = wsHolder;
const liveSockets = createLiveSocketController({ wss, clients: wsClients, holder: wsHolder });
const PORT = env.PORT || 3000;

// Câble l'émission des événements device_status vers tous les clients WebSocket connectés.
setDeviceStatusEmitter((payload) => liveSockets.broadcast(payload.type, payload));

// --- CORS middleware (configurable via env.CORS_ORIGIN) ---
function corsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  const allowed = env.CORS_ORIGIN.includes('*') || (origin && env.CORS_ORIGIN.includes(origin));
  if (allowed && origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Device-Key');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
}
app.use(corsMiddleware);

app.use(express.json({ limit: "1mb" }));
app.use("/api", apiRoutes);
app.use("/api", exportRoutes);
app.use(express.static(FRONTEND_DIR));
app.use("/assets", express.static(path.join(FRONTEND_DIR, "assets")));
app.use("/api/ai", createAiRouter({
  db,
  onAdvice: (advice) => liveSockets.broadcast("ai_advice", advice),
}));

// --- Health & Readiness endpoints ---
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
});

app.get('/ready', async (req, res) => {
  try {
    // Vérifie connexion MongoDB
    await db.client.db().command({ ping: 1 });
    res.json({ status: 'ready', mongo: 'connected', timestamp: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({ status: 'not ready', mongo: 'disconnected', error: err.message });
  }
});

export function pushLive(payload) {
  return liveSockets.pushLive(payload);
}

export function setWsHolder(socket) {
  return liveSockets.setWsHolder(socket);
}

// --- WebSocket Origin verification ---
wss.on("connection", (ws, req) => {
  const origin = req.headers.origin;
  const allowed = env.ALLOWED_WS_ORIGINS.includes('*') || (origin && env.ALLOWED_WS_ORIGINS.includes(origin));
  if (!allowed) {
    console.warn('[ws] Connexion refusée - Origin non autorisée:', origin);
    ws.close(4001, 'Origin not allowed');
    return;
  }
  liveSockets.handleConnection(ws);

  // Envoie immédiatement l'état courant de présence de l'ESP32 au nouveau client,
  // afin que le dashboard affiche le bon statut matériel sans attendre une trame.
  try {
    const status = getDeviceStatus(DEFAULT_DEVICE_ID);
    if (ws.readyState === 1) {
      ws.send(
        JSON.stringify({
          type: DEVICE_STATUS_EVENT,
          deviceId: status.deviceId,
          online: status.online,
          lastTelemetryAt: status.lastTelemetryAt,
          transition: null,
          initial: true,
        })
      );
    }
  } catch (err) {
    console.error("[ws] échec envoi état courant device_status", err?.message);
  }
});

async function start() {
  console.log("[server] démarrage...");

  // Handlers d'erreurs non capturées
  process.on('unhandledRejection', (reason) => {
    console.error('[server] unhandledRejection:', reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('[server] uncaughtException:', err);
    // On ne fait pas process.exit(1) ici pour éviter les crashes en cascade,
    // mais en prod un redémarrage supervisé (systemd, PM2, k8s) est attendu.
  });

  try {
    if (db && typeof db.connect === "function") {
      await db.connect();
    }
    console.log("[server] connexion MongoDB OK");
  } catch (err) {
    console.error("[server] échec connexion MongoDB", err.message);
    process.exit(1);
  }

  startFlushInterval(3000);
  startRollupInterval(15 * 60 * 1000);
  startWatchdog();

  setLiveEmitter((type, payload) => {
    liveSockets.broadcast(type, payload);
  });

  // Bind explicite sur 0.0.0.0 pour exposition conteneur / reverse proxy
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log("[server] Express + WebSockets sur http://0.0.0.0:" + PORT);
    console.log("[server] API : http://0.0.0.0:" + PORT + "/api/telemetry (POST)");
    console.log("[server] Health : http://0.0.0.0:" + PORT + "/health");
    console.log("[server] Ready : http://0.0.0.0:" + PORT + "/ready");
    console.log("[server] IA : http://0.0.0.0:" + PORT + "/api/ai/advise (POST)");
    console.log("[server] Export : http://0.0.0.0:" + PORT + "/api/export/excel");
    console.log("[server] Frontend : http://0.0.0.0:" + PORT + "/index.html");
  });

  process.on("SIGINT", async () => {
    stopWatchdog();
    await flushBuffer().catch(() => {});
    if (db && typeof db.close === "function") {
      await db.close().catch(() => {});
    }
    await new Promise((resolve) => httpServer.close(resolve));
    process.exit(0);
  });
}

async function aiTendance(telemetry, batch) {
  const advice = await generateIncubatorAdvice({
    db,
    batchId: batch?.batchId || batch?.id,
    deviceId: telemetry?.deviceId,
    species: batch?.species,
  });
  return { data: advice.summary, advice };
}

async function aiRecommandations(telemetry, batch) {
  const advice = await generateIncubatorAdvice({
    db,
    batchId: batch?.batchId || batch?.id,
    deviceId: telemetry?.deviceId,
    species: batch?.species,
  });
  return advice.recommendations;
}

async function aiResume(telemetry, batch) {
  const advice = await generateIncubatorAdvice({
    db,
    batchId: batch?.batchId || batch?.id,
    deviceId: telemetry?.deviceId,
    species: batch?.species,
  });
  return advice.summary;
}

const aiSchedule = { tendance: aiTendance, recommandations: aiRecommandations, resume: aiResume };

export { aiTendance, aiRecommandations, aiResume, aiSchedule, wss, wsHolderSet };
export default app;

if (import.meta.url === "file://" + process.argv[1]) {
  start().catch((err) => {
    console.error("[server] démarrage échoué", err.message);
    process.exit(1);
  });
}