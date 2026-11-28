/**
 * @file backend/src/routes/api.js
 * @desc Routes API Express : ingestion de télémétrie (/api/telemetry), d'alertes, lot/statut.
 */
import express from 'express';
import { ValidationError, validatePayload, addToBuffer } from '../pipelines/telemetryPipeline.js';
import db from '../config/mongo.js';

const router = express.Router();

function sendError(res, err) {
  const status = err instanceof ValidationError ? err.statusCode : 500;
  res.status(status).json({ error: err.message, code: err.code || 'error' });
}

// POST /api/telemetry - réception d'une trame de télémétrie
router.post('/telemetry', async (req, res) => {
  try {
    const payload = validatePayload(req.body);
    const r = await addToBuffer(payload, { source: 'api' });
    res.status(201).json({ ok: true, ...r });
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
