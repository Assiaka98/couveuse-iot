/**
 * @file backend/src/routes/api.js
 * @desc Routes API Express : ingestion de télémétrie (/api/telemetry), d'alertes, lot/statut.
 */
import express from 'express';
import { ValidationError, validatePayload, addToBuffer } from '../pipelines/telemetryPipeline.js';
import db from '../config/mongo.js';
import env from '../config/env.js';
import {
  updatePresence,
  getDeviceStatus,
  DEFAULT_DEVICE_ID,
} from '../services/devicePresence.js';

const router = express.Router();

const TELEMETRY_TEMP_MIN_C = Number.isFinite(Number(process.env.TELEMETRY_TEMP_MIN_C))
  ? Number(process.env.TELEMETRY_TEMP_MIN_C)
  : 0;
const TELEMETRY_TEMP_MAX_C = Number.isFinite(Number(process.env.TELEMETRY_TEMP_MAX_C))
  ? Number(process.env.TELEMETRY_TEMP_MAX_C)
  : 50;

function isFiniteTempInRange(value) {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= TELEMETRY_TEMP_MIN_C &&
    value <= TELEMETRY_TEMP_MAX_C
  );
}

function sendError(res, err) {
  const status = err instanceof ValidationError ? err.statusCode : 500;
  res.status(status).json({ error: err.message, code: err.code || 'error' });
}

// Middleware d'authentification par clé device (X-Device-Key)
function requireDeviceKey(req, res, next) {
  const deviceId = req.body?.deviceId || req.headers['x-device-id'];
  const apiKey = req.headers['x-device-key'];

  if (!deviceId || typeof deviceId !== 'string') {
    return res.status(400).json({ error: 'deviceId manquant (body ou header X-Device-Id)', code: 'missing_device_id' });
  }
  if (!apiKey || typeof apiKey !== 'string') {
    return res.status(401).json({ error: 'Clé API manquante (header X-Device-Key)', code: 'missing_api_key' });
  }

  const expectedKey = env.DEVICE_API_KEYS?.[deviceId];
  if (!expectedKey) {
    return res.status(403).json({ error: 'DeviceId inconnu ou non autorisé', code: 'unknown_device' });
  }
  if (apiKey !== expectedKey) {
    return res.status(401).json({ error: 'Clé API invalide', code: 'invalid_api_key' });
  }

  req.authenticatedDeviceId = deviceId;
  next();
}

// POST /api/telemetry - réception d'une trame de télémétrie (protégée par X-Device-Key)
router.post('/telemetry', requireDeviceKey, async (req, res) => {
  try {
    const payload = validatePayload(req.body);

    if (payload.deviceId !== req.authenticatedDeviceId) {
      return sendError(res, new ValidationError("deviceId du payload ne correspond pas à la clé d'authentification"));
    }

    const t = payload.telemetry || {};
    if (t.temperatureC !== undefined && !isFiniteTempInRange(t.temperatureC)) {
      return sendError(
        res,
        new ValidationError(
          `telemetry.temperatureC doit être un nombre entre ${TELEMETRY_TEMP_MIN_C} et ${TELEMETRY_TEMP_MAX_C} °C`
        )
      );
    }
    if (t.tempSht31C !== undefined && t.tempSht31C !== null && !isFiniteTempInRange(t.tempSht31C)) {
      return sendError(
        res,
        new ValidationError(
          `telemetry.tempSht31C doit être un nombre entre ${TELEMETRY_TEMP_MIN_C} et ${TELEMETRY_TEMP_MAX_C} °C`
        )
      );
    }

    const r = await addToBuffer(payload, { source: 'api' });
    res.status(201).json({ ok: true, ...r });

    try {
      updatePresence(req.authenticatedDeviceId);
    } catch (err) {
      console.error('[api] échec mise à jour présence device', err?.message);
    }
  } catch (err) {
    if (err instanceof ValidationError) {
      return sendError(res, err);
    }
    if (err instanceof SyntaxError && !err.code) {
      return sendError(res, new ValidationError('Corps JSON non valide'));
    }
    sendError(res, err);
  }
});

// GET /api/telemetry/last
router.get('/telemetry/last', async (req, res) => {
  try {
    const docs = await db.collection('telemetry_logs').find({}).sort({ timestamp: -1 }).limit(1).toArray();
    res.json({ last: docs[0] ?? null });
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/device/status — statut de présence (heartbeat) du matériel ESP32
router.get('/device/status', (_req, res) => {
  const deviceId = (_req.query && _req.query.deviceId) || DEFAULT_DEVICE_ID;
  res.json(getDeviceStatus(deviceId));
});

// GET /api/batches
router.get('/batches', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const batches = await db.collection('batches').find({}).sort({ createdAt: -1 }).limit(limit).toArray();
    res.json({ batches });
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/batches/:batchId
router.get('/batches/:batchId', async (req, res) => {
  try {
    const batch = await db.collection('batches').findOne({ batchId: req.params.batchId });
    if (!batch) return res.status(404).json({ error: 'Batch introuvable' });
    res.json({ batch });
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/alerts
router.get('/alerts', async (req, res) => {
  try {
    const alerts = await db.collection('alert_events').find({}).sort({ timestamp: -1 }).limit(50).toArray();
    res.json({ alerts });
  } catch (err) {
    sendError(res, err);
  }
});

export default router;