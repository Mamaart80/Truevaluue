// Cache partagé de la collecte live (Arbworld × Polymarket).
//
// Problème résolu : chaque route /api/v2/* reconstruisait elle-même le jeu de
// données (signaux + configurations), ce qui déclenchait des dizaines d'appels
// réseau à chaque requête. Ce module collecte une seule fois par fenêtre, sert
// immédiatement la dernière version même périmée (stale-while-revalidate) et
// persiste un instantané pour survivre à un redémarrage Render.

import fs from 'node:fs';
import path from 'node:path';

import { collectFixturesAndQuotes } from './configurations.js';

export const DEFAULT_LIVE_TTL_MS = 30_000;
export const DEFAULT_LIVE_STALE_MAX_MS = 30 * 60_000;
// Après hydratation depuis le disque, on rafraîchit vite mais sans jamais
// bloquer la première requête (cold start).
const HYDRATED_TTL_MS = 5_000;

function snapshotKeyMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return new Map(Object.entries(raw));
}

export function createLiveData({
  scraper,
  polymarket,
  maxPmLookup = 28,
  ttlMs = DEFAULT_LIVE_TTL_MS,
  staleMaxMs = DEFAULT_LIVE_STALE_MAX_MS,
  snapshotPath = null,
  nowMs = () => Date.now(),
  collect = null,
  logger = console,
} = {}) {
  const collectDataset =
    collect ||
    (() =>
      collectFixturesAndQuotes({
        scraper,
        polymarket,
        force: false,
        maxPmLookup,
      }));

  let cache = null; // { dataset, at, hydrated }
  let inFlight = null;

  function readSnapshot() {
    if (!snapshotPath) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
      if (!parsed || !Array.isArray(parsed.fixtures)) return null;
      const quotesByKey = snapshotKeyMap(parsed.quotesByKey);
      if (!quotesByKey) return null;
      return {
        dataset: {
          fixtures: parsed.fixtures,
          quotesByKey,
          warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
        },
        at: Number.isFinite(parsed.at) ? parsed.at : nowMs(),
        hydrated: true,
      };
    } catch {
      return null;
    }
  }

  function writeSnapshot(dataset) {
    if (!snapshotPath) return;
    try {
      const body = JSON.stringify({
        at: nowMs(),
        fixtures: dataset.fixtures,
        quotesByKey: Object.fromEntries(dataset.quotesByKey),
        warnings: dataset.warnings || [],
      });
      fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
      const temp = `${snapshotPath}.${process.pid}.tmp`;
      fs.writeFileSync(temp, body, 'utf8');
      fs.renameSync(temp, snapshotPath);
    } catch (err) {
      logger.warn?.('Instantané API indisponible :', err?.message || err);
    }
  }

  function emptyDataset() {
    return { fixtures: [], quotesByKey: new Map(), warnings: ['collecte indisponible'] };
  }

  async function refresh() {
    const dataset = (await collectDataset()) || emptyDataset();
    cache = { dataset, at: nowMs(), hydrated: false };
    writeSnapshot(dataset);
    return dataset;
  }

  function startRefresh() {
    if (inFlight) return inFlight;
    inFlight = refresh()
      .catch((err) => {
        logger.warn?.('Collecte live impossible :', err?.message || err);
        return cache?.dataset || null;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  cache = readSnapshot();

  async function getDataset({ force = false } = {}) {
    const effectiveTtl = cache?.hydrated ? HYDRATED_TTL_MS : ttlMs;
    const age = cache ? nowMs() - cache.at : Infinity;
    if (!force && cache && age < effectiveTtl) return cache.dataset;

    const refreshing = startRefresh();
    // Donnée périmée mais encore exploitable : on la renvoie tout de suite et
    // le rafraîchissement continue en arrière-plan (aucune attente utilisateur).
    if (!force && cache && age < staleMaxMs) return cache.dataset;
    return (await refreshing) || emptyDataset();
  }

  return {
    getDataset,
    refresh: () => startRefresh(),
    get status() {
      return {
        at: cache?.at ?? null,
        ageMs: cache ? Math.max(0, nowMs() - cache.at) : null,
        hydrated: Boolean(cache?.hydrated),
        refreshing: Boolean(inFlight),
        fixtures: cache?.dataset?.fixtures?.length ?? 0,
        quotes: cache?.dataset?.quotesByKey?.size ?? 0,
        ttlMs,
        staleMaxMs,
      };
    },
  };
}
