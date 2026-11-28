/**
 * @file backend/src/pipelines/hourlyRollupJob.js
 * @desc Job d'agrégation horaire vers la collection telemetry_hourly.
 * Regroupe les trames de télémétrie par heure (deviceId, day, hour) et écrit les
 * moyennes/min/max dans telemetry_hourly.
 */
import env from '../config/env.js';
import db from '../config/mongo.js';

const INTERVAL_MS = 15 * 60 * 1000;

function hourKey(ts) {
  const d = new Date(ts);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

function makeRollupId(group) {
  return `${group.day}T${String(group.hour).padStart(2, '0')}Z-dev${group.deviceId}`.slice(0, 200) + '-' + Math.random().toString(36).slice(2, 7).toUpperCase();
}

export function buildRollups(docs, now = new Date()) {
  const nowMs = new Date(now).getTime();
  const groups = new Map();
  for (const doc of docs) {
    const ts = doc.timestamp;
    const startOfHour = hourKey(ts);
    if (nowMs - startOfHour >= 3600 * 1000) continue; // bucket encore ouvert
    const g = groups.get(startOfHour) ?? {
      day: new Date(startOfHour).toISOString().slice(0, 10),
      hour: new Date(startOfHour).getUTCHours(),
      deviceId: doc.deviceId,
      phase: doc.phase,
      temperatures: [],
      humidities: [],
      count: 0,
      avgTemperatureC: 0,
      minTemperatureC: Infinity,
      maxTemperatureC: -Infinity,
      avgHumidityPct: 0,
      minHumidityPct: Infinity,
      maxHumidityPct: -Infinity,
    };
    g.temperatures.push(doc.temperatureC);
    g.humidities.push(doc.humidityPct);
    g.count += 1;
    g.minTemperatureC = Math.min(g.minTemperatureC, doc.temperatureC);
    g.maxTemperatureC = Math.max(g.maxTemperatureC, doc.temperatureC);
    g.minHumidityPct = Math.min(g.minHumidityPct, doc.humidityPct);
    g.maxHumidityPct = Math.max(g.maxHumidityPct, doc.humidityPct);
    groups.set(startOfHour, g);
  }
  const out = [];
  for (const g of groups.values()) {
    const avgTemp = g.temperatures.reduce((s, v) => s + v, 0) / g.count;
    const avgHum = g.humidities.reduce((s, v) => s + v, 0) / g.count;
    out.push({
      _id: makeRollupId({ day: g.day, hour: g.hour, deviceId: g.deviceId }),
      day: g.day,
      hour: g.hour,
      deviceId: g.deviceId,
      phase: g.phase,
      samples: g.count,
      avgTemperatureC: Number(avgTemp.toFixed(3)),
      minTemperatureC: g.minTemperatureC,
      maxTemperatureC: g.maxTemperatureC,
      avgHumidityPct: Number(avgHum.toFixed(3)),
      minHumidityPct: g.minHumidityPct,
      maxHumidityPct: g.maxHumidityPct,
    });
  }
  return out;
}

export async function runRollup({ logPrefix = 'telemetry-rollup' } = {}) {
  try {
    const docs = await db.collection('telemetry_logs').find({ timestamp: { $gte: new Date(Date.now() - 3600 * 1000).getTime() } }).toArray();
    if (!docs.length) return { inserted: 0, processed: 0 };
    const rollups = buildRollups(docs);
    if (!rollups.length) return { inserted: 0, processed: docs.length };
    const res = await db.collection('telemetry_hourly').insertMany(rollups);
    console.log(`[${logPrefix}] ${rollups.length} buckets horaires écrits (telemetry_hourly)`);
    return { inserted: res.insertedCount ?? rollups.length, processed: docs.length };
  } catch (err) {
    console.error(`[${logPrefix}] échec agrégation horaire`, err);
    throw err;
  }
}

export function startRollupInterval(ms = INTERVAL_MS) {
  const timer = setInterval(() => runRollup().catch(err => console.error('[rollup] tick failed', err.message)), ms);
  return () => clearInterval(timer);
}

export default { buildRollups, runRollup, startRollupInterval };
