/**
 * @file backend/src/routes/exportRoutes.js
 * @desc Télécharge un classeur Excel généré par le script Python analytics/reports/build_excel_report.py
 */
import express from 'express';
import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'node:fs';
import env from '../config/env.js';
import { emitLive, WS_EVENT_TYPES } from '../sockets/liveStream.js';

const router = express.Router();
const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', '..'); // backend/src/routes -> couveuse-iot
const ANALYTICS_SCRIPT = path.join(ROOT, 'analytics', 'reports', 'build_excel_report.py');
const DEFAULT_EXPORTS_DIR = path.join(ROOT, 'analytics', 'exports');

function resolveExportDir() {
  const configured = (env.EXPORT_DIR || '').trim();
  if (!configured) return DEFAULT_EXPORTS_DIR;
  return path.isAbsolute(configured) ? configured : path.resolve(ROOT, configured);
}

async function runReport(params = []) {
  const args = [ANALYTICS_SCRIPT, ...params];
  const { stdout, stderr } = await execFileAsync('python3', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  // Tentative de parse si le script écrit du JSON sur stdout
  const match = stdout.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  return { stdout, stderr, match: match ? match[0] : null };
}

// GET /api/export/excel - déclenche la génération du .xlsx (multi-onglets)
router.get('/export/excel', async (req, res) => {
  try {
    const exportDir = resolveExportDir();
    const batchId = typeof req.query.batchId === 'string' ? req.query.batchId.trim() : '';
    const days = Number.parseInt(String(req.query.days ?? '30'), 10);
    const safeDays = Number.isFinite(days) && days > 0 ? String(days) : '30';

    const params = [
      '--output-dir', exportDir,
      '--batch-id', batchId,
      '--days', safeDays,
    ].filter((a) => a !== '');

    const { match } = await runReport(params);
    const files = JSON.parse(match ?? '[]');
    for (const file of files) {
      const fileName = String(file).split(/[\\/]/).pop();
      emitLive(WS_EVENT_TYPES.EXPORT_READY, {
        fileName,
        batchId,
        days: safeDays,
        generatedAt: new Date().toISOString(),
      });
    }
    res.json({
      status: 'ok',
      files,
      script: 'analytics/reports/build_excel_report.py',
    });
  } catch (err) {
    res.status(500).json({
      error: `Génération du rapport échouée: ${err.message}`,
      stderr: err.stderr ?? '',
    });
  }
});

// GET /api/export/excel/:fileName - télécharge un classeur précédemment généré
router.get('/export/excel/:fileName', (req, res) => {
  const fileName = req.params.fileName;
  if (path.basename(fileName) !== fileName) {
    return res.status(400).json({ error: 'Nom de fichier invalide' });
  }
  const file = path.join(resolveExportDir(), fileName);
  if (!existsSync(file)) {
    return res.status(404).json({ error: 'Fichier non trouvé', path: file });
  }
  res.download(file, fileName, (err) => {
    if (err && !res.headersSent) {
      res.status(500).json({ error: `Téléchargement impossible: ${err.message}` });
    }
  });
});

export default router;