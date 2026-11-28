/**
 * @file backend/src/services/aiAdvisor.js
 * @desc Analyse de tendance et recommandations d'incubation (à adapter selon la clé GEMINI_API_KEY).
 * Utilise l'API Google AI Studio pour fournir un conseil personnalisé basé sur les tendances.
 */
import env from '../config/env.js';

const FALLBACK_ADVISOR = {
  analyzeTrend: (data, telemetry, batch) => (
    `Tendance : ${data?.analysis || 'aucune donnée disponible.'}` +
    (telemetry ? ` Télémétrie : ${telemetry.temperatureC} °C / ${telemetry.humidityPct} %.` : '') +
    (batch ? ` Batch : ${batch.name}.` : '')
  ),
  recommend: (data, context = {}) => {
    const state = context.telemetry;
    const batch = context.batch;
    let rec = data?.recommendations ?? [];
    if (state && typeof state.temperatureC === 'number') {
      rec = [
        ...rec,
        `Température actuelle : ${state.temperatureC} °C (ciblée à ~37,5 °C).`,
        `Humidité actuelle : ${state.humidityPct} % (cible à 55-60 %).`,
        `État actuel : ${state.doorOpen ? 'porte ouverte - surveiller' : 'porte fermée'} / ${state.waterLevelLow ? 'NIVEAU D\'EAU BAS - RÉAPPROVIONNEMENT URGENT' : 'niveau d\'eau OK'}.`,
      ];
    }
    if (batch) rec = [...rec, `Batch ${batch.name} en phase ${batch.phase}.`];
    return rec;
  },
  summarize: (data, telemetry, batch) => (
    (data?.summary || 'État de l\'incubation en cours.') +
    (telemetry ? ` — ${telemetry.temperatureC} °C / ${telemetry.humidityPct} %.` : '') +
    (batch ? ` Batch ${batch.name}.` : '')
  ),
};

/**
 * Génère une recommandation de tendance avec l'IA si la clé GEMINI_API_KEY est fournie,
 * sinon utilise l'heuristique de repli.
 */
export async function analyzeTrend(telemetry, batch) {
  if (!env.GEMINI_API_KEY) {
    return { data: FALLBACK_ADVISOR.analyzeTrend(null, telemetry, batch) };
  }
  try {
    const prompt = `Analyse la tendance d'une couveuse d'incubation (couveuse connectée Dakar). ` +
      `Donnees : ${JSON.stringify({ telemetry, batch })}. ` +
      `Donne un analyse courte et un ou deux recommandations pratiques.`;
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 400 },
      }),
    });
    if (!res.ok) throw new Error(`Gemini API erreur ${res.status}`);
    const body = await res.json();
    const text = body?.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    return { data: text || FALLBACK_ADVISOR.analyzeTrend(null, telemetry, batch) };
  } catch (err) {
    console.warn('[aiAdvisor] résolution IA échouée, repli en mode heuristique');
    return { data: FALLBACK_ADVISOR.analyzeTrend(null, telemetry, batch), error: err.message };
  }
}

export function recommendActions(telemetry, batch) {
  return FALLBACK_ADVISOR.recommend(null, { telemetry, batch });
}

export function summarizeState(telemetry, batch) {
  return FALLBACK_ADVISOR.summarize(null, telemetry, batch);
}

export default { analyzeTrend, recommendActions, summarizeState };
