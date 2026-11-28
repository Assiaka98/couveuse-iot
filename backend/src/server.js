import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "http";
import path from "path";
import { fileURLToPath } from "url";
import env from "./config/env.js";
import db from "./config/mongo.js";
import apiRoutes from "./routes/api.js";
import exportRoutes from "./routes/exportRoutes.js";
import { flushBuffer, startFlushInterval } from "./pipelines/telemetryPipeline.js";
import { startRollupInterval } from "./pipelines/hourlyRollupJob.js";
import { createLiveSocketController, setLiveEmitter } from "./sockets/liveStream.js";
import { analyzeTrend, recommendActions, summarizeState } from "./services/aiAdvisor.js";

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

app.use(express.json({ limit: "1mb" }));
app.use("/api", apiRoutes);
app.use("/api", exportRoutes);
app.use(express.static(FRONTEND_DIR));
app.use("/assets", express.static(path.join(FRONTEND_DIR, "assets")));

export function pushLive(payload) {
  return liveSockets.pushLive(payload);
}

export function setWsHolder(socket) {
  return liveSockets.setWsHolder(socket);
}

wss.on("connection", (ws) => {
  liveSockets.handleConnection(ws);
});

async function start() {
  console.log("[server] démarrage...");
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

  setLiveEmitter((type, payload) => {
    liveSockets.broadcast(type, payload);
  });

  httpServer.listen(PORT, () => {
    console.log("[server] Express + WebSockets sur http://localhost:" + PORT);
    console.log("[server] API : http://localhost:" + PORT + "/api/telemetry (POST)");
    console.log("[server] Export : http://localhost:" + PORT + "/api/export/excel");
    console.log("[server] Frontend : http://localhost:" + PORT + "/index.html");
  });

  process.on("SIGINT", async () => {
    await flushBuffer().catch(() => {});
    if (db && typeof db.close === "function") {
      await db.close().catch(() => {});
    }
    await new Promise((resolve) => httpServer.close(resolve));
    process.exit(0);
  });
}

async function aiTendance(telemetry, batch) {
  const { data } = await analyzeTrend(telemetry, batch);
  return { data };
}

async function aiRecommandations(telemetry, batch) {
  return recommendActions(telemetry, batch);
}

async function aiResume(telemetry, batch) {
  return summarizeState(telemetry, batch);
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
