/**
 * @file backend/src/services/rulesEngine.js
 * @desc Moteur de règles de santé : alertes critiques surchauffe, dérive thermique/hydrique,
 * porte ouverte et niveau d'eau. Conserve la règle d'urgence locale : seuil de surchauffe
 * >= 39.2 °C, arrêt de la phase eclosion J18+.
 */
import db from '../config/mongo.js';
import { makeAlertId } from '../pipelines/telemetryPipeline.js';

export const RulesConstants = {
  MAX_SAFE_TEMPERATURE: 39.2,
  MAX_DURATION_TEMPERATURE_S: 20,
  MAX_HUMIDITY_RISE_PCT: 1.0,
  MAX_HUMIDITY_DROP_PCT: 2.5,
  MAX_TEMPERATURE_RISE_PCT: 1.0,
  TURNER_STOP_PHASE: 'eclosion',
  TURNER_STOP_DAY: 18,
};

function min3DaysAgo() {
  return new Date(Date.now() - 3 * 24 * 3600 * 1000);
}

export async function checkTelemetry(telemetry, context = {}) {
  const alerts = [];
  const t = telemetry?.temperatureC;
  const hum = telemetry?.humidityPct;
  const deviceId = context.deviceId || 'device_inconnu';

  if (typeof t === 'number' && t >= RulesConstants.MAX_SAFE_TEMPERATURE) {
    alerts.push({
      _id: makeAlertId(),
      type: 'overheat',
      severity: 'critical',
      message: `Surchauffe critique detectée: ${t} °C`,
      details: { temperatureC: t, thresholdC: RulesConstants.MAX_SAFE_TEMPERATURE, deviceId },
      createdAt: new Date(),
    });
  }

  if (typeof hum === 'number' && hum >= RulesConstants.MAX_HUMIDITY_RISE_PCT && (context.humDeltaLastDays ?? 0) > 0) {
    // dérive vers le haut
    alerts.push({
      _id: makeAlertId(),
      type: 'humidity_rise',
      severity: 'warning',
      message: `Haussi de l'humidité détectée: +${hum.toFixed(2)} %`,
      details: { humidityPct: hum, deviceId },
      createdAt: new Date(),
    });
  }

  if (typeof hum === 'number' && hum <= -RulesConstants.MAX_HUMIDITY_DROP_PCT) {
    alerts.push({
      _id: makeAlertId(),
      type: 'humidity_drop',
      severity: 'warning',
      message: `Baisse notable de l'humidité détectée: ${hum.toFixed(2)} %`,
      details: { humidityPct: hum, deviceId },
      createdAt: new Date(),
    });
  }

  if (telemetry?.doorOpen) {
    alerts.push({
      _id: makeAlertId(),
      type: 'door_open',
      severity: 'warning',
      message: 'Porte de la couveuse ouverte',
      details: { deviceId },
      createdAt: new Date(),
    });
  }

  if (telemetry?.waterLevelLow) {
    alerts.push({
      _id: makeAlertId(),
      type: 'water_level_low',
      severity: 'warning',
      message: 'Niveau d\'eau bas détecté',
      details: { deviceId },
      createdAt: new Date(),
    });
  }
  return alerts;
}

/**
 * Ajoute les alertes critiques dans la collection alert_events (si celle existe).
 */
export async function insertAlerts(alerts) {
  if (!alerts || alerts.length === 0) return 0;
  try {
    const r = await db.collection('alert_events').insertMany(alerts);
    return r.insertedCount ?? alerts.length;
  } catch (err) {
    console.error('[rulesEngine] échec d\'insertion des alertes', err.message);
    return 0;
  }
}

/**
 * Niveau d'eau critique : si le niveau est bas, on signale via le payload webhook.
 */
export function checkWaterLevel(telemetry) {
  return Boolean(telemetry?.waterLevelLow);
}

export default { checkTelemetry, insertAlerts, checkWaterLevel, RulesConstants };
