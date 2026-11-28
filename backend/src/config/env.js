import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const env = {
  PORT: Number(process.env.PORT || 3000),
  MONGODB_URI: process.env.MONGODB_URI || '',
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME || 'couveuse_iot',
  EXPORT_DIR: process.env.EXPORT_DIR || './analytics/exports',
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || ''
};

export default env;
