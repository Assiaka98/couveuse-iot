/**
 * @file backend/src/pipelines/telemetryPipeline.js
 * @desc Pipeline d'ingestion et de traitement des trames de télémétrie de l'incubatrice.
 * Validation du payload, calcul des deltas température/humidité, bufferisation et
 * insertion par lots dans MongoDB (collection time-series telemetry_logs).
 */
import env from '../config/env.js';
import db from '../config/mongo.js';
import { emitLive, WS_EVENT_TYPES } from '../sockets/liveStream.js';

const BATCH_SIZE = 500;
const FLUSH_INTERVAL_MS = 3000;

const MIN_TEMPERATURE = 0;
const MAX_TEMPERATURE = 50;
const MIN_HUMIDITY = 10;
const MAX_HUMIDITY = 95;

// Plages pour capteurs bruts et consignes (cohérence firmware config.h)
const MIN_RAW_TEMP = 0;
const MAX_RAW_TEMP = 50;
const MIN_TARGET_TEMP = 35;
const MAX_TARGET_TEMP = 39.5;
const MIN_TARGET_HUM = 35;
const MAX_TARGET_HUM = 85;
const MIN_TURN_ANGLE = 0;
const MAX_TURN_ANGLE = 90;

const buffer = [];
let flushTimer = null;

// Décrit les valeurs d'action (actuators) extraites de la trame validée.
function extractActuators(payload) {
  const a = payload?.actuators;
  if (!a || typeof a !== 'object' || Array.isArray(a)) {
    return { heaterOn: false, humidifierOn: false, fanOn: false, turnerActive: false, nextTurnInSec: null };
  }
  return {
    heaterOn: a.heaterOn === true,
    humidifierOn: a.humidifierOn === true,
    fanOn: a.fanOn === true,
    turnerActive: a.turnerActive === true,
    nextTurnInSec: Number.isFinite(a.nextTurnInSec) ? a.nextTurnInSec : null,
  };
}

export function makeId(ts = Date.now()) {
  return `${ts}-${Math.random().toString(36).slice(2, 9)}`;
}

