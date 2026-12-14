/**
 * @file backend/src/services/devicePresence.js
 * @desc Suivi de présence (heartbeat) des boîtiers ESP32 — Sangué.
 *
 * Distingue la connexion WebSocket du navigateur (lien client <-> serveur)
 * de l'activité réelle du matériel ESP32 (trames POST /api/telemetry).
 *
 * - À chaque trame de télémétrie validée (HTTP 201), on rafraîchit
 *   lastSeenMs (Date.now()) et lastTelemetryAt (ISO 8601) pour le deviceId.
 * - Un watchdog (setInterval, 5000 ms) bascule online = false dès que
 *   Date.now() - lastSeenMs dépasse DEVICE_OFFLINE_TIMEOUT_MS (défaut 25000 ms).
 * - Les changements d'état sont diffusés en WebSocket à tous les clients
 *   connectés : { type: "device_status", deviceId, online, lastTelemetryAt, transition }.
 * - L'état courant est envoyé immédiatement à tout nouveau client WebSocket.
 */

const DEFAULT_DEVICE_ID = "ESP32-SANGUE-01";
const DEFAULT_TIMEOUT_MS = 25000;
const WATCHDOG_INTERVAL_MS = 5000;

export const DEVICE_STATUS_EVENT = "device_status";
export { DEFAULT_DEVICE_ID };

/**
 * Registre de présence par deviceId.
 * {
 *   deviceId: string,
 *   online: boolean,
 *   lastTelemetryAt: string | null,   // ISO 8601
 *   lastSeenMs: number | null,        // Date.now() de la dernière trame valide
 *   transition: string | null         // 'online' | 'offline' | 'heartbeat' | null
 * }
 */
const devices = new Map();

let watchdogTimer = null;
let started = false;

/**
 * Fonction d'émission WebSocket vers tous les clients connectés.
 * Câblée depuis server.js sur liveSockets.broadcast.
 * @type {(payload: object) => void | null}
 */
let emitDeviceStatus = null;

function resolveTimeoutMs() {
  const value = Number(process.env.DEVICE_OFFLINE_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}

function getOrCreate(deviceId) {
  let entry = devices.get(deviceId);
  if (!entry) {
    entry = {
      deviceId,
      online: false,
      lastTelemetryAt: null,
      lastSeenMs: null,
      transition: null,
    };
    devices.set(deviceId, entry);
  }
  return entry;
}

/**
 * Envoie un événement device_status à tous les clients WebSocket connectés.
 * @param {object} payload
 */
function broadcastStatus(payload) {
  if (typeof emitDeviceStatus !== "function") return;
  try {
    emitDeviceStatus(payload);
  } catch (err) {
    console.error("[devicePresence] échec de diffusion device_status", err?.message);
  }
}

/**
 * Rafraîchit la présence d'un appareil après réception d'une trame de télémétrie valide.
 * Doit être appelé uniquement quand la requête HTTP aboutit (200 / 201).
 *
 * @param {string} [deviceId=DEFAULT_DEVICE_ID]
 * @returns {object} l'entrée de présence mise à jour
 */
export function updatePresence(deviceId = DEFAULT_DEVICE_ID) {
  const now = Date.now();
  const entry = getOrCreate(deviceId);
  const wasOnline = entry.online;

  entry.lastSeenMs = now;
  entry.lastTelemetryAt = new Date(now).toISOString();
  entry.online = true;

  let transition = "heartbeat";
  if (!wasOnline) transition = "online";
  entry.transition = transition;

  broadcastStatus({
    type: DEVICE_STATUS_EVENT,
    deviceId: entry.deviceId,
    online: true,
    lastTelemetryAt: entry.lastTelemetryAt,
    transition,
  });

  return entry;
}

/**
 * Retourne le statut courant d'un appareil.
 * @param {string} [deviceId=DEFAULT_DEVICE_ID]
 * @returns {{ deviceId, online, lastTelemetryAt, ageMs }}
 */
export function getDeviceStatus(deviceId = DEFAULT_DEVICE_ID) {
  const entry = devices.get(deviceId);
  if (!entry) {
    return { deviceId, online: false, lastTelemetryAt: null, ageMs: null };
  }
  return {
    deviceId: entry.deviceId,
    online: entry.online,
    lastTelemetryAt: entry.lastTelemetryAt,
    ageMs: entry.lastSeenMs != null ? Date.now() - entry.lastSeenMs : null,
  };
}

/**
 * Retourne le statut de tous les appareils suivis.
 * @returns {Array<{ deviceId, online, lastTelemetryAt, ageMs }>}
 */
export function getAllDeviceStatuses() {
  return [...devices.values()].map((entry) => ({
    deviceId: entry.deviceId,
    online: entry.online,
    lastTelemetryAt: entry.lastTelemetryAt,
    ageMs: entry.lastSeenMs != null ? Date.now() - entry.lastSeenMs : null,
  }));
}

/**
 * Vérifie chaque appareil et bascule online = false si le délai d'expiration
 * est dépassé depuis sa dernière trame. Émet un événement 'offline' par appareil
 * concerné (une seule fois, sur la transition).
 */
function checkWatchdog() {
  const now = Date.now();
  const timeoutMs = resolveTimeoutMs();

  for (const entry of devices.values()) {
    if (entry.lastSeenMs == null) continue;
    const stale = now - entry.lastSeenMs > timeoutMs;
    if (stale && entry.online) {
      entry.online = false;
      entry.transition = "offline";
      broadcastStatus({
        type: DEVICE_STATUS_EVENT,
        deviceId: entry.deviceId,
        online: false,
        lastTelemetryAt: entry.lastTelemetryAt,
        transition: "offline",
      });
    }
  }
}

/**
 * Démarre le watchdog de présence (vérification toutes les 5000 ms).
 * Idempotent.
 */
export function startWatchdog() {
  if (started) return;
  started = true;
  // Vérification immédiate au démarrage (cas: appareil déjà absent depuis longtemps)
  checkWatchdog();
  watchdogTimer = setInterval(checkWatchdog, WATCHDOG_INTERVAL_MS);
  console.log(
    `[devicePresence] watchdog démarré (intervalle ${WATCHDOG_INTERVAL_MS} ms, timeout ${resolveTimeoutMs()} ms)`
  );
}

/**
 * Arrête le watchdog de présence.
 */
export function stopWatchdog() {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  started = false;
}

/**
 * Câble la fonction d'émission WebSocket (ex: liveSockets.broadcast).
 * @param {(payload: object) => void} fn
 */
export function setDeviceStatusEmitter(fn) {
  emitDeviceStatus = typeof fn === "function" ? fn : null;
}

export default {
  DEFAULT_DEVICE_ID,
  DEVICE_STATUS_EVENT,
  updatePresence,
  getDeviceStatus,
  getAllDeviceStatuses,
  startWatchdog,
  stopWatchdog,
  setDeviceStatusEmitter,
};
