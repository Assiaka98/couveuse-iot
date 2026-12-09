import { Router } from 'express';
import { generateIncubatorAdvice } from '../services/aiAdvisor.js';

export function createAiRouter({ db, broadcast }) {
  const router = Router();

  const handleAdvise = async (req, res) => {
    try {
      const source = req.method === 'GET' ? req.query : (req.body || {});
      const batchId = typeof source.batchId === 'string' ? source.batchId.trim() : undefined;
      const deviceId = typeof source.deviceId === 'string' ? source.deviceId.trim() : undefined;
      const species = typeof source.species === 'string' ? source.species.trim() : undefined;

      const advice = await generateIncubatorAdvice({ db, batchId, deviceId, species });

      if (typeof broadcast === 'function') {
        broadcast({ type: 'ai_advice', payload: advice });
      }

      return res.status(200).json({ ok: true, advice });
    } catch (error) {
      console.error('[aiRoutes] Erreur génération diagnostic IA :', error);
      return res.status(500).json({ ok: false, error: 'Erreur interne du conseiller IA' });
    }
  };

  router.get('/advise', handleAdvise);
  router.post('/advise', handleAdvise);

  return router;
}