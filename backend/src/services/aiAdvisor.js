const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:7b';
const OLLAMA_TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS || 15000);

const BIOLOGICAL_BOUNDS = {
  poule: { minTemp: 36.8, maxTemp: 38.2, minHum: 45, maxHum: 75, hatchDay: 18, totalDays: 21 },
  caille: { minTemp: 37.0, maxTemp: 38.2, minHum: 45, maxHum: 75, hatchDay: 14, totalDays: 17 },
  pintade: { minTemp: 36.8, maxTemp: 38.2, minHum: 50, maxHum: 80, hatchDay: 25, totalDays: 28 },
};
function pickNum(doc, rootKey, nestedKey = rootKey) {
  const v = doc?.[rootKey] ?? doc?.telemetry?.[nestedKey];
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function clampNumber(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Number(num.toFixed(2))));
}

function buildDeterministicMetrics(logs, alerts, batchMeta = {}) {
  const latest = logs[0] || {};
  const species = String(batchMeta.species || 'poule').toLowerCase();
  const bounds = BIOLOGICAL_BOUNDS[species] || BIOLOGICAL_BOUNDS.poule;

  const temps = logs.map((l) => pickNum(l, 'temperatureC')).filter((v) => v !== null);
  const hums = logs.map((l) => pickNum(l, 'humidityPct')).filter((v) => v !== null);
  const sensorDrifts = logs
    .map((l) => {
      const a = pickNum(l, 'tempSht31C');
      const b = pickNum(l, 'tempDs18b20C');
      return a !== null && b !== null ? Math.abs(a - b) : null;
    })
    .filter((v) => v !== null);

  const avgTemp = temps.length ? Number((temps.reduce((s, v) => s + v, 0) / temps.length).toFixed(2)) : null;
  const avgHum = hums.length ? Number((hums.reduce((s, v) => s + v, 0) / hums.length).toFixed(2)) : null;
  const maxSensorDrift = sensorDrifts.length ? Number(Math.max(...sensorDrifts).toFixed(2)) : 0;

  const doorOpenCount = logs.filter((l) => Boolean(l?.doorOpen ?? l?.telemetry?.doorOpen)).length;
  const waterLowActive = Boolean(latest?.waterLevelLow ?? latest?.telemetry?.waterLevelLow);
  const alarmActive = Boolean(latest?.alarmActive ?? latest?.telemetry?.alarmActive);
  const tempCurrent = pickNum(latest, 'temperatureC') ?? avgTemp;
  const humCurrent = pickNum(latest, 'humidityPct') ?? avgHum;
  const targetTempC = pickNum(latest, 'targetTempC') ?? 37.6;
  const targetHumidityPct = pickNum(latest, 'targetHumidityPct') ?? 55.0;

  return {
    deviceId: latest.deviceId || batchMeta.deviceId || 'ESP32-SANGUE-01',
    batchId: latest.batchId || batchMeta.batchId || 'LOT-DKR-2026-04',
    species,
    phase: latest.phase || batchMeta.phase || 'incubation',
    dayLabel: latest.day || batchMeta.day || null,
    sampleCount: logs.length,
    tempCurrent,
    targetTempC,
    avgTemp,
    humCurrent,
    targetHumidityPct,
    avgHum,
    maxSensorDrift,
    doorOpenCount,
    waterLowActive,
    alarmActive,
    recentAlertsCount: alerts.length,
    bounds,
  };
}

function buildDeterministicFallback(metrics, reason) {
  const recommendations = [];
  let riskLevel = 'normal';

  if (metrics.alarmActive || (metrics.tempCurrent !== null && metrics.tempCurrent >= 39.0)) {
    riskLevel = 'critique';
    recommendations.push({
      code: 'CRITICAL_THERMAL_OR_ALARM',
      message: 'Alerte active ou surchauffe détectée : vérifier la ventilation, la fermeture de la porte et l’état des sondes.',
      suggestedTargetTempC: metrics.targetTempC,
      suggestedTargetHumidityPct: metrics.targetHumidityPct,
      requiresOperatorApproval: true,
    });
  }

  if (metrics.waterLowActive) {
    if (riskLevel === 'normal') riskLevel = 'vigilance';
    recommendations.push({
      code: 'REFILL_WATER_TANK',
      message: 'Niveau d’eau bas : recharger le réservoir d’humidification pour éviter une chute hygrométrique.',
      suggestedTargetTempC: metrics.targetTempC,
      suggestedTargetHumidityPct: metrics.targetHumidityPct,
      requiresOperatorApproval: true,
    });
  }

  if (metrics.maxSensorDrift >= 0.8) {
    if (riskLevel === 'normal') riskLevel = 'vigilance';
    recommendations.push({
      code: 'SENSOR_DRIFT_CHECK',
      message: `Écart maximal de ${metrics.maxSensorDrift} °C entre SHT31 et DS18B20 : contrôler le positionnement et le câblage des sondes.`,
      suggestedTargetTempC: metrics.targetTempC,
      suggestedTargetHumidityPct: metrics.targetHumidityPct,
      requiresOperatorApproval: true,
    });
  }

  if (recommendations.length === 0) {
    recommendations.push({
      code: 'NOMINAL_OPERATION',
      message: 'Paramètres stables dans la plage biologique. Maintenir la surveillance habituelle.',
      suggestedTargetTempC: metrics.targetTempC,
      suggestedTargetHumidityPct: metrics.targetHumidityPct,
      requiresOperatorApproval: false,
    });
  }

  return {
    batchId: metrics.batchId,
    deviceId: metrics.deviceId,
    species: metrics.species,
    phase: metrics.phase,
    riskLevel,
    summary: `Analyse déterministe (${metrics.sampleCount} points) : T=${metrics.tempCurrent ?? 'N/A'}°C, H=${metrics.humCurrent ?? 'N/A'}%, dérive sondes max=${metrics.maxSensorDrift}°C.`,
    recommendations,
    metrics,
    model: OLLAMA_MODEL,
    fallbackUsed: true,
    fallbackReason: reason,
    generatedAt: new Date().toISOString(),
  };
}

