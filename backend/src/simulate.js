const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
import { WebSocket } from 'ws';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API_BASE = process.env.API_BASE || 'http://localhost:3000/api/telemetry';
const DAY = process.env.SIM_DAY || '2026-11-25';
const DAYS = 10;
// Clé de simulation (doit correspondre à DEVICE_API_KEYS dans .env pour deviceId SIM-01)
const SIM_DEVICE_KEY = process.env.SIM_DEVICE_KEY || 'sim-device-key';

const batchId = `SIM-BATCH-${Date.now()}`;
const trames = [];
for (let i = 0; i < 120; i++) {
  trames.push({
    deviceId: 'SIM-01',
    timestamp: Date.now() - DAYS * 86400_000 + i * 60_000,
    batchId: batchId,
    day: DAY,
    phase: 'eclosion',
    telemetry: {
      temperatureC: 37.2,
      targetTempC: 38.0,
      humidityPct: 57,
      targetHumidityPct: 60,
      doorOpen: false,
      waterLevelLow: false,
    },
    actuators: { heaterOn: true, humidifierOn: true, fanOn: false, turnerActive: true, nextTurnInSec: 300 },
    offlineMode: false,
  });
}
async function sendTrames() {
  for (const t of trames) {
    const r = await fetch(API_BASE, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Key': SIM_DEVICE_KEY,
        'X-Device-Id': 'SIM-01'
      },
      body: JSON.stringify(t)
    });
    if (!r.ok) throw new Error(`Erreur HTTP ${r.status}: ${await r.text()}`);
    await sleep(50);
  }
  console.log(`[simulate] ${trames.length} trames d'incubation envoyées vers ${API_BASE}`);
}

async function testerExport() {
  try {
    const r = await fetch(`${API_BASE.replace('/api/telemetry', '/api/export/excel')}`, { method: 'GET' });
    console.log('[simulate] exportExcel:', r.status, (await r.text()).slice(0, 200));
  } catch { /* server pas démarré */ }
}

async function testerWebSocket() {
  const ws = new WebSocket('ws://localhost:3000');
  await new Promise(res => { ws.on('open', res); ws.on('error', () => res()); });
  ws.close();
}

async function main() {
  await sendTrames();
  await testerExport();
  await testerWebSocket();
  console.log('[simulate] chain ok');
}

main().catch(err => { console.error('[simulate] erreur', err.message); process.exit(1); });
