/* global Buffer */
/**
 * Routeur dédié à monter dans le serveur existant :
 *   app.use('/observatoire-historique', createHistoriqueRouter({ store, collector }));
 * Préfixe, stockage et page sont propres au projet : aucun conflit avec /api/observatoire.
 */
import crypto from 'node:crypto';
import { Router } from 'express';
import { PAGE_HTML } from './historique-page.mjs';
import { observationMetrics } from './lab-observation.mjs';

const secretEqual = (a, b) => {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
};

const asInt = (value, fallback, min, max) => {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function createHistoriqueRouter({ store, collector, secret = null, hydration = null } = {}) {
  const router = Router();

  router.get('/', (_req, res) => {
    res.type('html').send(PAGE_HTML);
  });

  router.get('/api/status', async (_req, res) => {
    try {
      if (hydration) await hydration;
      const meta = store.getMeta();
      const latest = collector?.latest?.() || {};
      res.json({
        storage: store.enabled ? 'supabase' : 'local',
        observations: store.getObservations().length,
        cursor: meta.cursor || 0,
        total: meta.total || latest.total || null,
        complete: Boolean(latest.complete),
        lastBatch: meta.lastBatch || null,
        htScores: Object.keys(meta.htScores || {}).length,
        running: Boolean(collector?.isRunning?.()),
      });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.get('/api/observations', async (req, res) => {
    if (hydration) await hydration;
    const limit = asInt(req.query.limit, 100, 1, 1000);
    const offset = asInt(req.query.offset, 0, 0, 1_000_000);
    const date = typeof req.query.date === 'string' ? req.query.date.slice(0, 10) : null;
    const league = typeof req.query.league === 'string' ? req.query.league.toLowerCase() : null;
    const q = typeof req.query.q === 'string' ? req.query.q.toLowerCase() : null;
    let items = store.getObservations();
    if (date) items = items.filter((o) => String(o.date || '').startsWith(date));
    if (league) items = items.filter((o) => String(o.league || '').toLowerCase().includes(league));
    if (q) {
      items = items.filter((o) =>
        `${o.home || ''} ${o.away || ''} ${o.league || ''}`.toLowerCase().includes(q)
      );
    }
    res.json({ total: items.length, limit, offset, items: items.slice(offset, offset + limit) });
  });

  router.get('/api/metrics', async (_req, res) => {
    try {
      if (hydration) await hydration;
      res.json({ n: store.getObservations().length, markets: observationMetrics(store.getObservations()) });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  router.get('/api/observation/:fixtureId', async (req, res) => {
    if (hydration) await hydration;
    const found = store.getObservations().find((o) => String(o.fixtureId) === String(req.params.fixtureId));
    if (!found) return res.status(404).json({ error: 'observation introuvable' });
    return res.json(found);
  });

  // Déclenchement manuel/admin : même secret partagé que le cron existant.
  router.post('/api/collect', async (req, res) => {
    const provided = req.get('X-Cron-Secret') || req.get('X-Historique-Secret') || '';
    // Fermé par défaut : sans secret configuré, aucune collecte déclenchable.
    if (!secret) return res.status(503).json({ error: 'secret de collecte non configuré' });
    if (!secretEqual(provided, secret)) return res.status(401).json({ error: 'secret invalide' });
    if (!collector) return res.status(503).json({ error: 'collecteur non initialisé' });
    try {
      const result = await collector.runBatch({
        limit: asInt(req.body?.limit, 20, 1, 200),
        htOdds: req.body?.htOdds === true,
        openingBookies: asInt(req.body?.openingBookies, 0, 0, 5),
      });
      return res.json(result);
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  });

  return router;
}
