import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function parseJsonEnv(key, fallback = {}) {
  const raw = process.env[key];
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    console.warn(`[env] Variable ${key} n'est pas un JSON valide, utilisation du fallback`);
    return fallback;
  }
}

function parseCsvEnv(key, fallback = []) {
  const raw = process.env[key];
  if (!raw || raw === '*') return ['*'];
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

const env = {
  PORT: Number(process.env.PORT || 3000),
  MONGODB_URI: process.env.MONGODB_URI || '',
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME || 'couveuse_iot',
  EXPORT_DIR: process.env.EXPORT_DIR || './analytics/exports',
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  // Sécurité device
  DEVICE_API_KEYS: parseJsonEnv('DEVICE_API_KEYS', { 'ESP32-SANGUE-01': 'changeme-device-key' }),
  // CORS
  CORS_ORIGIN: parseCsvEnv('CORS_ORIGIN', ['*']),
  // WebSocket
  ALLOWED_WS_ORIGINS: parseCsvEnv('ALLOWED_WS_ORIGINS', ['*']),
};

export default env;