function sanitizeAiResponse(rawParsed, metrics) {
  const allowedLevels = new Set(['normal', 'vigilance', 'critique']);
  const riskLevel = allowedLevels.has(rawParsed?.riskLevel) ? rawParsed.riskLevel : 'vigilance';
  const summary = typeof rawParsed?.summary === 'string' && rawParsed.summary.trim()
    ? rawParsed.summary.trim().slice(0, 600)
    : `Diagnostic IA pour ${metrics.batchId} (${metrics.species}, phase ${metrics.phase}).`;

  const rawRecs = Array.isArray(rawParsed?.recommendations) ? rawParsed.recommendations.slice(0, 4) : [];
  const recommendations = rawRecs.map((item, idx) => ({
    code: typeof item?.code === 'string' ? item.code.slice(0, 48) : `AI_REC_${idx + 1}`,
    message: typeof item?.message === 'string' ? item.message.trim().slice(0, 350) : 'Vérifier les paramètres du lot.',
    suggestedTargetTempC: clampNumber(
      item?.suggestedTargetTempC,
      metrics.bounds.minTemp,
      metrics.bounds.maxTemp,
      metrics.targetTempC
    ),
    suggestedTargetHumidityPct: clampNumber(
      item?.suggestedTargetHumidityPct,
      metrics.bounds.minHum,
      metrics.bounds.maxHum,
      metrics.targetHumidityPct
    ),
    requiresOperatorApproval: true,
  }));

  return {
    batchId: metrics.batchId,
    deviceId: metrics.deviceId,
    species: metrics.species,
    phase: metrics.phase,
    riskLevel,
    summary,
    recommendations: recommendations.length ? recommendations : buildDeterministicFallback(metrics, 'empty_recs').recommendations,
    metrics,
    model: OLLAMA_MODEL,
    fallbackUsed: false,
    generatedAt: new Date().toISOString(),
  };
}

export async function generateIncubatorAdvice({ db, batchId, deviceId, species }) {
  const query = {};
  if (batchId) query.batchId = batchId;
  if (deviceId) query.deviceId = deviceId;

  const [logs, alerts, batchDoc] = await Promise.all([
    db.collection('telemetry_logs').find(query).sort({ timestamp: -1 }).limit(30).toArray(),
    db.collection('alert_events').find(query).sort({ timestamp: -1 }).limit(10).toArray(),
    batchId ? db.collection('batches').findOne({ batchId }) : Promise.resolve(null),
  ]);

  const metrics = buildDeterministicMetrics(logs, alerts, {
    batchId,
    deviceId,
    species: species || batchDoc?.species || 'poule',
    phase: batchDoc?.phase,
  });

  if (logs.length === 0) {
    return buildDeterministicFallback(metrics, 'no_telemetry_yet');
  }

  const systemPrompt = [
    'Tu es l’assistant IA décisionnel de Sangué, une couveuse connectée et intelligente à Dakar.',
    'Tu analyses uniquement les métriques fournies et réponds strictement en JSON valide en français.',
    'Schéma attendu :',
    '{ "riskLevel": "normal|vigilance|critique", "summary": "string", "recommendations": [{ "code": "STRING_CODE", "message": "string", "suggestedTargetTempC": number, "suggestedTargetHumidityPct": number }] }',
    'Ne propose jamais une température hors [36.8, 38.2] °C ni une humidité hors [45, 80] %.',
    'Les sécurités critiques (surchauffe, arrêt retournement éclosion) restent gérées localement par l’ESP32.',
  ].join('\n');

  const userPrompt = JSON.stringify({
    contexte_lot: {
      batchId: metrics.batchId,
      deviceId: metrics.deviceId,
      espece: metrics.species,
      phase: metrics.phase,
      jour: metrics.dayLabel,
      echantillons: metrics.sampleCount,
    },
    mesures: {
      temperatureActuelleC: metrics.tempCurrent,
      temperatureMoyenneC: metrics.avgTemp,
      consigneTempC: metrics.targetTempC,
      humiditeActuellePct: metrics.humCurrent,
      humiditeMoyennePct: metrics.avgHum,
      consigneHumPct: metrics.targetHumidityPct,
      ecartMaxSht31Ds18b20C: metrics.maxSensorDrift,
      ouverturesPorteRecentes: metrics.doorOpenCount,
      niveauEauBas: metrics.waterLowActive,
      alarmeActive: metrics.alarmActive,
      alertesRecentes: alerts.slice(0, 5).map((a) => ({
        type: a.type || a.code || 'alert',
        message: a.message || '',
        timestamp: a.timestamp || null,
      })),
    },
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OLLAMA_TIMEOUT_MS);

  try {
    const response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        stream: false,
        format: 'json',
        keep_alive: '10m',
        options: { temperature: 0.1, num_predict: 220 },
        messages: [{ role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },],
    }),
    });

    if (!response.ok) {
      return buildDeterministicFallback(metrics, `ollama_http_${response.status}`);
    }

    const data = await response.json();
    const content = data?.message?.content;
    if (!content) {
      return buildDeterministicFallback(metrics, 'ollama_empty_content');
    }

    const parsed = JSON.parse(content);
    return sanitizeAiResponse(parsed, metrics);
  } catch (err) {
    return buildDeterministicFallback(metrics, err?.name === 'AbortError' ? 'ollama_timeout' : 'ollama_unreachable');
  } finally {
    clearTimeout(timer);
  }
}