export function makeAlertId() {
  return `alert-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Vérifie qu'une valeur est un nombre fini dans [min, max].
 */
function isValidNumber(value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  if (min !== undefined && value < min) return false;
  if (max !== undefined && value > max) return false;
  return true;
}

/**
 * Vérifie la structure du payload entrant (contrat JSON unique de l'AGENTS.md).
 * Lance ValidationError si la trame est illégale.
 */
export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

export function validatePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ValidationError('Payload non valide : objet attendu');
  }
  for (const field of ['deviceId', 'timestamp', 'batchId', 'day', 'phase']) {
    if (payload[field] === undefined || payload[field] === null || payload[field] === '') {
      throw new ValidationError(`Champ manquant ou vide : ${field}`);
    }
  }
  if (typeof payload.deviceId !== 'string' || payload.deviceId.trim() === '') {
    throw new ValidationError('deviceId doit être une chaîne non vide');
  }
  if (typeof payload.batchId !== 'string' || payload.batchId.trim() === '') {
    throw new ValidationError('batchId doit être une chaîne non vide');
  }
  if (typeof payload.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(payload.day)) {
    throw new ValidationError('day doit être au format AAAA-MM-JJ');
  }
  if (typeof payload.phase !== 'string' || payload.phase.trim() === '') {
    throw new ValidationError('phase doit être une chaîne non vide');
  }

  const t = payload.telemetry;
  if (!t || typeof t !== 'object' || Array.isArray(t)) {
    throw new ValidationError('telemetry doit être un objet');
  }
  for (const field of ['temperatureC', 'humidityPct']) {
    const min = field === 'temperatureC' ? MIN_TEMPERATURE : MIN_HUMIDITY;
    const max = field === 'temperatureC' ? MAX_TEMPERATURE : MAX_HUMIDITY;
    if (!isValidNumber(t[field], min, max)) {
      throw new ValidationError(`telemetry.${field} doit être un nombre dans la plage autorisée`);
    }
  }
  // Capteurs bruts optionnels (SHT31, DS18B20) — validation de plage si présents et non nuls.
  // null est traité comme absent (capteur en défaut) pour éviter le rejet HTTP 400.
  if (t.tempSht31C !== undefined && t.tempSht31C !== null && !isValidNumber(t.tempSht31C, MIN_RAW_TEMP, MAX_RAW_TEMP)) {
    throw new ValidationError('telemetry.tempSht31C doit être un nombre entre 0 et 50 °C');
  }
  if (t.tempDs18b20C !== undefined && t.tempDs18b20C !== null && !isValidNumber(t.tempDs18b20C, MIN_RAW_TEMP, MAX_RAW_TEMP)) {
    throw new ValidationError('telemetry.tempDs18b20C doit être un nombre entre 0 et 50 °C');
  }
  // Consignes optionnelles
  if (t.targetTempC !== undefined && !isValidNumber(t.targetTempC, MIN_TARGET_TEMP, MAX_TARGET_TEMP)) {
    throw new ValidationError(`telemetry.targetTempC doit être un nombre entre ${MIN_TARGET_TEMP} et ${MAX_TARGET_TEMP} °C`);
  }
  if (t.targetHumidityPct !== undefined && !isValidNumber(t.targetHumidityPct, MIN_TARGET_HUM, MAX_TARGET_HUM)) {
    throw new ValidationError(`telemetry.targetHumidityPct doit être un nombre entre ${MIN_TARGET_HUM} et ${MAX_TARGET_HUM} %`);
  }
  if (t.doorOpen !== undefined && typeof t.doorOpen !== 'boolean') {
    throw new ValidationError('telemetry.doorOpen doit être un booléen');
  }
  if (t.waterLevelLow !== undefined && typeof t.waterLevelLow !== 'boolean') {
    throw new ValidationError('telemetry.waterLevelLow doit être un booléen');
  }
  if (t.sensorDriftWarning !== undefined && typeof t.sensorDriftWarning !== 'boolean') {
    throw new ValidationError('telemetry.sensorDriftWarning doit être un booléen');
  }
  if (t.alarmActive !== undefined && typeof t.alarmActive !== 'boolean') {
    throw new ValidationError('telemetry.alarmActive doit être un booléen');
  }
  // Flags de fiabilité des capteurs bruts (optionnels) — jamais de NaN transmis.
  if (t.tempSht31Ok !== undefined && typeof t.tempSht31Ok !== 'boolean') {
    throw new ValidationError('telemetry.tempSht31Ok doit être un booléen');
  }
  if (t.tempDs18b20Ok !== undefined && typeof t.tempDs18b20Ok !== 'boolean') {
    throw new ValidationError('telemetry.tempDs18b20Ok doit être un booléen');
  }

  const a = payload.actuators;
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    if (a.turnerActive !== undefined && typeof a.turnerActive !== 'boolean') {
      throw new ValidationError('actuators.turnerActive doit être un booléen');
    }
    if (a.nextTurnInSec !== undefined && !Number.isFinite(a.nextTurnInSec)) {
      throw new ValidationError('actuators.nextTurnInSec doit être un nombre');
    }
    if (a.turnerAngleDeg !== undefined && !isValidNumber(a.turnerAngleDeg, MIN_TURN_ANGLE, MAX_TURN_ANGLE)) {
      throw new ValidationError(`actuators.turnerAngleDeg doit être un nombre entre ${MIN_TURN_ANGLE} et ${MAX_TURN_ANGLE}`);
    }
  }
  if (typeof payload.timestamp !== 'number' && Number.isFinite(payload.timestamp) === false && typeof payload.timestamp !== 'string') {
    throw new ValidationError('timestamp doit être un nombre ou une chaîne de date');
  }
  return payload;
}

/**
 * Calcule les deltas de température et d'humidité par rapport au premier message du batch.
 */
export function calculateDeltas(firstTelemetry, currentTelemetry) {
  const tempDelta = Number((currentTelemetry.temperatureC - firstTelemetry.temperatureC).toFixed(2));
  const humDelta = Number((currentTelemetry.humidityPct - firstTelemetry.humidityPct).toFixed(2));
  return makeDeltaResult({
    tempDelta,
    humDelta,
    tempDeltaMsg: tempDelta >= 0 ? `T+${tempDelta}°C` : `T${tempDelta}°C`,
    humDeltaMsg: humDelta >= 0 ? `H+${humDelta}%` : `H${humDelta}%`,
  });
}

/**
 * Met le payload validé dans le buffer et déclenche le flush si nécessaire.
 */
export function addToBuffer(payload, source) {
  const ts = new Date(payload.timestamp).getTime();
  const doc = {
    _id: makeId(ts),
    deviceId: payload.deviceId,
    timestamp: new Date(ts),
    batchId: payload.batchId,
    day: payload.day,
    phase: payload.phase,
    temperatureC: payload.telemetry.temperatureC,
    humidityPct: payload.telemetry.humidityPct,
    doorOpen: payload.telemetry.doorOpen === true,
    waterLevelLow: payload.telemetry.waterLevelLow === true,
    offlineMode: payload.offlineMode === true,
    source,
    ...extractActuators(payload),
  };
  buffer.push(doc);
  if (buffer.length >= BATCH_SIZE) {
    return flushBuffer();
  }
  return Promise.resolve({ inserted: buffer.length, pending: buffer.length });
}

export async function flushBuffer() {
  if (buffer.length === 0) return { inserted: 0 };
  const docs = buffer.splice(0, buffer.length);
  try {
    const r = await db.collection('telemetry_logs').insertMany(docs);
    for (const doc of docs) {
      emitLive(WS_EVENT_TYPES.TELEMETRY, {
        deviceId: doc.deviceId,
        timestamp: doc.timestamp,
        batchId: doc.batchId,
        day: doc.day,
        phase: doc.phase,
        telemetry: {
          temperatureC: doc.temperatureC,
          humidityPct: doc.humidityPct,
          doorOpen: doc.doorOpen === true,
          waterLevelLow: doc.waterLevelLow === true,
        },
        actuators: {
          heaterOn: doc.heaterOn === true,
          humidifierOn: doc.humidifierOn === true,
          fanOn: doc.fanOn === true,
          turnerActive: doc.turnerActive === true,
          nextTurnInSec: doc.nextTurnInSec ?? null,
        },
        offlineMode: doc.offlineMode === true,
        source: doc.source,
      });
    }
    return { inserted: r.insertedCount ?? docs.length, total: docs.length, status: 'flushed' };
  } catch (err) {
    buffer.unshift(...docs);
    throw err;
  }
}

export async function shutdown() {
  if (flushTimer) clearInterval(flushTimer);
  return flushBuffer();
}

export function startFlushInterval(ms = FLUSH_INTERVAL_MS) {
  if (flushTimer) clearInterval(flushTimer);
  flushTimer = setInterval(() => flushBuffer().catch(err => console.error('[telemetry] flush error', err.message)), ms);
}

export default { validatePayload, calculateDeltas, addToBuffer, flushBuffer, startFlushInterval, shutdown };
