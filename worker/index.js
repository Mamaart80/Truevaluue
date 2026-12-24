// Worker Cloudflare — portage du serveur Express (mêmes routes, mêmes
// calculs, mêmes clés de stockage Supabase). Voir docs/CLOUDFLARE_MIGRATION.md.
//
// Différences assumées avec le serveur historique :
// - État en mémoire d'isolate (labStore + caches), rechargé depuis Supabase
//   au premier rafraîchissement de l'isolate ; les mutations partent au
//   flush explicite (collecte, webhook, réglages).
// - Collecte découpée en micro-lots par minute cron (voir collect.js).

import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import {
  catalogue72,
  configurationVersion,
  dedupeObservations,
  favoriteBand,
  favoriteOf,
  hoursBeforeKickoff,
  kickoffFromDate,
  fdrAdjust,
  marketMetrics,
  matchPhase,
  observationKey,
  optionsWith,
  performanceByMarketAndLeague,
  projectConfigurationsForApp,
  projectPerformanceForApp,
  simulatedRoi,
  twoProportionPValue,
  variationFromSnapshots,
  weeklySeriesFromOutcomes,
  wilsonInterval,
} from '../src/observatoire.js';
import { createOddsAggregator } from '../src/odds.js';
import { detectSchemas } from '../src/detecteur.js';
import { overviewFromD1, matchesFromD1, movementsFromD1, fetchLightObservations } from './d1-reads.js';
import { createFlashscoreClient } from '../src/flashscore.js';
import {
  extractBearerToken,
  hashPasscode,
  signSessionToken,
  verifyEnvPasscode,
  verifyPasscodeHash,
  verifySessionToken,
  verifyTelegramInitData,
} from '../src/auth.js';
import { TelegramAlerts, aggregateAlertStats } from '../src/telegramAlerts.js';
import { bumpUsageSetting, publicUsageSummary, USAGE_COUNTERS_KEY } from '../src/usageCounters.js';
import { evaluateCollectionHealth, revertUndeliveredAlert } from '../src/collectionHealth.js';
import {
  PRO_GRACE_MS,
  buildCryptoPlans,
  cryptoPlanById,
  createNowPaymentsInvoice,
  evaluateIpnPayload,
  nextExpiryAfterCredit,
  parseOrderId,
  verifyIpnSignature,
} from '../src/nowpayments.js';
import { sendDueExpiryReminders } from '../src/expiryReminders.js';
import { runDailyBackup } from '../src/backup.js';
import {
  affiliateCodeForUserId,
  affiliateIdFromStartParam,
  affiliateStartParam,
  createPromoService,
  discountedStars,
  discountedUsd,
  normalizePromoCode,
  promoReasonMessage,
  recordCreditedPaymentPromo,
} from '../src/promo.js';
import { renderLegalPage } from '../site/legal.js';
import { SupabaseBlobStore, R2BlobStore, D1BlobStore, MiniSettings, dayKeyOf } from './store.js';
import { delayedMeta, isPubliclyVisible, publicCutoff } from '../src/publicDelay.js';
import { computeDayCounters, labOutcomeFor, runCollectTick } from './collect.js';

const LAB_MARKETS = ['1x2', 'btts', 'half-time', 'over-under-1-5', 'over-under-2-5', 'over-under-3-5', 'half-full-time', 'correct-score'];
// Budget d'envois d'alertes par tick cron : chaque envoi durable coûte
// 1 subrequest Telegram + 1 flush store-meta (les retries internes sont
// desactives sur ce chemin) ; avec l'hydratation (<=3), la collecte
// (<=~16), le bail et la fusion (<=4), 10 tentatives gardent le tick
// sous la limite de 50 subrequests/invocation du tier gratuit. Le
// solde non envoye repart au tick suivant (cron chaque minute).
const ALERT_MAX_ATTEMPTS_PER_TICK = 10;
const PUBLIC_BASE_URL = 'https://truevalue.ratdepromo80.workers.dev';
const CSP_HTML = "default-src 'self'; script-src 'self' https://telegram.org https://*.telegram.org; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self' https://fonts.googleapis.com; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org";

export function cfgFromEnv(env = {}) {
  const num = (v, d) => {
    const n = Number.parseInt(String(v ?? ''), 10);
    return Number.isFinite(n) ? n : d;
  };
  const numFloat = (v, d) => {
    const n = Number.parseFloat(String(v ?? ''));
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    adminPasscode: str(env.ADMIN_PASSCODE),
    paymentsEnabled: env.PAYMENTS_ENABLED === '1',
    telegramBotToken: str(env.TELEGRAM_BOT_TOKEN),
    telegramWebhookSecret: str(env.TELEGRAM_WEBHOOK_SECRET),
    telegramBotUsername: str(env.TELEGRAM_BOT_USERNAME),
    telegramAdminChatId: str(env.TELEGRAM_ADMIN_CHAT_ID),
    alertQuietTz: str(env.ALERT_QUIET_TZ) || 'Europe/Paris',
    alertDailyCap: num(env.ALERT_DAILY_CAP, 10),
    telegramProStarsPrice: num(env.TELEGRAM_PRO_STARS_PRICE, 2000),
    telegramProStarsPriceWeek: num(env.TELEGRAM_PRO_STARS_PRICE_WEEK, 500),
    telegramProStarsPriceYear: num(env.TELEGRAM_PRO_STARS_PRICE_YEAR, 15000),
    // Paiement crypto NOWPayments (parité src/config.js) : interrupteur
    // séparé, clés sandbox/prod selon NOWPAYMENTS_SANDBOX, prix USD.
    nowPaymentsEnabled: env.NOWPAYMENTS_ENABLED === '1',
    nowPaymentsApiKey: str(env.NOWPAYMENTS_API_KEY),
    nowPaymentsIpnSecret: str(env.NOWPAYMENTS_IPN_SECRET),
    nowPaymentsSandbox: env.NOWPAYMENTS_SANDBOX === '1',
    nowPaymentsPriceWeekUsd: numFloat(env.NOWPAYMENTS_PRICE_WEEK_USD, 6.5),
    nowPaymentsPriceMonthlyUsd: numFloat(env.NOWPAYMENTS_PRICE_MONTH_USD, 26),
    nowPaymentsPriceYearUsd: numFloat(env.NOWPAYMENTS_PRICE_YEAR_USD, 190),
    cronSecret: str(env.CRON_SECRET),
    flashscoreEnabled: env.FLASHSCORE_ENABLED !== '0',
    flashscoreFeedHost: str(env.FLASHSCORE_FEED_HOST) || undefined,
    flashscoreOddsUrl: str(env.FLASHSCORE_ODDS_URL) || undefined,
    flashscoreFsign: str(env.FLASHSCORE_FSIGN) || undefined,
    flashscoreOddsHash: str(env.FLASHSCORE_ODDS_HASH) || undefined,
    flashscoreProjectId: num(env.FLASHSCORE_PROJECT_ID, 2),
    flashscoreRetryBaseMs: num(env.FLASHSCORE_RETRY_BASE_MS, 1000),
    flashscoreGeo: str(env.FLASHSCORE_GEO) || 'FR',
    flashscoreSubdivision: str(env.FLASHSCORE_SUBDIVISION) || str(env.FLASHSCORE_GEO) || 'FR',
    flashscoreUserAgent: str(env.FLASHSCORE_UA) || undefined,
    flashscoreDelayMs: Math.max(200, num(env.FLASHSCORE_DELAY_MS, 1500)),
    flashscoreFetchHalfTime: env.FLASHSCORE_FETCH_HALF_TIME !== '0',
    labMarginMethod: str(env.LAB_MARGIN_METHOD) || 'proportional',
    labBalancedThresholdPp: num(env.LAB_BALANCED_THRESHOLD_PP, 4),
    labMinSignatureN: num(env.LAB_MIN_SIGNATURE_N, 100),
    labMinLeagueN: num(env.LAB_MIN_LEAGUE_N, 20),
    labBackfillDays: num(env.LAB_BACKFILL_DAYS, 3),
    labBatchSize: num(env.LAB_BATCH_SIZE, 20),
    labRetentionDays: num(env.LAB_RETENTION_DAYS, 365),
    historiqueEnabled: false,
    publicBaseUrl: (str(env.PUBLIC_BASE_URL) || PUBLIC_BASE_URL).replace(/\/+$/, ''),
    workerBatchSize: Math.max(1, Math.min(20, num(env.WORKER_BATCH_SIZE, 6))),
  };
}

// Formules d'abonnement Pro — même catalogue que src/config.js (parité
// Express/Worker) : prix depuis la configuration, durées fixes.
// `pro_monthly` = ancien nom du plan mensuel (factures déjà émises).
export function buildProPlans(cfg = {}) {
  const price = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
  };
  return [
    { id: 'weekly', days: 7, priceStars: price(cfg.telegramProStarsPriceWeek, 500) },
    { id: 'monthly', days: 30, priceStars: price(cfg.telegramProStarsPrice, 2000) },
    { id: 'annual', days: 365, priceStars: price(cfg.telegramProStarsPriceYear, 15000) },
  ];
}

export function proPlanById(cfg, id) {
  const key = id === 'pro_monthly' ? 'monthly' : String(id || '');
  return buildProPlans(cfg).find((p) => p.id === key) || null;
}

const zoneOfLeague = (lg) => {
  const name = String(lg || '?').trim();
  const idx = name.indexOf(':');
  return idx > 0 ? name.slice(0, idx).trim() : name;
};

const consensusFromBookmakers = (side) => {
  const values = Object.values(side?.oddsByBookmaker || {})
    .filter((v) => Number.isFinite(v) && v > 1)
    .sort((a, b) => a - b);
  if (!values.length) return null;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
};

const recordsByObs = new WeakMap();

function recordsForObs(obs) {
  if (!obs || typeof obs !== 'object') return [];
  const cached = recordsByObs.get(obs);
  if (cached) return cached;
  const records = [];
  {
    if (obs?.results?.resultVerified === false) {
      recordsByObs.set(obs, records);
      return records;
    }
    for (const market of LAB_MARKETS) {
      const sides = obs?.markets?.[market] || [];
      const fav = favoriteOf(sides);
      const outcome = labOutcomeFor(market, obs?.results || {});
      if (!fav || outcome === null) continue;
      const median = consensusFromBookmakers(fav);
      const recordedOdds = Number.isFinite(fav.recordedOdds)
        ? fav.recordedOdds
        : Number.isFinite(median)
          ? median
          : Number.isFinite(fav.rawPct) && fav.rawPct > 0
            ? 100 / fav.rawPct
            : Number.isFinite(fav.openingOdds)
              ? fav.openingOdds
              : null;
      records.push({
        market,
        league: obs.league || '?',
        date: obs.date,
        probPct: fav.probPct,
        favoriteLabel: fav.label,
        outcome,
        isFavorite: true,
        intensity: obs.intensity || null,
        closingOdds: Number.isFinite(fav.consensusOdds)
          ? fav.consensusOdds
          : Number.isFinite(median)
            ? median
            : Number.isFinite(fav.odds?.[0])
              ? fav.odds[0]
              : null,
        recordedOdds,
        rawPct: fav.rawPct ?? null,
        sides: sides.filter((s) => Number.isFinite(s.probPct)).map((s) => ({ label: s.label, probPct: s.probPct })),
        resultVerified: obs.results?.resultVerified ?? null,
      });
    }
  }
  recordsByObs.set(obs, records);
  return records;
}

function computeLabRecords(list = []) {
  const records = [];
  for (const obs of list || []) records.push(...recordsForObs(obs));
  return records;
}

function makeLimiter(maxRequests, windowMs = 60_000) {
  const buckets = new Map();
  return (key) => {
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || now >= entry.resetAt) {
      if (buckets.size > 5000) for (const [k, v] of buckets) if (now >= v.resetAt) buckets.delete(k);
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;
    const remaining = Math.max(0, maxRequests - entry.count);
    if (entry.count > maxRequests) {
      return { limited: true, remaining, retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
    }
    return { limited: false, remaining };
  };
}

export function createWorkerApp({ env = {}, store = null, fetchImpl = null, createFlashscoreClientImpl = null } = {}) {
  const cfg = cfgFromEnv(env);
  // Meme piege workerd que dans store.js : ne jamais extraire la reference
  // globale `fetch` pour l'appeler sans son contexte global.
  const doFetch = fetchImpl ?? ((...args) => fetch(...args));
  // Magasin : binding D1 prioritaire, puis R2, sinon Supabase (repli).
  const blobStore = store || (env.LAB_DB ? new D1BlobStore(env) : env.LAB_BUCKET ? new R2BlobStore(env) : new SupabaseBlobStore(env, doFetch));
  const storageKind = blobStore.kind || 'supabase';
  const settings = new MiniSettings(blobStore);
  const alerts = new TelegramAlerts({ cfg, calibration: settings });
  const promo = createPromoService(settings);
  const startedAt = Date.now();
  const labOptions = optionsWith({
    marginMethod: cfg.labMarginMethod,
    balancedThresholdPp: cfg.labBalancedThresholdPp,
    minSignatureN: cfg.labMinSignatureN,
    minLeagueN: cfg.labMinLeagueN,
  });
  const labStore = { observations: [], meta: {} };
  let loaded = false;
  let obsLoaded = false;
  let obsLoadPromise = null;
  const dayLoadPromises = new Map();
  let loadPromise = null;
  let dataVersion = 0;
  const responseCache = new Map();
  let recordsCache = { fp: null, value: null };
  let flashClient = null;
  const apiLimiter = makeLimiter(120);
  const sensitiveLimiter = makeLimiter(20);

  // Charge les textes et la petite méta. Le gros fichier d'observations
  // n'est parsé qu'à la demande (ensureObservationsLoaded) : les routes
  // auth/santé/alertes d'un isolate froid ne paient pas ce parsing.
  async function ensureLoaded() {
    if (loaded) return;
    if (!loadPromise) {
      loadPromise = (async () => {
        await blobStore.load();
        labStore.meta = blobStore.getJson('lab-meta.json', {});
        loaded = true;
      })().catch((err) => { loadPromise = null; throw err; });
    }
    return loadPromise;
  }

  // Relecture fraîche des fichiers cœur avant les décisions qui lisent le
  // magasin (auth/abonnements, alertes, collecte) : la copie mémoire d'un
  // isolat chaud peut être périmée par rapport aux écritures des autres
  // isolats ou d'un seed externe (abonnement accordé/révoqué invisible,
  // puis écrasé au flush). Dédupliquée pendant son vol ; échec = on garde
  // la copie mémoire plutôt que de casser la requête.
  let coreRefreshPromise = null;
  async function refreshCoreIfStale() {
    if (coreRefreshPromise) return coreRefreshPromise;
    coreRefreshPromise = (async () => {
      try {
        const result = await blobStore.refreshCore();
        if (result?.refreshed?.includes('lab-meta.json')) {
          labStore.meta = blobStore.getJson('lab-meta.json', labStore.meta);
        }
      } catch (err) {
        console.error('[worker] refreshCore impossible:', err?.message || err);
      } finally {
        coreRefreshPromise = null;
      }
    })();
    return coreRefreshPromise;
  }

  async function ensureObservationsLoaded() {
    await ensureLoaded();
    if (obsLoaded) return;
    // Deduplication des assemblages concurrents : les requetes simultanees
    // de l'UI partagent la meme promesse au lieu de parser les fichiers-
    // jours en parallele dans le meme isolate (pic memoire/CPU -> 500).
    if (!obsLoadPromise) {
      obsLoadPromise = (async () => {
        const dayIndex = labStore.meta?.dayIndex;
        if (dayIndex && Object.keys(dayIndex).length) {
          const days = Object.keys(dayIndex).sort();
          const all = [];
          // Entrelacé par lots de 7 jours : charger/parser/libérer les
          // textes avant le lot suivant (pic mémoire d'isolat borné,
          // les dépassements exceededResources venaient du chargement
          // de tous les fichiers d'un coup en isolat froid).
          for (let i = 0; i < days.length; i += 7) {
            const chunk = days.slice(i, i + 7);
            await blobStore.loadDays(chunk);
            for (const day of chunk) {
              const arr = blobStore.getJson(dayKeyOf(day), []);
              if (Array.isArray(arr)) all.push(...arr);
              blobStore.dropText(dayKeyOf(day));
            }
          }
          all.sort((a, b) => {
            const da = String(a?.date || '');
            const db = String(b?.date || '');
            return da < db ? -1 : da > db ? 1 : 0;
          });
          labStore.observations = dedupeObservations(all);
        } else {
          labStore.observations = dedupeObservations(blobStore.getJson('lab-observations.json', []));
          blobStore.dropText('lab-observations.json');
        }
        obsLoaded = true;
      })().catch((err) => { obsLoadPromise = null; throw err; });
    }
    return obsLoadPromise;
  }

  // Un stall reseau Supabase (fetch abort a 15 s) ne doit pas tuer la
  // requete : un second essai, les cles deja chargees etant conservees.
  async function ensureObservationsWithRetry() {
    try {
      await ensureObservationsLoaded();
    } catch (err) {
      console.warn('[worker] chargement observations en echec, nouvel essai :', err?.message || err);
      obsLoaded = false; obsLoadPromise = null;
      await ensureObservationsLoaded();
    }
  }

  async function loadDayObs(day) {
    const key = dayKeyOf(day);
    if (!blobStore.parsed.has(key) && !blobStore.texts.has(key)) {
      if (!dayLoadPromises.has(key)) {
        dayLoadPromises.set(key, (async () => {
          try { await blobStore.loadDays([day]); }
          finally { dayLoadPromises.delete(key); }
        })());
      }
      await dayLoadPromises.get(key);
    }
    return dedupeObservations(blobStore.getJson(key, []));
  }

  const dayCallbacks = () => ({
    loadDay: (day) => loadDayObs(day),
    pruneDay: (day) => blobStore.deleteKey(dayKeyOf(day)),
  });

  // Projection légère d'une observation pour les agrégations : sans
  // snapshots ni cotes par bookmaker (les postes lourds en mémoire,
  // inutilisés par configurations/performance/patterns). La médiane
  // bookmaker est pré-calculée dans consensusOdds/recordedOdds quand
  // ils manquent, pour garder les mêmes records qu'avec l'original.
  function lightObservation(o) {
    if (!o || typeof o !== 'object') return o;
    const markets = {};
    for (const [key, sides] of Object.entries(o.markets || {})) {
      markets[key] = (sides || []).map((s) => {
        const median = consensusFromBookmakers(s);
        return {
          label: s.label,
          probPct: s.probPct,
          rawPct: s.rawPct ?? null,
          openingOdds: s.openingOdds ?? null,
          odds: s.odds,
          consensusOdds: Number.isFinite(s.consensusOdds) ? s.consensusOdds : median,
          recordedOdds: Number.isFinite(s.recordedOdds) ? s.recordedOdds : median,
        };
      });
    }
    return {
      fixtureId: o.fixtureId,
      date: o.date,
      league: o.league,
      home: o.home,
      away: o.away,
      source: o.source,
      intensity: o.intensity,
      results: o.results,
      signature: o.signature,
      markets,
      capturedAt: o.capturedAt,
      firstCapturedAt: o.firstCapturedAt,
    };
  }

  // Agrégation en flux par jour (mode jours) : chaque jour est chargé,
  // projeté en léger, consommé puis libéré avant le suivant — aucun
  // isolat ne matérialise toutes les observations parsées d'un coup
  // (c'était le pic à l'origine des exceededResources du 16/12).
  // Hors mode jours : projection de la liste déjà chargée.
  async function forEachDayLight(consume, delayed = false) {
    const now = Date.now();
    const cutoffDay = publicCutoff(now).toISOString().slice(0, 10);
    const dayIndex = labStore.meta?.dayIndex;
    if (!dayIndex || !Object.keys(dayIndex).length) {
      await ensureObservationsLoaded();
      const light = dedupeObservations(labStore.observations || []).map(lightObservation);
      await consume(delayed ? light.filter((o) => isPubliclyVisible(o, now)) : light);
      return;
    }
    await ensureLoaded();
    // Dédupe globale (fixtureId|date) : un match peut vivre dans deux
    // fichiers-jours voisins (date de coup d'envoi ≠ jour de collecte).
    // Dédupliquer jour par jour gonflait configurations/performance/patterns
    // par rapport à l'overview (lecture globale dédupliquée). On accumule
    // donc les projections légères (sans snapshots ni cotes par bookmaker)
    // puis on déduplique une seule fois avant de consommer.
    const lightAll = [];
    for (const day of Object.keys(dayIndex).sort()) {
      // Vue publique : les jours entièrement postérieurs à la limite de
      // 48 h ne sont jamais lus ; le jour limite est filtré par obs.
      if (delayed && day > cutoffDay) continue;
      let list;
      try {
        list = await loadDayObs(day);
      } catch {
        try {
          list = await loadDayObs(day);
        } catch {
          const err = new Error('Stockage temporairement indisponible.');
          err.storageError = true;
          throw err;
        }
      }
      try {
        const dayLight = dedupeObservations(Array.isArray(list) ? list : []).map(lightObservation);
        lightAll.push(...dayLight);
      } finally {
        blobStore.releaseDay?.(dayKeyOf(day));
      }
    }
    const light = dedupeObservations(lightAll);
    await consume(delayed ? light.filter((o) => isPubliclyVisible(o, now)) : light);
  }

  // Parcours brut (observations complètes, snapshots et cotes par bookmaker
  // inclus) pour les agrégations qui en ont besoin (cotes) : chaque
  // fichier-jour est lu, consommé puis libéré. La déduplication inter-jours
  // est faite par le consommateur (clé fixtureId|date).
  async function forEachDayRaw(consume, delayed = false) {
    const now = Date.now();
    const cutoffDay = publicCutoff(now).toISOString().slice(0, 10);
    const dayIndex = labStore.meta?.dayIndex;
    if (!dayIndex || !Object.keys(dayIndex).length) {
      await ensureObservationsWithRetry();
      for (const o of dedupeObservations(labStore.observations || [])) {
        if (delayed && !isPubliclyVisible(o, now)) continue;
        consume(o);
      }
      return;
    }
    await ensureLoaded();
    for (const day of Object.keys(dayIndex).sort()) {
      if (delayed && day > cutoffDay) continue;
      let list;
      try {
        list = await loadDayObs(day);
      } catch {
        try {
          list = await loadDayObs(day);
        } catch {
          const err = new Error('Stockage temporairement indisponible.');
          err.storageError = true;
          throw err;
        }
      }
      try {
        for (const o of Array.isArray(list) ? list : []) {
          if (delayed && !isPubliclyVisible(o, now)) continue;
          consume(o);
        }
      } finally {
        blobStore.releaseDay?.(dayKeyOf(day));
      }
    }
  }

  const bucketOfDay = (obs) => {
    const d = String(obs?.date || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : 'unknown';
  };

  // Migration fichier unique -> fichiers-jours, une seule fois, declenchee
  // par un tick (jamais par une lecture). Idempotente : la meta (ecrite en
  // dernier par le flush) porte l'index des jours ; sans elle, on recommence.
  async function ensureMigrated() {
    if (labStore.meta?.dayIndex) return false;
    const obs = labStore.observations || [];
    if (!obs.length) return false;
    const buckets = new Map();
    for (const o of obs) {
      const d = bucketOfDay(o);
      if (!buckets.has(d)) buckets.set(d, []);
      buckets.get(d).push(o);
    }
    const dayIndex = {};
    for (const [day, list] of buckets) {
      dayIndex[day] = computeDayCounters(list);
      blobStore.setJson(dayKeyOf(day), list);
    }
    labStore.meta = { ...labStore.meta, dayIndex, dayIndexPhaseV2: true };
    blobStore.setJson('lab-meta.json', labStore.meta);
    const flushed = await settings.flush();
    if (flushed.errors?.length) throw new Error(`migration jours: ${flushed.errors.map((e) => e.key).join(', ')}`);
    console.log(`[worker] migration jours terminee : ${buckets.size} fichier(s)-jour`);
    return true;
  }

  // Recalcul unique des compteurs de jours dédupliqués (fixtureId|date) :
  // les doublons historiques gonflaient les compteurs. Drapeau meta
  // dayIndexDedupeV3, une seule fois.
  async function ensureDedupedCountersV3() {
    if (!labStore.meta?.dayIndex || labStore.meta?.dayIndexDedupeV3) return false;
    const days = Object.keys(labStore.meta.dayIndex).sort();
    // Détecte les doublons inter-jours (même fixtureId|date dans deux
    // fichiers) : les compteurs par jour restent valables pour l'affichage
    // du jour, mais leurs totaux ne peuvent pas servir l'overview ni le
    // chemin paresseux de /matches sans compter deux fois le même match.
    const seenDays = new Map();
    let crossDayDupes = false;
    for (const day of days) {
      const list = await loadDayObs(day);
      if (!list?.length && (labStore.meta.dayIndex[day]?.n || 0) > 0) continue;
      for (const o of list || []) {
        const key = observationKey(o);
        if (!key) continue;
        const prev = seenDays.get(key);
        if (prev && prev !== day) crossDayDupes = true;
        else if (!prev) seenDays.set(key, day);
      }
      labStore.meta.dayIndex[day] = computeDayCounters(list || []);
    }
    labStore.meta.dayIndexDedupeV3 = true;
    labStore.meta.dayIndexCrossDayDupes = crossDayDupes;
    blobStore.setJson('lab-meta.json', labStore.meta);
    const flushed = await settings.flush();
    if (flushed.errors?.length) throw new Error(`recalcul compteurs dedupe: ${flushed.errors.map((e) => e.key).join(', ')}`);
    console.log(`[worker] compteurs de jours dedupliques recalcules : ${days.length} jour(s)${crossDayDupes ? ' (doublons inter-jours détectés)' : ''}`);
    return true;
  }

  // Recalcul unique des compteurs de jours sous la définition de phase
  // horaire (up = coup d'envoi pas encore depasse de la grace) : les
  // dayIndex persistés avant ce changement comptaient les sans-score
  // passes comme "up". Drapeau meta dayIndexPhaseV2, une seule fois.
  async function ensurePhaseCountersV2() {
    if (!labStore.meta?.dayIndex || labStore.meta?.dayIndexPhaseV2) return false;
    const days = Object.keys(labStore.meta.dayIndex).sort();
    for (const day of days) {
      const list = await loadDayObs(day);
      // Liste vide = fichier absent de cet isolat (pas encore persisté
      // ou neuf) : ne jamais écraser un compteur existant par du vide.
      if (!list?.length && (labStore.meta.dayIndex[day]?.n || 0) > 0) continue;
      labStore.meta.dayIndex[day] = computeDayCounters(list || []);
    }
    labStore.meta.dayIndexPhaseV2 = true;
    blobStore.setJson('lab-meta.json', labStore.meta);
    const flushed = await settings.flush();
    if (flushed.errors?.length) throw new Error(`recalcul compteurs phase: ${flushed.errors.map((e) => e.key).join(', ')}`);
    console.log(`[worker] compteurs de jours recalcules (phase horaire) : ${days.length} jour(s)`);
    return true;
  }

  // Point d'entree des ticks (cron natif, /api/cron/sync, collecte manuelle).
  async function prepareTick() {
    await ensureLoaded();
    if (!labStore.meta?.dayIndex) {
      await ensureObservationsWithRetry();
      try {
        await ensureMigrated();
      } catch (err) {
        console.error('[worker] migration jours impossible, mode legacy conserve :', err?.message || err);
      }
    }
    if (labStore.meta?.dayIndex) {
      try {
        await ensurePhaseCountersV2();
      } catch (err) {
        console.error('[worker] recalcul compteurs phase impossible, reessaie au tick suivant :', err?.message || err);
      }
      try {
        await ensureDedupedCountersV3();
      } catch (err) {
        console.error('[worker] recalcul compteurs dedupe impossible, reessaie au tick suivant :', err?.message || err);
      }
    }
    return { daysMode: Boolean(labStore.meta?.dayIndex) };
  }

  function fingerprint() {
    return `${labStore.observations.length}:${labStore.meta?.collectedAt || ''}:${dataVersion}`;
  }
  function cachedLab(key, build) {
    // Les gros payloads (configurations : ~10 Mo de corps, graphe bien plus
    // lourd en heap) ne sont pas retenus dans l'isolate : plusieurs variantes
    // consommaient tout le heap (28 Mio pour la premiere) et provoquaient
    // des depassements de ressources intermittents. Le cache edge de 60 s
    // couvre ces lectures ; les petits payloads gardent le cache isolate.
    if (key.startsWith('configurations:') || key.startsWith('performance:')) return build();
    const ck = `${fingerprint()}:${key}`;
    if (responseCache.has(ck)) return responseCache.get(ck);
    const value = build();
    if (responseCache.size >= 24) responseCache.clear();
    responseCache.set(ck, value);
    if (value && typeof value.then === 'function') {
      value.catch(() => { if (responseCache.get(ck) === value) responseCache.delete(ck); });
    }
    return value;
  }
  function labRecords(list) {
    if (list !== undefined) return computeLabRecords(list);
    const fp = fingerprint();
    if (recordsCache.fp === fp) return recordsCache.value;
    const value = computeLabRecords(labStore.observations);
    recordsCache = { fp, value };
    return value;
  }

  function getClient() {
    if (flashClient) return flashClient;
    const labCfg = {
      ...cfg,
      flashscoreDiscoveredHash: settings.getSetting('flashscore_odds_hash') || undefined,
      flashscoreDiscoveredFsign: settings.getSetting('flashscore_fsign') || undefined,
      flashscoreDiscoveredOddsUrl: settings.getSetting('flashscore_odds_url') || undefined,
      onOddsHashDiscovered: (h) => settings.setSetting('flashscore_odds_hash', h),
      onFsignDiscovered: (sgn) => settings.setSetting('flashscore_fsign', sgn),
      onOddsUrlDiscovered: (u) => settings.setSetting('flashscore_odds_url', u),
    };
    flashClient = (createFlashscoreClientImpl || createFlashscoreClient)({ cfg: labCfg, fetchImpl: doFetch });
    return flashClient;
  }

  const jsonRes = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
  const errRes = (status, message) => jsonRes({ ok: false, error: message }, status);
  const htmlRes = (html, status = 200) => new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP_HTML, 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-cache' },
  });

  function authFrom(request) {
    const guest = { authenticated: false, role: 'guest', isAdmin: false, isPro: false, proPreviewOff: false, telegramUserId: null, username: null, firstName: null, lang: null };
    let token = null;
    try { token = extractBearerToken({ headers: Object.fromEntries(request.headers.entries()) }); } catch { token = null; }
    const claims = token ? verifySessionToken(token) : null;
    if (!claims) return guest;
    const sub = cfg.paymentsEnabled && claims.telegramUserId ? settings.getSubscription(claims.telegramUserId) : null;
    const isAdmin = claims.role === 'admin';
    return {
      authenticated: true,
      role: claims.role || 'user',
      isAdmin,
      isPro: claims.proPreviewOff === true
        ? false
        : isAdmin || (cfg.paymentsEnabled ? Boolean(sub?.active) : Boolean(claims.isPro)),
      proPreviewOff: claims.proPreviewOff === true,
      telegramUserId: claims.telegramUserId || null,
      username: claims.username || null,
      firstName: claims.firstName || null,
      lang: claims.lang || null,
    };
  }

  // Accès public : paiements actifs et visiteur non-Pro non-admin => les
  // lectures servent uniquement les observations retardées (48 h). Les
  // abonnés Pro et l'admin lisent le temps réel.
  const isDelayedView = (auth) => Boolean(cfg.paymentsEnabled && !auth?.isPro && !auth?.isAdmin);
  const PRO_ALERTS_MESSAGE = `Abonnement Pro requis pour les alertes Telegram.`;

  const isAdminConfigured = () => Boolean(cfg.adminPasscode) || Boolean(settings.getSetting('admin_passcode_hash'));
  const isAdminClaimed = () => Boolean(settings.getSetting('admin_passcode_hash'));
  const requireAdmin = (auth) => (auth?.authenticated && auth.isAdmin ? null : errRes(401, 'Authentification administrateur requise.'));

  // Fusion de l'etat d'alertes avant ecriture : un isolat dont la copie
  // memoire de store-meta.json precede des marques `sent` fraichement
  // flushees par un pair ne doit pas les ecraser en ecrivant son fichier
  // entier. On relit la ligne distante et on fusionne sent/daily/
  // deferred/lastSent (union/max) ; les abonnements de l'etat d'alertes
  // restent ceux du distant (jamais ressuscites depuis une copie perimee).
  function mergeAlertStates(local, remote) {
    const sent = {};
    for (const src of [remote, local]) {
      for (const [bucket, marks] of Object.entries(src?.sent || {})) {
        sent[bucket] = { ...(sent[bucket] || {}), ...marks };
      }
    }
    const daily = {};
    for (const src of [remote, local]) {
      for (const [k, v] of Object.entries(src?.daily || {})) daily[k] = Math.max(daily[k] || 0, Number(v) || 0);
    }
    const deferred = {};
    for (const u of new Set([...Object.keys(remote?.deferred || {}), ...Object.keys(local?.deferred || {})])) {
      if (!remote?.subs?.[u]) continue;
      const byKey = new Map();
      for (const e of [...(remote?.deferred?.[u] || []), ...(local?.deferred?.[u] || [])]) {
        if (e?.key) byKey.set(e.key, e);
      }
      if (byKey.size) deferred[u] = [...byKey.values()];
    }
    const retryAfter = {};
    for (const src of [remote, local]) {
      for (const [u, v] of Object.entries(src?.retryAfter || {})) {
        if (remote?.subs?.[u]) retryAfter[u] = Math.max(retryAfter[u] || 0, Number(v) || 0);
      }
    }
    const lastSent = {};
    for (const src of [remote, local]) {
      for (const [u, v] of Object.entries(src?.lastSent || {})) {
        if (!lastSent[u] || String(v?.at || '') > String(lastSent[u]?.at || '')) lastSent[u] = v;
      }
    }
    const updates = [...new Set([...(remote?.updates || []), ...(local?.updates || [])])].slice(-200);
    return { subs: remote?.subs || {}, sent, daily, deferred, retryAfter, lastSent, updates };
  }

  async function mergeAlertsStateBeforeFlush() {
    if (!blobStore.enabled) return;
    let raw = null;
    if (typeof blobStore.readRemoteRaw === 'function') {
      raw = await blobStore.readRemoteRaw('store-meta.json');
    } else if (typeof blobStore.fetchImpl === 'function' && typeof blobStore.headers === 'function') {
      try {
        const res = await blobStore.fetchImpl(`${blobStore.url}/rest/v1/app_state?select=raw&key=eq.store-meta.json`, {
          headers: blobStore.headers(),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) return;
        const rows = await res.json().catch(() => null);
        raw = rows?.[0]?.raw;
      } catch (err) {
        console.error('[worker] fusion etat alertes avant flush impossible:', err?.message || err);
        return;
      }
    } else {
      return;
    }
    try {
      if (typeof raw !== 'string') return;
      const remoteMeta = JSON.parse(raw);
      const remoteAlertsRaw = remoteMeta?.settings?.telegram_alerts_state;
      if (typeof remoteAlertsRaw !== 'string') return;
      const localAlertsRaw = settings.getSetting('telegram_alerts_state');
      if (!localAlertsRaw || localAlertsRaw === remoteAlertsRaw) return;
      let remoteState; let localState;
      try { remoteState = JSON.parse(remoteAlertsRaw); localState = JSON.parse(localAlertsRaw); } catch { return; }
      const mergedRaw = JSON.stringify(mergeAlertStates(localState, remoteState));
      if (mergedRaw !== remoteAlertsRaw) settings.setSetting('telegram_alerts_state', mergedRaw);
      const remoteSnapRaw = remoteMeta?.settings?.alert_stats_snapshot;
      const localSnapRaw = settings.getSetting('alert_stats_snapshot');
      if (typeof remoteSnapRaw === 'string' && remoteSnapRaw !== localSnapRaw) {
        try {
          const rAt = JSON.parse(remoteSnapRaw)?.at || 0;
          const lAt = localSnapRaw ? (JSON.parse(localSnapRaw)?.at || 0) : 0;
          if (rAt > lAt) settings.setSetting('alert_stats_snapshot', remoteSnapRaw);
        } catch { /* instantanés illisibles : on garde la copie locale */ }
      }
    } catch (err) {
      console.error('[worker] fusion etat alertes avant flush impossible:', err?.message || err);
    }
  }

  async function flushState(ctx) {
    const p = (async () => {
      await mergeAlertsStateBeforeFlush();
      // Via MiniSettings : store-meta.json est fusionné sur la copie
      // distante relue avant écriture (pas d'écrasement multi-isolat).
      return settings.flush();
    })().catch((err) => console.error('Flush Supabase impossible:', err?.message || err));
    if (ctx?.waitUntil) ctx.waitUntil(p);
    else await p;
  }

  // ---- Handlers de lecture (mêmes calculs que server.js) ----

  async function handleOverview(delayed = false) {
    const now = Date.now();
    // Phase 2b : lecture SQL des tables normalisées quand le binding D1 est
    // présent ; tout échec retombe sur les chemins blob ci-dessous.
    if (env.LAB_DB) {
      try {
        await ensureLoaded();
        const agg = await overviewFromD1(env.LAB_DB, { delayed, now });
        if (agg) {
          return {
            ok: true,
            version: configurationVersion(labOptions),
            source: getClient()?.status?.() || { nom: 'flashscore', active: false },
            observations: agg.observations,
            couverture: agg.couverture,
            signatures_completes: agg.signatures_completes,
            profils_incoherents: agg.profils_incoherents,
            resultats_verifies: agg.resultats_verifies,
            resultats_conflicts: agg.resultats_conflicts,
            resultats_non_verifies: agg.resultats_non_verifies,
            periode: agg.periode,
            periode_jouee: agg.periode_jouee,
            derniere_collecte: labStore.meta?.collectedAt || null,
            seuils: labOptions,
            ...(delayed ? { retard: delayedMeta(now, { observations_masquees: agg.masquees }) } : {}),
          };
        }
      } catch (err) {
        console.error('[worker] overview SQL D1 impossible, repli blob:', err?.message || err);
      }
    }
    const dayIndex = labStore.meta?.dayIndex;
    // Tant que les compteurs n'ont pas ete recalcules sur les observations
    // dedupliquees, ne pas servir leurs totaux (ils comptent les doublons).
    if (dayIndex && Object.keys(dayIndex).length && labStore.meta?.dayIndexDedupeV3 && !labStore.meta?.dayIndexCrossDayDupes) {
      const cutoffDay = publicCutoff(now).toISOString().slice(0, 10);
      const totalObs = Object.values(dayIndex).reduce((sum, c) => sum + (Number(c?.n) || 0), 0);
      const couverture = {};
      for (const m of LAB_MARKETS) couverture[m] = 0;
      const agg = {
        observations: 0, signatures_completes: 0, profils_incoherents: 0,
        resultats_verifies: 0, resultats_conflicts: 0, resultats_non_verifies: 0,
        min: null, max: null, playedMin: null, playedMax: null,
      };
      const addObs = (o) => {
        agg.observations += 1;
        if (o.signature?.complet) agg.signatures_completes += 1;
        if (o.signature?.coherent === false) agg.profils_incoherents += 1;
        if (o.results?.resultVerified === true) agg.resultats_verifies += 1;
        if (o.results?.resultVerified === false) agg.resultats_conflicts += 1;
        if (o.results?.resultVerified == null) agg.resultats_non_verifies += 1;
        for (const m of LAB_MARKETS) {
          if ((o.markets?.[m] || []).some((s) => Number.isFinite(s.probPct))) couverture[m] += 1;
        }
        const d = String(o.date || '').slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
          if (!agg.min || d < agg.min) agg.min = d;
          if (!agg.max || d > agg.max) agg.max = d;
        }
      };
      for (const [day, c] of Object.entries(dayIndex)) {
        if (delayed && day > cutoffDay) continue;
        if (delayed && day === cutoffDay) {
          // Jour limite : les compteurs du jour ne sont pas filtrables par
          // heure, on relit ce seul fichier et on ne garde que le visible.
          const list = (await loadDayObs(day)) || [];
          for (const o of list) if (isPubliclyVisible(o, now)) addObs(o);
          continue;
        }
        agg.observations += c?.n || 0;
        agg.signatures_completes += c?.complet || 0;
        agg.profils_incoherents += c?.incoherent || 0;
        agg.resultats_verifies += c?.verified || 0;
        agg.resultats_conflicts += c?.conflicts || 0;
        agg.resultats_non_verifies += c?.nonVerified || 0;
        for (const m of LAB_MARKETS) couverture[m] += c?.coverage?.[m] || 0;
        if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
          if (!agg.min || day < agg.min) agg.min = day;
          if (!agg.max || day > agg.max) agg.max = day;
        }
        if (c?.playedMin && (!agg.playedMin || c.playedMin < agg.playedMin)) agg.playedMin = c.playedMin;
        if (c?.playedMax && (!agg.playedMax || c.playedMax > agg.playedMax)) agg.playedMax = c.playedMax;
      }
      return {
        ok: true,
        version: configurationVersion(labOptions),
        source: getClient()?.status?.() || { nom: 'flashscore', active: false },
        observations: agg.observations,
        couverture,
        signatures_completes: agg.signatures_completes,
        profils_incoherents: agg.profils_incoherents,
        resultats_verifies: agg.resultats_verifies,
        resultats_conflicts: agg.resultats_conflicts,
        resultats_non_verifies: agg.resultats_non_verifies,
        periode: agg.min ? { min: agg.min, max: agg.max } : null,
        periode_jouee: agg.playedMin ? { min: agg.playedMin, max: agg.playedMax } : null,
        derniere_collecte: labStore.meta?.collectedAt || null,
        seuils: labOptions,
        ...(delayed ? { retard: delayedMeta(now, { observations_masquees: Math.max(0, totalObs - agg.observations) }) } : {}),
      };
    }
    await ensureObservationsWithRetry();
    const allObservations = labStore.observations || [];
    const observations = allObservations.filter((o) => !delayed || isPubliclyVisible(o, now));
    const coverage = {};
    for (const key of LAB_MARKETS) coverage[key] = observations.filter((o) => (o.markets?.[key] || []).some((s) => Number.isFinite(s.probPct))).length;
    const period = observations.map((o) => String(o.date || '').slice(0, 10)).filter(Boolean).sort();
    const playedPeriod = observations
      .filter((o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore) && o.results?.resultVerified !== false)
      .map((o) => String(o.date || '').slice(0, 10))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();
    const fullSource = getClient()?.status?.() || { nom: 'flashscore', active: false };
    return {
      ok: true,
      version: configurationVersion(labOptions),
      source: fullSource,
      observations: observations.length,
      couverture: coverage,
      signatures_completes: observations.filter((o) => o.signature?.complet).length,
      profils_incoherents: observations.filter((o) => o.signature?.coherent === false).length,
      resultats_verifies: observations.filter((o) => o.results?.resultVerified === true).length,
      resultats_conflicts: observations.filter((o) => o.results?.resultVerified === false).length,
      resultats_non_verifies: observations.filter((o) => o.results?.resultVerified == null).length,
      periode: period.length ? { min: period[0], max: period.at(-1) } : null,
      periode_jouee: playedPeriod.length ? { min: playedPeriod[0], max: playedPeriod.at(-1) } : null,
      derniere_collecte: labStore.meta?.collectedAt || null,
      seuils: labOptions,
      ...(delayed ? { retard: delayedMeta(now, { observations_masquees: Math.max(0, allObservations.length - observations.length) }) } : {}),
    };
  }

  function buildStats(code, items, extra = {}) {
    const dates = items.map((o) => String(o.date || '').slice(0, 10)).filter(Boolean).sort();
    const played = items.filter((o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore) && o.results?.resultVerified !== false);
    const evaluable = played.filter((o) => favoriteOf(o.markets?.['1x2'] || []));
    const hits = evaluable.filter((o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label).length;
    const ic = wilsonInterval(hits, evaluable.length, labOptions.wilsonZ);
    const records = labRecords(items);
    const priorRate = (marketMetrics(records, labOptions).taux ?? 50) / 100;
    const roiParMarche = {};
    const marches = {};
    for (const key of LAB_MARKETS) {
      const rows = records.filter((r) => r.market === key);
      if (!rows.length) continue;
      const roi = simulatedRoi(rows, labOptions);
      roiParMarche[key] = roi.roiPct;
      marches[key] = { ...marketMetrics(rows, { ...labOptions, priorRate, ...(key === '1x2' ? {} : { serie: false }) }), roi_indicatif: roi };
    }
    const couvertureMarches = {};
    for (const key of LAB_MARKETS) {
      couvertureMarches[key] = items.filter((o) => (o.markets?.[key] || []).some((s) => Number.isFinite(s.probPct))).length;
    }
    const sixMarches = items.filter((o) => LAB_MARKETS.every((key) => (o.markets?.[key] || []).some((s) => Number.isFinite(s.probPct)))).length;
    // Fenêtre récente bornée aux matchs joués : une date future (match à
    // venir) ne doit pas décaler la fenêtre ni faire croire à des données
    // plus récentes que les résultats disponibles.
    const playedDates = played.map((o) => String(o.date || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    const recentEnd = playedDates.at(-1) || null;
    const recentStart = recentEnd ? new Date(Date.parse(`${recentEnd}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10) : null;
    const recentPlayed = recentEnd ? played.filter((o) => { const d = String(o.date || '').slice(0, 10); return d >= recentStart && d <= recentEnd; }) : [];
    const recentEvaluable = recentPlayed.filter((o) => favoriteOf(o.markets?.['1x2'] || []));
    const recentHits = recentEvaluable.filter((o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label).length;
    const recentBrier = recentEvaluable.length
      ? Math.round((recentEvaluable.reduce((sum, o) => {
          const fav = favoriteOf(o.markets?.['1x2'] || []);
          return sum + (fav.probPct / 100 - (labOutcomeFor('1x2', o.results) === fav.label ? 1 : 0)) ** 2;
        }, 0) / recentEvaluable.length) * 1000) / 1000
      : null;
    // par_ligue_marche est le poste le plus lourd (ligues x marches par
    // groupe) : pour les 97 marges, son calcul a froid depassait les
    // limites de ressources du Worker (Error 1102) et gonflait le payload
    // (~7,8 Mo sur ~10,4 Mo). Les marges ne le servent pas : le client
    // degrade deja en « detail indisponible » (views cfglg). Les
    // configurations completes gardent le detail, ROI allege aux champs
    // lus par le client (staked/profitUnits/roiPct) : l'avertissement
    // complet est repete une seule fois au niveau performance.
    const parLigueMarche = {};
    if (!extra.marginal) {
      for (const lg of new Set(items.map((o) => o.league || '?'))) {
        parLigueMarche[lg] = {};
        for (const key of LAB_MARKETS) {
          const rows = records.filter((r) => r.league === lg && r.market === key);
          if (!rows.length) continue;
          const mm = marketMetrics(rows, { ...labOptions, priorRate, serie: false });
          const roi = simulatedRoi(rows, labOptions);
          parLigueMarche[lg][key] = {
            n: mm.n,
            favorite: mm.favorite,
            taux: mm.taux,
            brier: mm.brier,
            roi_indicatif: { staked: roi.staked, profitUnits: roi.profitUnits, roiPct: roi.roiPct },
          };
        }
      }
    }
    const intensites = {};
    for (const lvl of ['equilibre', 'faible', 'moderee', 'forte', 'extreme']) {
      const lvlItems = evaluable.filter((o) => o.intensity === lvl);
      if (!lvlItems.length) continue;
      const lvlHits = lvlItems.filter((o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label).length;
      intensites[lvl] = { n: lvlItems.length, hits: lvlHits, taux: Math.round((lvlHits / lvlItems.length) * 1000) / 10 };
    }
    const roiParLigue = {};
    for (const lg of new Set(items.map((o) => o.league || '?'))) {
      const leagueItems = items.filter((o) => (o.league || '?') === lg);
      const lgPlayed = leagueItems.filter((o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore) && o.results?.resultVerified !== false);
      const lgFav = lgPlayed.map((o) => ({ o, fav: favoriteOf(o.markets?.['1x2'] || []) })).filter((x) => x.fav);
      const lgHits = lgFav.filter((x) => labOutcomeFor('1x2', x.o.results) === x.fav.label).length;
      const lgBrier = lgFav.length
        ? Math.round((lgFav.reduce((sum, x) => sum + (x.fav.probPct / 100 - (labOutcomeFor('1x2', x.o.results) === x.fav.label ? 1 : 0)) ** 2, 0) / lgFav.length) * 1000) / 1000
        : null;
      const roiLg = simulatedRoi(labRecords(leagueItems), labOptions);
      const lgIc = wilsonInterval(lgHits, lgFav.length, labOptions.wilsonZ);
      roiParLigue[lg] = {
        staked: roiLg.staked,
        profitUnits: roiLg.profitUnits,
        roiPct: roiLg.roiPct,
        n: leagueItems.length,
        evaluable: lgFav.length,
        hits: lgHits,
        taux: lgFav.length ? Math.round((lgHits / lgFav.length) * 1000) / 10 : null,
        ic95: lgIc,
        brier: lgBrier,
      };
    }
    return {
      code,
      n: items.length,
      complete: !code.includes('*') && items.every((o) => o.signature?.complet),
      blocsConnus: extra.blocsConnus ?? code.split('|').filter((part) => part.trim() && part.trim() !== '?').length,
      marginal: Boolean(extra.marginal),
      mask: extra.mask || '1111',
      flags: items.at(-1)?.signature?.flags || {},
      periode: dates.length ? { min: dates[0], max: dates.at(-1) } : null,
      favori_confirmations: hits,
      taux: evaluable.length ? Math.round((hits / evaluable.length) * 1000) / 10 : null,
      ic95: ic,
      joues: evaluable.length,
      recent: {
        depuis: recentStart,
        fin: recentEnd,
        n: recentPlayed.length,
        evaluable: recentEvaluable.length,
        hits: recentHits,
        taux: recentEvaluable.length ? Math.round((recentHits / recentEvaluable.length) * 1000) / 10 : null,
        brier: recentBrier,
      },
      serie: marches['1x2']?.serie ?? [],
      resultats_verifies: evaluable.filter((o) => o.results?.resultVerified === true).length,
      roi_indicatif: simulatedRoi(records, labOptions),
      roi_par_marche: roiParMarche,
      roi_par_ligue: roiParLigue,
      par_ligue_marche: parLigueMarche,
      intensites,
      marches,
      six_marches: sixMarches,
      couverture_marches: couvertureMarches,
      statut: evaluable.length === 0 ? 'aucun résultat' : evaluable.length < labOptions.minSignatureN ? 'échantillon insuffisant' : 'exploitable',
    };
  }

  async function handleConfigurations(q, delayed = false) {
    const now = Date.now();
    const scope = delayed ? 'delayed' : 'full';
    // Parametres effectifs avant la cle de cache : les orthographes
    // equivalentes (source absente/observatoire/flashscore, minN absent/1)
    // partagent le meme calcul au lieu de le refaire a froid.
    const minN = Math.max(1, Number.parseInt(String(q.get('minN') || '1'), 10) || 1);
    const balanced = ['0', '1', 'true', 'false'].includes(String(q.get('balanced'))) ? String(q.get('balanced')) : null;
    const intensity = String(q.get('intensity') || 'all');
    const market = String(q.get('market') || 'all');
    const requestedSource = String(q.get('source') || 'observatoire');
    const sourceFilter = requestedSource === 'observatoire' ? 'flashscore' : requestedSource;
    // L'app peut demander la vue allegee et une seule partie du registre :
    // les marges (97 groupes) ne partent qu'aux ecrans qui les affichent.
    const parts = ['configurations', 'marges'].includes(String(q.get('parts'))) ? String(q.get('parts')) : 'all';
    const view = String(q.get('view')) === 'app' ? 'app' : '';
    const wantConfigurations = parts !== 'marges';
    const wantMarges = parts !== 'configurations';
    return cachedLab(`configurations:${scope}:${minN}:${balanced ?? ''}:${intensity}:${market}:${sourceFilter}:${parts}:${view}`, async () => {
      const byCode = new Map();
      const eligible = [];
      const consumeCfg = (items) => {
        for (const obs of items) {
          if (sourceFilter !== 'all' && (obs.source || 'flashscore') !== sourceFilter) continue;
          if (intensity !== 'all' && obs.intensity !== intensity) continue;
          if (market !== 'all' && !(obs.markets?.[market] || []).length) continue;
          const code = obs.signature?.code;
          if (!code) continue;
          const flags = obs.signature?.flags || {};
          if (balanced === '1' && !Object.values(flags).some(Boolean)) continue;
          if (balanced === '0' && Object.values(flags).some(Boolean)) continue;
          if (!byCode.has(code)) byCode.set(code, []);
          byCode.get(code).push(obs);
          eligible.push(obs);
        }
      };
      let sqlObs = null;
      if (env.LAB_DB && (sourceFilter === 'flashscore' || sourceFilter === 'all')) {
        try { sqlObs = await fetchLightObservations(env.LAB_DB, { delayed, now, withSnapshots: false }); }
        catch (err) { console.error('[worker] configurations SQL D1 impossible, repli blob:', err?.message || err); }
      }
      if (sqlObs) consumeCfg(sqlObs);
      else await forEachDayLight(consumeCfg, delayed);
      const configurations = wantConfigurations
        ? [...byCode.entries()]
          .filter(([, items]) => items.length >= minN)
          .map(([code, items]) => buildStats(code, items))
          .sort((a, b) => b.n - a.n)
        : [];
      const marges = [];
      if (wantMarges) {
        for (let bits = 1; bits < 15; bits += 1) {
          const mask = [0, 1, 2, 3].map((idx) => (bits >> (3 - idx)) & 1);
          const popcount = mask.reduce((a, b) => a + b, 0);
          if (popcount === 4) continue;
          const maskStr = mask.join('');
          const byMasked = new Map();
          for (const obs of eligible) {
            const signatureParts = String(obs.signature?.code || '').split('|').map((part) => part.trim());
            if (signatureParts.length !== 4) continue;
            if (!mask.every((keep, idx) => !keep || (signatureParts[idx] && signatureParts[idx] !== '?'))) continue;
            const key = signatureParts.map((part, idx) => (mask[idx] ? part : '*')).join(' | ');
            if (!byMasked.has(key)) byMasked.set(key, []);
            byMasked.get(key).push(obs);
          }
          for (const [code, items] of byMasked.entries()) {
            if (items.length < minN) continue;
            marges.push(buildStats(code, items, { marginal: true, mask: maskStr, blocsConnus: popcount }));
          }
        }
        marges.sort((a, b) => b.n - a.n);
      }
      const payload = {
        ok: true,
        version: configurationVersion(labOptions),
        catalogue: catalogue72(),
        configurations,
        marges,
        filtres: { minN, balanced, intensity, market, source: sourceFilter, parts },
        ...(delayed ? { retard: delayedMeta(now) } : {}),
      };
      return view === 'app' ? projectConfigurationsForApp(payload) : payload;
    });
  }

  async function handlePerformance(q, delayed = false) {
    const now = Date.now();
    const scope = delayed ? 'delayed' : 'full';
    const perfMarket = String(q.get('market') || 'all');
    const perfLeague = String(q.get('league') || 'all');
    const perfMinN = Math.max(1, Number.parseInt(String(q.get('minN') || labOptions.minLeagueN), 10) || labOptions.minLeagueN);
    const view = String(q.get('view')) === 'app' ? 'app' : '';
    return cachedLab(`performance:${scope}:${perfMarket}:${perfLeague}:${perfMinN}:${view}`, async () => {
      const minN = perfMinN;
      const records = [];
      const obsByLeague = {};
      const consumePerf = (items) => {
        for (const o of items) {
          records.push(...computeLabRecords([o]));
          if (perfLeague !== 'all' && (o.league || '?') !== perfLeague) continue;
          const lgName = o.league || '?';
          if (!obsByLeague[lgName]) obsByLeague[lgName] = [];
          obsByLeague[lgName].push(o);
        }
      };
      let sqlObs = null;
      if (env.LAB_DB) {
        try { sqlObs = await fetchLightObservations(env.LAB_DB, { delayed, now, withSnapshots: false }); }
        catch (err) { console.error('[worker] performance SQL D1 impossible, repli blob:', err?.message || err); }
      }
      if (sqlObs) consumePerf(sqlObs);
      else await forEachDayLight(consumePerf, delayed);
      const market = perfMarket;
      const league = perfLeague;
      const filtered = records.filter((r) => (market === 'all' || r.market === market) && (league === 'all' || r.league === league));
      const priorRate = (marketMetrics(records, labOptions).taux ?? 50) / 100;
      const recentEnd = [...new Set(filtered.map((r) => String(r.date || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort().at(-1) || null;
      const recentStart = recentEnd ? new Date(Date.parse(`${recentEnd}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10) : null;
      const recentOf = (rows) => {
        const rr = recentEnd ? rows.filter((r) => { const d = String(r.date || '').slice(0, 10); return d >= recentStart && d <= recentEnd; }) : [];
        const mm = marketMetrics(rr, { ...labOptions, minLeagueN: minN, priorRate });
        return { depuis: recentStart, fin: recentEnd, n: mm.n, taux: mm.taux, brier: mm.brier };
      };
      const compteOf = (items) => {
        const played = items.filter((o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore) && o.results?.resultVerified !== false);
        const evaluable = played.filter((o) => favoriteOf(o.markets?.['1x2'] || []));
        const hits = evaluable.filter((o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label).length;
        const brier = evaluable.length
          ? Math.round((evaluable.reduce((sum, o) => {
              const fav = favoriteOf(o.markets?.['1x2'] || []);
              return sum + (fav.probPct / 100 - (labOutcomeFor('1x2', o.results) === fav.label ? 1 : 0)) ** 2;
            }, 0) / evaluable.length) * 1000) / 1000
          : null;
        const [icLo, icHi] = wilsonInterval(hits, evaluable.length, labOptions.wilsonZ);
        const played1x2 = items.filter((o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore) && o.results?.resultVerified !== false);
        const dates = played1x2.map((o) => String(o.date || '').slice(0, 10)).filter(Boolean).sort();
        const end = dates.at(-1) || null;
        const start = end ? new Date(Date.parse(`${end}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10) : null;
        const recentItems = end ? played1x2.filter((o) => { const d = String(o.date || '').slice(0, 10); return d >= start && d <= end; }) : [];
        const recentEval = recentItems.filter((o) => favoriteOf(o.markets?.['1x2'] || []));
        const recentHits = recentEval.filter((o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label).length;
        const recent = {
          depuis: start, fin: end, n: recentItems.length, evaluable: recentEval.length, hits: recentHits,
          taux: recentEval.length ? Math.round((recentHits / recentEval.length) * 1000) / 10 : null,
        };
        const serie = weeklySeriesFromOutcomes(evaluable.map((o) => ({
          date: o.date,
          hit: labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label,
        })));
        return { evaluable: evaluable.length, hits, taux: evaluable.length ? Math.round((hits / evaluable.length) * 1000) / 10 : null, brier, ic95: [icLo, icHi], recent, serie };
      };
      const perMarket = {};
      for (const key of new Set(filtered.map((r) => r.market))) {
        const rows = filtered.filter((r) => r.market === key);
        perMarket[key] = {
          ...marketMetrics(rows, { ...labOptions, minLeagueN: minN, priorRate }),
          roi_indicatif: simulatedRoi(rows, labOptions),
          recent: recentOf(rows),
        };
      }
      const perLeague = {};
      for (const name of new Set(filtered.map((r) => r.league))) {
        const rows = filtered.filter((r) => r.league === name);
        perLeague[name] = {
          ...marketMetrics(rows, { ...labOptions, minLeagueN: minN, priorRate }),
          roi_indicatif: simulatedRoi(rows, labOptions),
          recent: recentOf(rows),
          compte1x2: compteOf(obsByLeague[name] || []),
        };
      }
      const perZone = {};
      for (const name of new Set(filtered.map((r) => zoneOfLeague(r.league)))) {
        const rows = filtered.filter((r) => zoneOfLeague(r.league) === name);
        perZone[name] = {
          ...marketMetrics(rows, { ...labOptions, minLeagueN: minN, priorRate }),
          roi_indicatif: simulatedRoi(rows, labOptions),
          recent: recentOf(rows),
        };
      }
      const payload = {
        ok: true,
        version: configurationVersion(labOptions),
        n_observations: filtered.length,
        par_marche: perMarket,
        par_ligue: perLeague,
        par_zone: perZone,
        par_ligue_et_marche: performanceByMarketAndLeague(filtered, { ...labOptions, minLeagueN: minN }),
        roi_indicatif: simulatedRoi(filtered, labOptions),
        avertissement: 'Performance = qualité de lecture du marché, pas un rendement de pari. ROI indicatif uniquement.',
        ...(delayed ? { retard: delayedMeta(now) } : {}),
      };
      return view === 'app' ? projectPerformanceForApp(payload) : payload;
    });
  }

  function toMatchSummary(o, marketFilter = '') {
    const r = o.results || {};
    return {
      fixtureId: String(o.fixtureId ?? ''),
      date: String(o.date || '').slice(0, 10),
      kickoff: o.date ? String(o.date) : null,
      league: o.league || '?',
      home: o.home || null,
      away: o.away || null,
      score: Number.isFinite(r.homeScore) && Number.isFinite(r.awayScore) ? `${r.homeScore}-${r.awayScore}` : null,
      miTemps: Number.isFinite(r.homeHt) && Number.isFinite(r.awayHt) ? `${r.homeHt}-${r.awayHt}` : null,
      verified: r.resultVerified ?? null,
      favori: (() => { const f = favoriteOf(o.markets?.['1x2'] || []); return f ? { label: f.label, probPct: f.probPct } : null; })(),
      ...(marketFilter ? { favoriMarche: (() => { const f = favoriteOf(o.markets?.[marketFilter] || []); return f ? { label: f.label, probPct: f.probPct } : null; })(), marche: marketFilter } : {}),
      signature: o.signature?.code || null,
      complet: Boolean(o.signature?.complet),
      coherent: o.signature?.coherent !== false,
      concordance: {
        convergences: o.concordance?.convergences || 0,
        neutrals: o.concordance?.neutrals || 0,
        contradictions: o.concordance?.contradictions || 0,
      },
      intensity: o.intensity || null,
      marches: LAB_MARKETS.filter((key) => (o.markets?.[key] || []).some((sd) => Number.isFinite(sd?.probPct))).length,
      source: o.source || 'flashscore',
      capturedAt: o.capturedAt || null,
    };
  }

  // Chemin paresseux de /matches en mode jours : comptes depuis l'index
  // des compteurs, page lue dans les seuls jours necessaires. Retourne
  // null des qu'un filtre exige le parcours complet (repli automatique).
  async function slicedMatches(q) {
    const dayIndex = labStore.meta?.dayIndex;
    if (!dayIndex || !Object.keys(dayIndex).length || !labStore.meta?.dayIndexDedupeV3 || labStore.meta?.dayIndexCrossDayDupes) return null;
    if ((dayIndex.unknown?.n || 0) > 0) return null;
    const tri = String(q.get('tri')) === 'date-asc' ? 'date-asc' : 'date-desc';
    const dateFilter = String(q.get('date') || 'all');
    const leagueFilter = String(q.get('league') || 'all');
    const requestedSource = String(q.get('source') || 'observatoire');
    const sourceFilter = requestedSource === 'observatoire' ? 'flashscore' : requestedSource;
    const signatureFilter = String(q.get('signature') || '');
    const fixtureFilter = String(q.get('fixtureId') || '');
    const marketFilter = String(q.get('market') || '');
    const whenFilter = ['up', 'past'].includes(String(q.get('when') || '')) ? String(q.get('when')) : 'all';
    const zoneFilter = String(q.get('zone') || '').trim().toUpperCase();
    if (leagueFilter !== 'all' || signatureFilter || fixtureFilter || marketFilter || zoneFilter) return null;
    if (dateFilter !== 'all' && !/^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) return null;
    const onlyFlashscore = Object.values(dayIndex).every((c) => Object.keys(c?.sources || {}).every((src) => src === 'flashscore'));
    if (sourceFilter !== 'all' && !onlyFlashscore) return null;
    const parsedLimit = Number.parseInt(String(q.get('limit')), 10);
    const limit = Number.isFinite(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 200;
    const parsedOffset = Number.parseInt(String(q.get('offset')), 10);
    const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
    const days = (dateFilter === 'all' ? Object.keys(dayIndex) : (dayIndex[dateFilter] ? [dateFilter] : []))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    const counts = { total: 0, up: 0, past: 0, evaluable: 0, hits: 0, brierSum: 0 };
    const leagueSet = new Set();
    for (const d of days) {
      const c = dayIndex[d];
      counts.total += c?.n || 0;
      counts.up += c?.up || 0;
      counts.past += c?.past || 0;
      counts.evaluable += c?.evaluable || 0;
      counts.hits += c?.hits || 0;
      counts.brierSum += c?.brierSum || 0;
      for (const lg of c?.leagues || []) leagueSet.add(lg);
    }
    const orderedDays = [...days].sort((a, b) => (tri === 'date-asc' ? (a < b ? -1 : 1) : (a < b ? 1 : -1)));
    const page = [];
    let skipped = 0;
    for (const day of orderedDays) {
      if (page.length >= limit) break;
      const list = (await loadDayObs(day)) || [];
      const inWhen = list.filter((o) => whenFilter === 'all' || matchPhase(o) === whenFilter);
      inWhen.sort((a, b) => {
        const fa = String(a.fixtureId ?? '');
        const fb = String(b.fixtureId ?? '');
        const cmp = fa < fb ? -1 : fa > fb ? 1 : 0;
        return tri === 'date-asc' ? cmp : -cmp;
      });
      for (const o of inWhen) {
        if (skipped < offset) { skipped += 1; continue; }
        page.push(toMatchSummary(o));
        if (page.length >= limit) break;
      }
    }
    const dates = days
      .filter((d) => {
        const c = dayIndex[d];
        return whenFilter === 'up' ? (c?.up || 0) > 0 : whenFilter === 'past' ? (c?.past || 0) > 0 : (c?.n || 0) > 0;
      })
      .sort()
      .reverse();
    return {
      ok: true,
      version: configurationVersion(labOptions),
      total: whenFilter === 'up' ? counts.up : whenFilter === 'past' ? counts.past : counts.total,
      counts: {
        total: counts.total,
        up: counts.up,
        past: counts.past,
        evaluable: counts.evaluable,
        hits: counts.hits,
        brier: counts.evaluable ? Math.round((counts.brierSum / counts.evaluable) * 1000) / 1000 : null,
      },
      dates,
      leagues: [...leagueSet].sort((a, b) => a.localeCompare(b, 'fr')),
      sources: ['flashscore'],
      source: sourceFilter,
      matchs: page,
    };
  }

  async function handleMatches(q, auth, delayed = false) {
    const now = Date.now();
    const scope = delayed ? 'delayed' : 'full';
    // Vue publique : le chemin rapide par compteurs ne filtre pas par
    // heure, on repasse par la liste complète filtrée (48 h).
    // Phase 2b : lecture SQL des tables normalisées quand le binding D1 est
    // présent ; tout échec retombe sur les chemins blob ci-dessous.
    let sqlPayload = null;
    if (env.LAB_DB) {
      try {
        const sqlRes = await matchesFromD1(env.LAB_DB, q, { delayed, now });
        if (sqlRes) sqlPayload = { ...sqlRes, version: configurationVersion(labOptions) };
      } catch (err) {
        console.error('[worker] matches SQL D1 impossible, repli blob:', err?.message || err);
      }
    }
    const sliced = sqlPayload || delayed ? null : await slicedMatches(q);
    if (!sliced && !sqlPayload) await ensureObservationsLoaded();
    const visibleObs = sqlPayload ? [] : delayed
      ? (labStore.observations || []).filter((o) => isPubliclyVisible(o, now))
      : (labStore.observations || []);
    const payload = sqlPayload || sliced || cachedLab(`matches:${scope}:${q.get('tri') || ''}:${q.get('date') || 'all'}:${q.get('league') || 'all'}:${q.get('source') || 'flashscore'}:${q.get('limit') || ''}:${q.get('offset') || ''}:${q.get('signature') || ''}:${q.get('fixtureId') || ''}:${q.get('market') || ''}:${q.get('when') || ''}:${q.get('zone') || ''}`, () => {
      const tri = String(q.get('tri')) === 'date-asc' ? 'date-asc' : 'date-desc';
      const dateFilter = String(q.get('date') || 'all');
      const leagueFilter = String(q.get('league') || 'all');
      const requestedSource = String(q.get('source') || 'observatoire');
      const sourceFilter = requestedSource === 'observatoire' ? 'flashscore' : requestedSource;
      const parsedLimit = Number.parseInt(String(q.get('limit')), 10);
      const limit = Number.isFinite(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 200;
      const parsedOffset = Number.parseInt(String(q.get('offset')), 10);
      const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
      const signatureFilter = String(q.get('signature') || '');
      const fixtureFilter = String(q.get('fixtureId') || '');
      const marketFilter = String(q.get('market') || '');
      const whenFilter = ['up', 'past'].includes(String(q.get('when') || '')) ? String(q.get('when')) : 'all';
      const zoneFilter = String(q.get('zone') || '').trim().toUpperCase();
      const hasScore = (o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore);
      const baseFiltered = visibleObs.filter((o) => {
        if (dateFilter !== 'all' && String(o.date || '').slice(0, 10) !== dateFilter) return false;
        if (leagueFilter !== 'all' && (o.league || '?') !== leagueFilter) return false;
        if (sourceFilter !== 'all' && (o.source || 'flashscore') !== sourceFilter) return false;
        if (signatureFilter) {
          const want = signatureFilter.split('|').map((part) => part.trim());
          const have = String(o.signature?.code || '').split('|').map((part) => part.trim());
          if (!want.every((part, idx) => !part || part === '*' || part === '?' || have[idx] === part)) return false;
        }
        if (fixtureFilter && String(o.fixtureId ?? '') !== fixtureFilter) return false;
        // Filtre marché = definition « evaluable sur ce marche » des stats
        // (recordsForObs) : favori present sur le marche ET issue calculable.
        // Les a-venir (pas de score) restent affiches avec leur favori de
        // marche, mais sans etre evaluables. Un match sans favori sur le
        // marche ou avec issue non calculable malgre un score sort.
        if (marketFilter) {
          if (!favoriteOf(o.markets?.[marketFilter] || [])) return false;
          const outcome = labOutcomeFor(marketFilter, o.results || {});
          if (outcome === null && hasScore(o) && o.results?.resultVerified !== false) return false;
        }
        if (zoneFilter && zoneOfLeague(o.league).toUpperCase() !== zoneFilter) return false;
        return true;
      });
      const evaluableBase = baseFiltered.filter((o) => hasScore(o) && favoriteOf(o.markets?.['1x2'] || []));
      const countsHits = evaluableBase.filter((o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label).length;
      const counts = {
        total: baseFiltered.length,
        up: baseFiltered.filter((o) => matchPhase(o) === 'up').length,
        past: baseFiltered.filter((o) => matchPhase(o) === 'past').length,
        evaluable: evaluableBase.length,
        hits: countsHits,
        brier: evaluableBase.length
          ? Math.round((evaluableBase.reduce((sum, o) => {
              const fav = favoriteOf(o.markets?.['1x2'] || []);
              const hit = labOutcomeFor('1x2', o.results) === fav?.label ? 1 : 0;
              return sum + (fav.probPct / 100 - hit) ** 2;
            }, 0) / evaluableBase.length) * 1000) / 1000
          : null,
      };
      const filtered = whenFilter === 'all' ? baseFiltered
        : baseFiltered.filter((o) => matchPhase(o) === whenFilter);
      const sign = tri === 'date-asc' ? 1 : -1;
      const compare = (a, b) => (a < b ? -sign : a > b ? sign : 0);
      const sorted = [...filtered].sort((a, b) => {
        const byDate = compare(String(a.date || '').slice(0, 10), String(b.date || '').slice(0, 10));
        if (byDate !== 0) return byDate;
        return compare(String(a.fixtureId ?? ''), String(b.fixtureId ?? ''));
      });
      const dates = [...new Set(filtered.map((o) => String(o.date || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort().reverse();
      const leagues = [...new Set(filtered.map((o) => o.league || '?'))].sort((a, b) => a.localeCompare(b, 'fr'));
      const sourceNames = [...new Set(visibleObs.map((o) => o.source || 'flashscore'))].sort();
      const matchs = sorted.slice(offset, offset + limit).map((o) => toMatchSummary(o, marketFilter));
      return {
        ok: true,
        version: configurationVersion(labOptions),
        total: filtered.length,
        counts,
        dates,
        leagues,
        sources: sourceNames,
        source: sourceFilter,
        matchs,
        ...(delayed ? { retard: delayedMeta(now) } : {}),
      };
    });
    const withMeta = delayed ? { ...payload, retard: delayedMeta(now) } : payload;
    if (auth?.isAdmin) return withMeta;
    return {
      ...withMeta,
      source: 'observatoire',
      sources: [...new Set((withMeta.sources || []).map(() => 'observatoire'))],
      matchs: (withMeta.matchs || []).map((m) => ({ ...m, source: 'observatoire' })),
    };
  }

  async function handlePatterns(delayed = false) {
    const now = Date.now();
    return cachedLab(`patterns:${delayed ? 'delayed' : 'full'}`, async () => {
      const records = [];
      const byCode = new Map();
      const byBand = new Map();
      const byMovement = new Map();
      const consumePatterns = (items) => {
        for (const o of items) {
          records.push(...computeLabRecords([o]));
          if (!o.signature?.code) continue;
          if (!byCode.has(o.signature.code)) byCode.set(o.signature.code, []);
          byCode.get(o.signature.code).push(o);
          const fav = favoriteOf(o.markets?.['1x2'] || []);
          const bande = favoriteBand(fav?.probPct);
          if (bande) {
            const key = `${o.signature.code}||${bande}`;
            if (!byBand.has(key)) byBand.set(key, []);
            byBand.get(key).push(o);
          }
          if (fav) {
            const variation = variationFromSnapshots(o.snapshots || [], '1x2', fav.label);
            if (variation?.state) {
              const key = `${o.signature.code}||${variation.state}`;
              if (!byMovement.has(key)) byMovement.set(key, []);
              byMovement.get(key).push(o);
            }
          }
        }
      };
      let sqlObs = null;
      if (env.LAB_DB) {
        try { sqlObs = await fetchLightObservations(env.LAB_DB, { delayed, now, withSnapshots: true }); }
        catch (err) { console.error('[worker] patterns SQL D1 impossible, repli blob:', err?.message || err); }
      }
      if (sqlObs) consumePatterns(sqlObs);
      else await forEachDayLight(consumePatterns, delayed);
      const base = records.filter((r) => r.market === '1x2');
      const globalRate = marketMetrics(base, { ...labOptions, minLeagueN: labOptions.minSignatureN, serie: false }).taux ?? null;
      const baseHits = base.filter((r) => r.outcome === r.favoriteLabel).length;
      const evaluableOf = (items) => items.filter(
        (o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore) && o.results?.resultVerified !== false && favoriteOf(o.markets?.['1x2'] || [])
      );
      const hitOf = (o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label;
      const makeCandidate = (code, played, bande = null, mouvement = null) => {
        const hits = played.filter(hitOf).length;
        const p = twoProportionPValue(hits, played.length, baseHits - hits, base.length - played.length);
        const sorted = [...played].sort((x, y) => String(x.date || '').localeCompare(String(y.date || '')));
        const cut = Math.floor(sorted.length * 0.6);
        const splitTaux = (rows) => (rows.length ? Math.round((rows.filter(hitOf).length / rows.length) * 1000) / 10 : null);
        return {
          code, ...(bande ? { bande } : {}), ...(mouvement ? { mouvement } : {}), n: played.length, hits, taux: played.length ? Math.round((hits / played.length) * 1000) / 10 : null, p,
          nDecouverte: cut, tauxDecouverte: splitTaux(sorted.slice(0, cut)),
          nValidation: sorted.length - cut, tauxValidation: splitTaux(sorted.slice(cut)),
        };
      };
      const v1Candidates = [...byCode.entries()]
        .filter(([, items]) => evaluableOf(items).length >= labOptions.minSignatureN)
        .map(([code, items]) => makeCandidate(code, evaluableOf(items)));
      const bandCandidates = [...byBand.entries()]
        .filter(([, items]) => evaluableOf(items).length >= labOptions.minSignatureN)
        .map(([key, items]) => {
          const cut = key.lastIndexOf('||');
          return makeCandidate(key.slice(0, cut), evaluableOf(items), key.slice(cut + 2));
        });
      const movementCandidates = [...byMovement.entries()]
        .filter(([, items]) => evaluableOf(items).length >= labOptions.minSignatureN)
        .map(([key, items]) => {
          const cut = key.lastIndexOf('||');
          return makeCandidate(key.slice(0, cut), evaluableOf(items), null, key.slice(cut + 2));
        });
      const candidates = [...v1Candidates, ...bandCandidates, ...movementCandidates];
      const fdr = fdrAdjust(candidates.map((c) => c.p));
      candidates.forEach((c, i) => {
        c.qValue = fdr.qValues[i];
        c.significant = Number.isFinite(c.qValue) && c.qValue < 0.05;
      });
      return {
        ok: true,
        version: configurationVersion(labOptions),
        testsExplored: fdr.testsExplored,
        referenceTauxPct: globalRate,
        avertissement: 'Comparaisons multiples : correction FDR appliquée. Chaque motif porte sa validation temporelle (tauxValidation, 40 % les plus récents) : un motif n’est durable que si elle confirme la découverte.',
        motifs: candidates.sort((a, b) => (a.qValue == null) - (b.qValue == null) || a.qValue - b.qValue).slice(0, 50),
        ...(delayed ? { retard: delayedMeta(now) } : {}),
      };
    });
  }

  async function handleMovements(q, delayed = false) {
    const now = Date.now();
    const parsedLimitKey = Number.parseInt(String(q.get('limit')), 10);
    const limitKey = Number.isFinite(parsedLimitKey) ? Math.min(500, Math.max(1, parsedLimitKey)) : 100;
    const scope = delayed ? 'delayed' : 'full';
    return cachedLab(`movements:${scope}:${q.get('code') || ''}:${q.get('fixtureId') || ''}:${limitKey}:${q.get('vue') || ''}`, async () => {
      if (env.LAB_DB) {
        try {
          const sqlRes = await movementsFromD1(env.LAB_DB, q, { delayed, now });
          if (sqlRes) return { ...sqlRes, ...(delayed ? { retard: delayedMeta(now) } : {}) };
        } catch (err) {
          console.error('[worker] movements SQL D1 impossible, repli blob:', err?.message || err);
        }
      }
      await ensureObservationsWithRetry();
      const items = [];
      for (const o of (labStore.observations || []).filter((x) => !delayed || isPubliclyVisible(x, now))) {
        const bySide = new Map();
        for (const s of o.snapshots || []) {
          const key = `${s.market}|${s.side}`;
          if (!bySide.has(key)) bySide.set(key, []);
          bySide.get(key).push(s);
        }
        for (const [key, snapshots] of bySide) {
          const variation = variationFromSnapshots(snapshots);
          if (!variation) continue;
          const [market, side] = key.split('|');
          items.push({
            fixtureId: o.fixtureId, home: o.home, away: o.away, league: o.league, date: o.date,
            code: o.signature?.code || null, market, side, ...variation,
            delaiAvantCoupEnvoiH: hoursBeforeKickoff(o.kickoffAt || kickoffFromDate(o.date), variation.points?.at(-1)?.at),
          });
        }
      }
      const byPair = new Map();
      for (const it of items) {
        const k = `${it.fixtureId}|${it.market}`;
        const cur = byPair.get(k);
        if (!cur || Math.abs(it.deltaPp || 0) > Math.abs(cur.deltaPp || 0)) byPair.set(k, it);
      }
      const deduped = [...byPair.values()];
      const codeFilter = String(q.get('code') || '');
      const fixtureFilter = String(q.get('fixtureId') || '');
      // Code a masque : '*' (marges) ou '?' = n'importe quelle valeur du
      // bloc, comme le filtre signature de /matches. Sans cela, la fiche
      // d'une marge n'a jamais aucun mouvement.
      const wantParts = codeFilter ? codeFilter.split('|').map((part) => part.trim()) : null;
      const codeMatches = (code) => !wantParts || wantParts.every((part, idx) => !part || part === '*' || part === '?' || String(code || '').split('|').map((x) => x.trim())[idx] === part);
      const detail = String(q.get('vue') || '') === 'detail' && Boolean(fixtureFilter);
      const filtered = (detail ? items : deduped).filter((it) => codeMatches(it.code) && (!fixtureFilter || String(it.fixtureId) === fixtureFilter));
      if (detail) {
        filtered.sort((a, b) => (LAB_MARKETS.indexOf(a.market) - LAB_MARKETS.indexOf(b.market)) || String(a.side).localeCompare(String(b.side)));
      } else {
        filtered.sort((a, b) => Math.abs(b.deltaPp || 0) - Math.abs(a.deltaPp || 0) || String(b.date || '').localeCompare(String(a.date || '')));
      }
      const parsedLimit = Number.parseInt(String(q.get('limit')), 10);
      const limit = Number.isFinite(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 100;
      return { ok: true, total: filtered.length, items: filtered.slice(0, limit), ...(delayed ? { retard: delayedMeta(now) } : {}) };
    });
  }

  async function handleOdds(delayed = false, light = false) {
    const now = Date.now();
    const scope = `${delayed ? 'delayed' : 'full'}${light ? ':light' : ''}`;
    return cachedLab(`odds:${scope}`, async () => {
      let observations = null;
      if (env.LAB_DB) {
        try { observations = await fetchLightObservations(env.LAB_DB, { delayed, now, withAllSnapshots: true }); }
        catch (err) { console.error('[worker] odds SQL D1 impossible, repli blob:', err?.message || err); }
      }
      const aggregator = createOddsAggregator(labOptions);
      if (observations) {
        for (const o of observations) aggregator.add(o);
      } else {
        await forEachDayRaw((obs) => aggregator.add(obs), delayed);
      }
      const result = aggregator.result();
      if (light && result.mouvements_resultat) {
        result.mouvements_resultat = { ...result.mouvements_resultat, par_ligue_marche: [] };
      }
      return {
        ok: true,
        version: configurationVersion(labOptions),
        ...result,
        ...(delayed ? { retard: delayedMeta(now) } : {}),
      };
    });
  }

  async function handleDetector(delayed = false) {
    const now = Date.now();
    const scope = delayed ? 'delayed' : 'full';
    return cachedLab(`detector:${scope}`, async () => {
      let observations = null;
      if (env.LAB_DB) {
        try { observations = await fetchLightObservations(env.LAB_DB, { delayed, now, withSnapshots: true }); }
        catch (err) { console.error('[worker] detector SQL D1 impossible, repli blob:', err?.message || err); }
      }
      if (!observations) {
        observations = [];
        await forEachDayLight((items) => { observations.push(...items); }, delayed);
      }
      return {
        ok: true,
        version: configurationVersion(labOptions),
        avertissement: 'Détection en direct : ROI calculé sur la fenêtre de validation (40 % les plus récents) aux cotes relevées à la collecte, pas aux cotes de clôture. Statut « émergent » = provisoire.',
        ...detectSchemas(observations, {}),
        ...(delayed ? { retard: delayedMeta(now) } : {}),
      };
    });
  }

  function handleConvergences(delayed = false) {
    const now = Date.now();
    return cachedLab(`convergences:${delayed ? 'delayed' : 'full'}`, () => {
      const items = (labStore.observations || []).filter((o) => (!delayed || isPubliclyVisible(o, now)) && (o.concordance?.convergences || 0) > 0);
      return {
        ok: true,
        total: items.length,
        items: items.slice(0, 100).map((o) => ({
          fixtureId: o.fixtureId, home: o.home, away: o.away, league: o.league, date: o.date,
          code: o.signature?.code || null, ...o.concordance,
        })),
        ...(delayed ? { retard: delayedMeta(now) } : {}),
      };
    });
  }

  function handleContradictions(delayed = false) {
    const now = Date.now();
    return cachedLab(`contradictions:${delayed ? 'delayed' : 'full'}`, () => {
      const items = (labStore.observations || []).filter((o) => (!delayed || isPubliclyVisible(o, now)) && ((o.concordance?.contradictions || 0) > 0 || o.signature?.coherent === false));
      return {
        ok: true,
        total: items.length,
        items: items.slice(0, 100).map((o) => ({
          fixtureId: o.fixtureId, home: o.home, away: o.away, league: o.league, date: o.date,
          code: o.signature?.code || null,
          contradictions: o.concordance?.contradictions || 0, profil_incoherent: o.signature?.coherent === false,
        })),
        ...(delayed ? { retard: delayedMeta(now) } : {}),
      };
    });
  }

  function handleCompare(q, delayed = false) {
    const now = Date.now();
    return cachedLab(`compare:${delayed ? 'delayed' : 'full'}:${q.get('codes') || ''}`, () => {
      const codes = String(q.get('codes') || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6);
      const byCode = new Map();
      for (const o of (labStore.observations || []).filter((x) => !delayed || isPubliclyVisible(x, now))) {
        if (!codes.includes(o.signature?.code)) continue;
        if (!byCode.has(o.signature.code)) byCode.set(o.signature.code, []);
        byCode.get(o.signature.code).push(o);
      }
      const result = codes.map((code) => {
        const items = (byCode.get(code) || []).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
        const latest = items.at(-1);
        const fav = latest ? favoriteOf(latest.markets?.['1x2'] || []) : null;
        return {
          code,
          n: items.length,
          favori: fav?.label ?? null,
          taux_confirmation: marketMetrics(labRecords(items).filter((r) => r.market === '1x2'), labOptions).taux,
          signature: latest?.signature || null,
        };
      });
      return { ok: true, version: configurationVersion(labOptions), comparaison: result, ...(delayed ? { retard: delayedMeta(now) } : {}) };
    });
  }

  const goneEcarts = (successor) => (_req, _resLike) => {
    const headers = { Link: `<${successor}>; rel="successor-version"` };
    return jsonRes({ ok: false, error: 'Fonctionnalité Écarts abandonnée : Truevalue est désormais l’Observatoire seul (source Flashscore).' }, 410, headers);
  };

  async function handleCollectTickInternal(_ctx) {
    const { daysMode } = await prepareTick();
    const client = getClient();
    let tick = null;
    let tickError = null;
    try {
      tick = await runCollectTick({
        client,
        store: blobStore,
        labStore,
        labOptions,
        batchSize: cfg.workerBatchSize,
        windowDays: cfg.labBackfillDays,
        retentionDays: cfg.labRetentionDays,
        daysMode,
        normalizedDb: env.LAB_DB || null,
        ...(daysMode ? dayCallbacks() : {}),
      });
      dataVersion += 1;
    } catch (err) {
      tickError = err;
      console.error('[worker] tick de collecte impossible:', err?.message || err);
    }
    // En mode jours, labStore.observations ne contient que la tranche du
    // jour traite. Pour les alertes des perimetres suivis, on charge en
    // plus les fichiers-jours d'aujourd'hui a +7 jours presents dans
    // l'index : sans cela, un match a venir d'une date future n'est vu
    // par aucun tick tant que son jour n'est pas le jour traite (et sa
    // fraicheur est alors expiree). Les doublons avec la tranche sont
    // absorbes par la deduplication intra-tick du moteur d'alertes.
    let alertObservations = labStore.observations;
    if (daysMode) {
      try {
        const todayS = new Date().toISOString().slice(0, 10);
        const horizonS = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
        const futureDays = Object.keys(labStore.meta?.dayIndex || {}).filter((d) => d >= todayS && d <= horizonS).sort();
        if (futureDays.length) {
          await blobStore.loadDays(futureDays);
          const extra = [];
          for (const d of futureDays) {
            const arr = blobStore.getJson(dayKeyOf(d), []);
            if (Array.isArray(arr)) extra.push(...arr);
            blobStore.dropText(dayKeyOf(d));
          }
          if (extra.length) alertObservations = [...labStore.observations, ...extra];
        }
      } catch (err) {
        console.error('[worker] chargement des jours a venir pour les alertes impossible:', err?.message || err);
      }
      obsLoaded = false; obsLoadPromise = null;
      labStore.observations = [];
    }
    // Santé de la collecte : mêmes déclencheurs que le serveur historique.
    try {
      const status = client.status?.() || null;
      const success = tick?.kind === 'odds'
        ? (tick.observations > 0 || tick.resultsUpdated > 0 || (tick.evenements > 0 && (tick.cotes_echouees || 0) < tick.evenements))
        : tick?.kind === 'results' ? (tick.updated > 0) : false;
      let healthState = {};
      try { healthState = JSON.parse(settings.getSetting('collection_health_state') || '{}'); } catch { healthState = {}; }
      const health = evaluateCollectionHealth({
        status,
        run: { attempted: Boolean(tick) || tickError !== null, success, disabled: Boolean(tick?.skipped) },
        state: healthState,
      });
      let healthState2 = health.state;
      for (const a of health.alerts) {
        const sent = await alerts.notifyAdmin(a.text);
        if (sent.ok) {
          console.log(`[collecte] alerte admin ${a.kind} : envoyée`);
        } else {
          healthState2 = revertUndeliveredAlert(healthState2, a.kind);
          console.log(`[collecte] alerte admin ${a.kind} : non envoyée (${sent.reason || sent.description || sent.status || 'échec d’envoi'})`);
        }
      }
      settings.setSetting('collection_health_state', JSON.stringify(healthState2));
    } catch (err) {
      console.error('[collecte] évaluation de santé impossible:', err?.message || err);
    }
    let alertes = null;
    try {
      // Instantané statistique des alertes (configuration/ligue/marchés) :
      // persisté dans les réglages, rafraîchi au plus toutes les 30 min
      // depuis l'ensemble des observations chargées. Un échec ici ne
      // bloque jamais les envois (stats = instantané précédent ou null).
      let alertStats = null;
      try {
        let snap = null;
        try { snap = JSON.parse(settings.getSetting('alert_stats_snapshot') || 'null'); } catch { snap = null; }
        const stale = !snap || !Number.isFinite(snap.at) || (Date.now() - snap.at > 30 * 60_000);
        if (stale) {
          obsLoaded = false; obsLoadPromise = null;
          await ensureObservationsLoaded();
          const agg = aggregateAlertStats(labStore.observations || []);
          if (Object.keys(agg.byConfig).length || Object.keys(agg.byLeague).length) {
            snap = { at: Date.now(), ...agg };
            settings.setSetting('alert_stats_snapshot', JSON.stringify(snap));
          }
        }
        alertStats = snap && snap.byConfig ? snap : null;
      } catch (err) {
        console.error('[worker] instantané statistique des alertes impossible:', err?.message || err);
      }
      const labResult = await alerts.evaluateLabAndSend({ observations: alertObservations, stats: alertStats, maxAttempts: ALERT_MAX_ATTEMPTS_PER_TICK });
      if (labResult.envoyees > 0) bumpUsageSetting(settings, 'alert_sent', { by: labResult.envoyees });
      alertes = { envoyees: labResult.envoyees || 0, observatoire: labResult };
    } catch (err) {
      alertes = { envoyees: 0, erreur: err?.message || String(err) };
    }
    // Rappels d'échéance Pro (J-3/J-1/grâce), parité Express : seulement
    // quand l'accès est conditionné au paiement. Chaque envoi coûte une
    // subrequest mais les fenêtres sont marquées une fois par échéance.
    let rappelsExpiration = null;
    try {
      if (cfg.paymentsEnabled) {
        rappelsExpiration = await sendDueExpiryReminders({
          subscriptions: settings.listSubscriptions(),
          getMarker: (key) => settings.getSetting(key),
          claimMarker: (key, value) => settings.claimSettingOnce(key, value),
          sendToUser: (uid, text) => alerts.sendMessageToUser(uid, text),
        });
      }
    } catch (err) {
      console.error('[worker] rappels d’échéance impossibles:', err?.message || err);
    }
    await mergeAlertsStateBeforeFlush();
    // Sauvegarde quotidienne de store-meta (une fois par jour, puis
    // flushée avec le reste du tick) : protection contre les pertes
    // d'état (restauration via `npm run backup:restore`).
    let sauvegarde = null;
    try {
      sauvegarde = await runDailyBackup({ blobStore, settings });
      if (sauvegarde?.done) console.log('[worker] sauvegarde quotidienne:', sauvegarde.key);
    } catch (err) {
      console.error('[worker] sauvegarde quotidienne impossible:', err?.message || err);
    }
    const stockage = await settings.flush().catch((err) => ({ error: err?.message || String(err) }));
    return { tick, tickError: tickError?.message || null, alertes, rappelsExpiration, sauvegarde, stockage };
  }

  // Cle de cache edge canonique : parametres effectifs seulement, pour
  // qu'une seule orthographe soit calculee par colo et par minute.
  function canonicalCacheKey(routePath, q, delayed = false) {
    const u = new URL('https://cache.truevalue.internal' + routePath);
    // Une réponse publique retardée et une réponse Pro temps réel ne se
    // mélangent jamais dans le cache edge.
    u.searchParams.set('scope', delayed ? 'delayed' : 'full');
    if (routePath.endsWith('/configurations')) {
      const minN = Math.max(1, Number.parseInt(String(q.get('minN') || '1'), 10) || 1);
      const balancedRaw = String(q.get('balanced') || '');
      if (['0', '1', 'true', 'false'].includes(balancedRaw)) u.searchParams.set('balanced', balancedRaw);
      const requestedSource = String(q.get('source') || 'observatoire');
      u.searchParams.set('minN', String(minN));
      u.searchParams.set('intensity', String(q.get('intensity') || 'all'));
      u.searchParams.set('market', String(q.get('market') || 'all'));
      u.searchParams.set('source', requestedSource === 'observatoire' ? 'flashscore' : requestedSource);
      const parts = ['configurations', 'marges'].includes(String(q.get('parts'))) ? String(q.get('parts')) : 'all';
      u.searchParams.set('parts', parts);
      if (String(q.get('view')) === 'app') u.searchParams.set('view', 'app');
    } else if (routePath.endsWith('/performance')) {
      const minN = Math.max(1, Number.parseInt(String(q.get('minN') || '', 10) || 0) || labOptions.minLeagueN);
      u.searchParams.set('market', String(q.get('market') || 'all'));
      u.searchParams.set('league', String(q.get('league') || 'all'));
      u.searchParams.set('minN', String(minN));
      if (String(q.get('view')) === 'app') u.searchParams.set('view', 'app');
    } else if (routePath.endsWith('/movements')) {
      const parsedLim = Number.parseInt(String(q.get('limit')), 10);
      const lim = Number.isFinite(parsedLim) ? Math.min(500, Math.max(1, parsedLim)) : 100;
      if (q.get('code')) u.searchParams.set('code', q.get('code'));
      if (q.get('fixtureId')) u.searchParams.set('fixtureId', q.get('fixtureId'));
      u.searchParams.set('limit', String(lim));
    } else if (routePath.endsWith('/compare')) {
      const codes = String(q.get('codes') || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6);
      u.searchParams.set('codes', codes.join(','));
    } else if (routePath.endsWith('/odds')) {
      if (String(q.get('light')) === '1') u.searchParams.set('light', '1');
    }
    return u.toString();
  }

  // Cache edge (60 s, s-maxage seulement : les navigateurs ne cachent pas)
  // pour les lectures analytiques identiques pour tous les appelants.
  // Evite de recalculer les agregats lourds sur chaque isolate froid.
  // Serialisation des calculs analytiques lourds dans l'isolate : au boot,
  // configurations+performance partent en parallele ; leurs graphes
  // transitoires cumules depassaient le heap (503 intermittents).
  let analyticsChain = Promise.resolve();
  function serializedAnalytics(build) {
    const run = analyticsChain.then(build, build);
    analyticsChain = run.then(() => {}, () => {});
    return run;
  }

  async function edgeCachedJson(ctx, routePath, q, build, delayed = false) {
    const cacheApi = typeof caches !== 'undefined' ? caches.default : null;
    if (!cacheApi) {
      try {
        return jsonRes(await build());
      } catch (err) {
        if (err?.storageError) return errRes(503, 'Stockage temporairement indisponible.');
        throw err;
      }
    }
    const key = canonicalCacheKey(routePath, q, delayed);
    try {
      const hit = await cacheApi.match(key);
      if (hit) return hit;
    } catch { /* cache indisponible : calcul direct */ }
    const heavy = routePath.endsWith('/configurations') || routePath.endsWith('/performance') || routePath.endsWith('/odds') || routePath.endsWith('/patterns') || routePath.endsWith('/detector') || routePath.endsWith('/movements');
    let payload;
    try {
      payload = heavy ? await serializedAnalytics(build) : await build();
    } catch (err) {
      if (err?.storageError) return errRes(503, 'Stockage temporairement indisponible.');
      throw err;
    }
    // Lectures lourdes : 300 s en edge pour ne recalculer a froid qu'une
    // fois par colo toutes les 5 minutes (60 s multipliait les 1102).
    const ttl = heavy ? 300 : 60;
    // max-age=0 côté navigateur (revalidation à chaque fetch) : seul
    // le cache edge profite du TTL — sinon un refresh avant expiration
    // ressert le corps caché au navigateur sans toucher au réseau.
    const res = jsonRes(payload, 200, { 'Cache-Control': `public, max-age=0, s-maxage=${ttl}` });
    const storing = cacheApi.put(key, res.clone()).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(storing);
    else await storing;
    return res;
  }

  async function fetchHandler(request, ctx) {
    try { if (env.SESSION_SECRET) process.env.SESSION_SECRET = String(env.SESSION_SECRET).trim(); } catch { /* process absent */ }
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method || 'GET';
    const clientIp = request.headers.get('cf-connecting-ip')?.split(',')[0]?.trim() || request.headers.get('x-forwarded-for')?.split(',').pop()?.trim() || 'unknown';

    const isApi = path.startsWith('/api/');
    if (isApi) {
      const lim = apiLimiter(clientIp);
      if (lim.limited) return jsonRes({ ok: false, error: 'Trop de requêtes. Veuillez patienter quelques secondes.' }, 429, { 'Retry-After': String(lim.retryAfter), 'X-RateLimit-Limit': '120', 'X-RateLimit-Remaining': String(lim.remaining) });
      // Bucket sensible : POST uniquement. Les lectures (statut auth,
      // observatoire) saturaient le plafond en navigation normale et
      // renvoyaient 429 sur le login admin ; la brute-force visée est
      // aux POST (auth Telegram, login/claim admin, billing).
      const sensitivePaths = ['/api/auth', '/api/billing/checkout', '/api/billing/crypto/checkout', '/api/billing/promo', '/api/billing/affiliate', '/api/v2', '/api/observatoire', '/api/lab/v2', '/api/cron/sync'];
      if (method !== 'GET' && sensitivePaths.some((p) => path.startsWith(p))) {
        const slim = sensitiveLimiter(clientIp);
        if (slim.limited) return jsonRes({ ok: false, error: 'Trop de requêtes. Veuillez patienter quelques secondes.' }, 429, { 'Retry-After': String(slim.retryAfter), 'X-RateLimit-Limit': '20', 'X-RateLimit-Remaining': String(slim.remaining) });
      }
    }

    const body = method === 'POST' ? await request.json().catch(() => null) : null;
    const q = url.searchParams;
    let routePath = path;
    if (routePath.startsWith('/api/observatoire/')) routePath = routePath.replace('/api/observatoire/', '/api/lab/v2/');

    // Pages documentaires et fichiers de découverte.
    if (method === 'GET' && ['/about', '/contact', '/privacy', '/terms'].includes(path)) {
      return htmlRes(renderLegalPage(path.slice(1), cfg.publicBaseUrl));
    }
    if (method === 'GET' && path === '/.well-known/security.txt') {
      return new Response([
        'Contact: https://t.me/truvaluebot',
        'Expires: 2027-11-30T00:00:00.000Z',
        'Preferred-Languages: fr',
        `Canonical: ${cfg.publicBaseUrl}/.well-known/security.txt`,
        '',
      ].join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
    }
    if (method === 'GET' && path === '/llms.txt') {
      return new Response([
        '# Truevalue',
        '',
        '> Outil d’analyse statistique des probabilités de marchés football, sous forme de Mini App Telegram. Site privé, non indexé, 18+, aucun gain garanti.',
        '',
        '## Pages publiques',
        `- [À propos](${cfg.publicBaseUrl}/about) : fonctionnement et sources de l’outil.`,
        `- [Contact](${cfg.publicBaseUrl}/contact) : contact via le bot Telegram.`,
        `- [Confidentialité](${cfg.publicBaseUrl}/privacy) : données stockées localement et traitement des sessions.`,
        `- [CGU](${cfg.publicBaseUrl}/terms) : conditions d’utilisation et avertissements.`,
        '',
      ].join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
    }
    if (method === 'GET' && path === '/AGENTS.md') {
      return new Response('# Truevalue\n\nMini App Telegram privée, non indexée. Pour comprendre l’outil et les règles d’audit, voir /llms.txt et /about.\n', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
      });
    }

    // Assets statiques (SPA) servis par le binding ASSETS hors API.
    if (!isApi && method === 'GET' && env.ASSETS?.fetch) {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status !== 404) {
        const headers = new Headers(assetRes.headers);
        if (!headers.has('content-security-policy')) headers.set('Content-Security-Policy', CSP_HTML);
        headers.set('X-Robots-Tag', 'noindex, nofollow');
        return new Response(assetRes.body, { status: assetRes.status, headers });
      }
    }

    if (!isApi) return errRes(404, 'Route inconnue.');

    // Liveness : répond même si le stockage est momentanément inaccessible.
    if (method === 'GET' && routePath === '/api/health') {
      return jsonRes({ ok: true, sources: ['observatoire'], enabled: { observatoire: cfg.flashscoreEnabled !== false } });
    }

    try {
      await ensureLoaded();
    } catch (err) {
      console.error('[worker] hydratation impossible:', err?.message || err);
      return errRes(503, 'Stockage temporairement indisponible.');
    }

    // Relecture fraîche du magasin puis auth : rôle/isPro/abonnements
    // lisent la copie en mémoire de l'isolat, potentiellement périmée.
    await refreshCoreIfStale();
    const auth = authFrom(request);

    // --- Santé ---
    if (method === 'GET' && routePath === '/api/ready') {
      const problems = [];
      if (!blobStore.enabled) problems.push(`stockage ${storageKind === 'r2' ? 'R2' : storageKind === 'd1' ? 'D1' : 'Supabase'} inactif (configuration manquante)`);
      const persistence = settings.getPersistenceStatus?.();
      if (persistence && persistence.etat !== 'ok') problems.push('persistance en erreur');
      const inGrace = Date.now() - startedAt < 120_000;
      if (!inGrace) {
        const collectedAt = Date.parse(labStore.meta?.collectedAt || '');
        if (!(Number.isFinite(collectedAt) && Date.now() - collectedAt < 24 * 3600_000)) problems.push('aucune donnée Observatoire fraîche');
      }
      return jsonRes({
        ok: problems.length === 0,
        ...(problems.length ? { problems } : {}),
        storage: blobStore.enabled ? storageKind : 'local',
        persistence: persistence?.etat || 'unknown',
      }, problems.length ? 503 : 200);
    }

    // --- Anciennes routes Écarts : 410 ---
    const goneMap = {
      '/api/compare': '/api/observatoire/performance',
      '/api/configurations': '/api/observatoire/configurations',
      '/api/signals': '/api/observatoire/performance',
      '/api/signals/results': '/api/observatoire/performance',
      '/api/calibration': '/api/observatoire/performance',
      '/api/v2/ecarts': '/api/observatoire/performance',
      '/api/v2/matchs': '/api/observatoire/matches',
      '/api/v2/bilan': '/api/observatoire/performance',
      '/api/v2/resultats': '/api/observatoire/matches',
      '/api/v2/sources/status': '/api/observatoire/overview',
      '/api/sources': '/api/observatoire/overview',
      '/api/sources/arbworld': '/api/observatoire/overview',
      '/api/sources/polymarket': '/api/observatoire/overview',
      '/api/sources/espn': '/api/observatoire/overview',
      '/api/sources/sportscore': '/api/observatoire/overview',
    };
    if (goneMap[routePath] || routePath.startsWith('/api/v2/ecarts/')) {
      return goneEcarts(goneMap[routePath] || '/api/observatoire/performance')(request, null);
    }
    if ((method === 'POST') && routePath === '/api/calibration/sync') {
      return goneEcarts('/api/observatoire/performance')(request, null);
    }

    // --- Observatoire (lecture) ---
    // Les routes du Lab sont les seules à payer le parsing du fichier
    // d'observations sur un isolate froid.
    // Accès public : paiements actifs + non-Pro non-admin => lectures
    // retardées de 48 h (jamais de 403 sur les données).
    const delayed = isDelayedView(auth);
    if (routePath.startsWith('/api/lab/v2/')) {
      // En mode jours, overview (compteurs), matches (tranches par jour,
      // repli complet gere dans le handler) et collecte manuelle (prepareTick
      // charge le seul jour vise) ne paient pas le chargement integral.
      const hasDayIndex = Boolean(labStore.meta?.dayIndex);
      const skipFullLoad = hasDayIndex && (
        routePath === '/api/lab/v2/overview'
        || (routePath === '/api/lab/v2/matches' && method === 'GET')
        || routePath === '/api/lab/v2/collect'
        // Routes lourdes : agrégation en flux par jour dans les handlers
        // (forEachDayLight) — pas de chargement complet en isolat froid.
        || routePath === '/api/lab/v2/configurations'
        || routePath === '/api/lab/v2/performance'
        || routePath === '/api/lab/v2/patterns'
        || routePath === '/api/lab/v2/odds'
        || routePath === '/api/lab/v2/detector'
        || routePath === '/api/lab/v2/movements'
      );
      if (!skipFullLoad) {
        try {
          await ensureObservationsWithRetry();
        } catch (err) {
          console.error('[worker] chargement observations impossible apres essai :', err?.message || err);
          return errRes(503, 'Stockage temporairement indisponible.');
        }
      }
    }
    if (method === 'GET' && routePath === '/api/lab/v2/overview') {
      const payload = await handleOverview(delayed);
      if (!auth.isAdmin) payload.source = { active: Boolean(payload.source?.active), blocked: Boolean(payload.source?.blocked) };
      return jsonRes(payload);
    }
    if (method === 'GET' && routePath === '/api/lab/v2/configurations') return edgeCachedJson(ctx, routePath, q, () => handleConfigurations(q, delayed), delayed);
    if (method === 'GET' && routePath === '/api/lab/v2/performance') return edgeCachedJson(ctx, routePath, q, () => handlePerformance(q, delayed), delayed);
    if (method === 'GET' && routePath === '/api/lab/v2/matches') return jsonRes(await handleMatches(q, auth, delayed));
    if (method === 'GET' && routePath === '/api/lab/v2/patterns') return edgeCachedJson(ctx, routePath, q, () => handlePatterns(delayed), delayed);
    if (method === 'GET' && routePath === '/api/lab/v2/odds') return edgeCachedJson(ctx, routePath, q, () => handleOdds(delayed, String(q.get('light')) === '1'), delayed);
    if (method === 'GET' && routePath === '/api/lab/v2/detector') return edgeCachedJson(ctx, routePath, q, () => handleDetector(delayed), delayed);
    if (method === 'GET' && routePath === '/api/lab/v2/movements') return edgeCachedJson(ctx, routePath, q, () => handleMovements(q, delayed), delayed);
    if (method === 'GET' && routePath === '/api/lab/v2/convergences') return edgeCachedJson(ctx, routePath, q, () => handleConvergences(delayed), delayed);
    if (method === 'GET' && routePath === '/api/lab/v2/contradictions') return edgeCachedJson(ctx, routePath, q, () => handleContradictions(delayed), delayed);
    if (method === 'GET' && routePath === '/api/lab/v2/compare') return edgeCachedJson(ctx, routePath, q, () => handleCompare(q, delayed), delayed);

    // --- Collecte admin manuelle (un micro-lot) ---
    if (method === 'POST' && routePath === '/api/lab/v2/collect') {
      const denied = requireAdmin(auth);
      if (denied) return denied;
      const date = String(body?.date || q.get('date') || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return errRes(400, 'Date invalide (YYYY-MM-DD).');
      const client = getClient();
      if (!client?.enabled) return errRes(503, 'Flashscore désactivé (FLASHSCORE_ENABLED=0).');
      try {
        const { daysMode } = await prepareTick();
        const summary = await runCollectTick({ client, store: blobStore, labStore, labOptions, batchSize: cfg.workerBatchSize, windowDays: cfg.labBackfillDays, retentionDays: cfg.labRetentionDays, forcedDate: date, daysMode, normalizedDb: env.LAB_DB || null, ...(daysMode ? dayCallbacks() : {}) });
        if (daysMode) {
          obsLoaded = false; obsLoadPromise = null;
          labStore.observations = [];
        }
        await mergeAlertsStateBeforeFlush();
    const stockage = await settings.flush().catch((err) => ({ error: err?.message || String(err) }));
        dataVersion += 1;
        return jsonRes({ ok: true, source: 'flashscore', stockage, ...summary });
      } catch (err) {
        return errRes(502, err?.message || 'Collecte impossible.');
      }
    }

    // --- Cron externe (compat) : un micro-lot + santé + alertes + flush ---
    if (method === 'POST' && routePath === '/api/cron/sync') {
      if (!cfg.cronSecret) return errRes(503, 'CRON_SECRET non configuré sur ce serveur.');
      const provided = String(request.headers.get('x-cron-secret') || '');
      const a = Buffer.from(provided); const b = Buffer.from(cfg.cronSecret);
      const equal = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (!provided || !equal) return errRes(401, 'Secret cron invalide.');
      const result = await handleCollectTickInternal(ctx);
      return jsonRes({ ok: true, lab: result.tick, alertes: result.alertes, stockage: result.stockage });
    }

    // --- Auth ---
    if (method === 'GET' && routePath === '/api/auth/status') {
      const paymentsEnabled = Boolean(cfg.paymentsEnabled);
      const sub = paymentsEnabled && auth.telegramUserId ? settings.getSubscription(auth.telegramUserId) : null;
      return jsonRes({
        ok: true,
        authenticated: auth.authenticated,
        role: auth.role,
        is_admin: auth.isAdmin,
        is_pro: paymentsEnabled ? auth.isPro : true,
        payments_enabled: paymentsEnabled,
        telegram_user_id: auth.telegramUserId,
        username: auth.username,
        first_name: auth.firstName,
        subscription_expires_at: sub?.expires_at || null,
        subscription_plan: sub?.plan || null,
        admin_configured: isAdminConfigured(),
        admin_claimed: isAdminClaimed(),
        billing_configured: paymentsEnabled ? Boolean(cfg.telegramBotToken) : false,
        pro_price_stars: buildProPlans(cfg).find((p) => p.id === 'monthly').priceStars,
        pro_plans: buildProPlans(cfg),
        nowpayments_enabled: Boolean(cfg.nowPaymentsEnabled),
        crypto_plans: buildCryptoPlans(cfg),
        usage: publicUsageSummary(settings.getSetting(USAGE_COUNTERS_KEY)),
        subscription_grace_until:
          sub?.expires_at && Number.isFinite(Date.parse(sub.expires_at))
            ? new Date(Date.parse(sub.expires_at) + PRO_GRACE_MS).toISOString()
            : null,
        affiliate_code: affiliateCodeForUserId(auth.telegramUserId),
        affiliate_start_param: affiliateStartParam(auth.telegramUserId),
      });
    }
    if (method === 'POST' && routePath === '/api/auth/telegram') {
      const verified = verifyTelegramInitData(body?.initData, cfg.telegramBotToken);
      if (!verified.ok) return errRes(401, verified.error);
      // Attribution affiliée par lien bot (premier gagne, best effort).
      try {
        const affId = affiliateIdFromStartParam(verified.startParam);
        if (affId) {
          const attr = promo.recordAttribution(String(verified.user.id), affId);
          if (attr.attributed) await flushState(ctx);
        }
      } catch { /* best effort */ }
      const paymentsEnabled = Boolean(cfg.paymentsEnabled);
      const sub = paymentsEnabled ? settings.getSubscription(verified.user.id) : null;
      const isPro = paymentsEnabled ? Boolean(sub?.active) : true;
      const token = signSessionToken({
        role: 'user', isPro,
        telegramUserId: verified.user.id,
        username: verified.user.username,
        firstName: verified.user.first_name,
        lang: verified.user.language_code || null,
      });
      bumpUsageSetting(settings, 'auth_ok');
      return jsonRes({
        ok: true, token,
        auth: {
          authenticated: true, role: 'user', is_admin: false, is_pro: isPro,
          payments_enabled: paymentsEnabled,
          telegram_user_id: verified.user.id,
          username: verified.user.username,
          first_name: verified.user.first_name,
          subscription_expires_at: sub?.expires_at || null,
          subscription_plan: sub?.plan || null,
          pro_price_stars: buildProPlans(cfg).find((p) => p.id === 'monthly').priceStars,
          pro_plans: buildProPlans(cfg),
          nowpayments_enabled: Boolean(cfg.nowPaymentsEnabled),
          crypto_plans: buildCryptoPlans(cfg),
          usage: publicUsageSummary(settings.getSetting(USAGE_COUNTERS_KEY)),
          subscription_grace_until:
            sub?.expires_at && Number.isFinite(Date.parse(sub.expires_at))
              ? new Date(Date.parse(sub.expires_at) + PRO_GRACE_MS).toISOString()
              : null,
          affiliate_code: affiliateCodeForUserId(verified.user.id),
          affiliate_start_param: affiliateStartParam(verified.user.id),
        },
      });
    }
    if (method === 'POST' && routePath === '/api/auth/admin/claim') {
      if (isAdminConfigured()) return errRes(409, 'Un accès administrateur est déjà configuré. Utilisez la connexion admin.');
      const passcode = typeof body?.passcode === 'string' ? body.passcode : '';
      if (passcode.length < 8) return errRes(400, 'Le code administrateur doit contenir au moins 8 caractères.');
      const claimed = settings.claimSettingOnce('admin_passcode_hash', hashPasscode(passcode));
      if (!claimed) return errRes(409, 'L’accès administrateur vient déjà d’être initialisé.');
      await flushState(ctx);
      const token = signSessionToken({ role: 'admin', isPro: true });
      return jsonRes({
        ok: true, token,
        auth: { authenticated: true, role: 'admin', is_admin: true, is_pro: true, admin_configured: true, admin_claimed: true },
      }, 201);
    }
    if (method === 'POST' && routePath === '/api/auth/admin/login') {
      if (!isAdminConfigured()) return errRes(403, 'Aucun accès administrateur configuré. Initialisez-le d’abord.');
      const passcode = typeof body?.passcode === 'string' ? body.passcode : '';
      if (!passcode) return errRes(400, 'Code administrateur requis.');
      const envValid = cfg.adminPasscode ? verifyEnvPasscode(passcode, cfg.adminPasscode) : false;
      const storedHash = settings.getSetting('admin_passcode_hash');
      const hashValid = envValid || (storedHash ? verifyPasscodeHash(passcode, storedHash) : false);
      if (!envValid && !hashValid) return errRes(401, 'Code administrateur invalide.');
      const token = signSessionToken({ role: 'admin', isPro: true });
      return jsonRes({
        ok: true, token,
        auth: { authenticated: true, role: 'admin', is_admin: true, is_pro: true, admin_configured: true, admin_claimed: isAdminClaimed() },
      });
    }
    if (method === 'POST' && routePath === '/api/auth/admin/pro-preview') {
      const denied = requireAdmin(auth);
      if (denied) return denied;
      if (!cfg.paymentsEnabled) return errRes(410, 'Le paiement est actuellement désactivé.');
      const enabled = body?.enabled !== false;
      const token = signSessionToken({ role: 'admin', isPro: enabled, proPreviewOff: !enabled });
      return jsonRes({ ok: true, token, is_pro: enabled, is_admin: true });
    }

    // --- Billing ---
    if (method === 'POST' && routePath === '/api/billing/checkout') {
      if (!cfg.paymentsEnabled) return errRes(410, 'Le paiement est actuellement désactivé.');
      if (!cfg.telegramBotToken) return errRes(503, 'Paiement Telegram Stars non configuré sur ce serveur (TELEGRAM_BOT_TOKEN requis).');
      if (!auth.authenticated || !auth.telegramUserId) return errRes(401, 'Ouvrez Truevalue depuis Telegram et authentifiez votre session avant de souscrire.');
      const requestedPlan = body?.plan;
      const plan = !requestedPlan ? proPlanById(cfg, 'monthly') : proPlanById(cfg, requestedPlan);
      if (!plan) return errRes(400, 'Formule d’abonnement inconnue.');
      let promoRecord = null;
      const promoInput = normalizePromoCode(body?.promoCode);
      if (body?.promoCode && !promoInput) return errRes(400, promoReasonMessage('code_invalide'));
      if (promoInput) {
        const pv = promo.validateForUser(promoInput, auth.telegramUserId);
        if (!pv.ok) return errRes(400, promoReasonMessage(pv.reason));
        if (pv.code.type !== 'percent') return errRes(400, promoReasonMessage('code_non_reduction'));
        promoRecord = pv.code;
      }
      const amountStars = promoRecord ? discountedStars(plan.priceStars, promoRecord.value) : plan.priceStars;
      const invoicePayload = JSON.stringify({
        telegramUserId: auth.telegramUserId, plan: plan.id, nonce: crypto.randomUUID(),
        ...(promoRecord ? { promoCode: promoRecord.code } : {}),
      });
      try {
        const tgResp = await doFetch(`https://api.telegram.org/bot${cfg.telegramBotToken}/createInvoiceLink`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `Truevalue Pro · ${plan.days} jours`,
            description: 'Accès complet à l’Observatoire, seuils ajustables et signatures sans limite.',
            payload: invoicePayload,
            currency: 'XTR',
            prices: [{ label: `Abonnement Truevalue Pro (${plan.days} jours)`, amount: amountStars }],
          }),
          signal: AbortSignal.timeout(8_000),
        });
        const tgBody = await tgResp.json().catch(() => null);
        if (!tgResp.ok || !tgBody?.ok || !tgBody?.result) return errRes(502, 'Impossible de générer la facture Telegram Stars.');
        return jsonRes({
          ok: true, invoice_url: tgBody.result, currency: 'XTR', amount_stars: amountStars, plan: plan.id, days: plan.days,
          ...(promoRecord ? { promo_code: promoRecord.code, discount_percent: promoRecord.value, full_amount_stars: plan.priceStars } : {}),
        });
      } catch {
        return errRes(502, 'Service de paiement Telegram temporairement indisponible.');
      }
    }
    if (method === 'POST' && routePath === '/api/billing/telegram-webhook') {
      if (!cfg.telegramWebhookSecret) return errRes(503, 'Webhook Telegram non configuré sur ce serveur.');
      const headerSecret = request.headers.get('x-telegram-bot-api-secret-token') || '';
      const a = Buffer.from(headerSecret); const b = Buffer.from(cfg.telegramWebhookSecret);
      const equal = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (!headerSecret || !equal) return errRes(401, 'Signature webhook invalide.');
      const update = body || {};
      const command = await alerts.handleUpdate(update);
      if (command.handled) {
        await flushState(ctx);
        return jsonRes({ ok: true, command: command.command || null, error: command.error || null });
      }
      if (!cfg.paymentsEnabled) return jsonRes({ ok: true, ignored: true, reason: 'paiements désactivés' });
      if (update.pre_checkout_query && cfg.telegramBotToken) {
        try {
          await doFetch(`https://api.telegram.org/bot${cfg.telegramBotToken}/answerPreCheckoutQuery`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pre_checkout_query_id: update.pre_checkout_query.id, ok: true }),
            signal: AbortSignal.timeout(5_000),
          });
        } catch (err) {
          console.error('Erreur answerPreCheckoutQuery:', err);
        }
      }
      const sp = update.message?.successful_payment;
      if (sp) {
        let parsedPayload = {};
        try { parsedPayload = JSON.parse(sp.invoice_payload || '{}'); } catch { parsedPayload = {}; }
        const userId = parsedPayload.telegramUserId || update.message?.from?.id;
        const plan = proPlanById(cfg, parsedPayload.plan || 'monthly');
        const chargeId = sp.telegram_payment_charge_id || null;
        const promoRecord = normalizePromoCode(parsedPayload.promoCode) ? promo.getCode(parsedPayload.promoCode) : null;
        const promoPercent = promoRecord?.type === 'percent' ? promoRecord.value : null;
        const expectedStars = plan && promoPercent ? discountedStars(plan.priceStars, promoPercent) : plan?.priceStars;
        if (userId && plan && sp.currency === 'XTR' && Number(sp.total_amount || 0) >= expectedStars) {
          const existing = settings.getSubscription(userId);
          // Anti-rejeu : paiements déjà crédités conservés par utilisateur
          // (liste dans les réglages) ; sans identifiant, aucun
          // crédit (fail closed) — parité Express.
          const chargesKey = `processed_charges:${userId}`;
          let processedCharges = [];
          try { processedCharges = JSON.parse(settings.getSetting(chargesKey) || '[]'); } catch { processedCharges = []; }
          if (!Array.isArray(processedCharges)) processedCharges = [];
          // existing.charge_id compte aussi comme traité : dernier paiement
          // d'avant la liste (ou fenêtre de crash entre les deux écritures).
          if (chargeId && !processedCharges.includes(chargeId) && existing?.charge_id !== chargeId) {
            // Cumul : la nouvelle période s'ajoute au temps restant éventuel.
            const now = Date.now();
            const existingExpiry = existing?.active ? Date.parse(existing.expires_at || '') : NaN;
            const base = Number.isFinite(existingExpiry) && existingExpiry > now ? existingExpiry : now;
            const expiresAt = new Date(base + plan.days * 86_400_000).toISOString();
            settings.upsertSubscription({
              telegramUserId: String(userId),
              status: 'active',
              plan: plan.id,
              expiresAt,
              chargeId,
            });
            const seeded = existing?.charge_id && !processedCharges.includes(existing.charge_id) ? [existing.charge_id] : [];
            settings.setSetting(chargesKey, JSON.stringify([...processedCharges, ...seeded, chargeId]));
            recordCreditedPaymentPromo(promo, {
              userId: String(userId),
              promoCode: promoPercent ? promoRecord.code : null,
              paymentRef: chargeId,
              currency: 'stars',
              amountPaid: Number(sp.total_amount || 0),
            });
          } else if (chargeId && existing?.charge_id === chargeId && !processedCharges.includes(chargeId)) {
            // Bloqué par le charge_id courant : le mémoriser dans la liste
            // pour qu'un rejeu après un paiement ultérieur reste bloqué.
            settings.setSetting(chargesKey, JSON.stringify([...processedCharges, chargeId]));
          }
        }
      }
      await flushState(ctx);
      return jsonRes({ ok: true });
    }

    // --- Paiement crypto NOWPayments (parité Express) ---
    if (method === 'POST' && routePath === '/api/billing/crypto/checkout') {
      if (!cfg.nowPaymentsEnabled) return errRes(410, 'Le paiement crypto est actuellement désactivé.');
      if (!cfg.nowPaymentsApiKey || !cfg.nowPaymentsIpnSecret) return errRes(503, 'Paiement crypto non configuré sur ce serveur.');
      if (!auth.authenticated || !auth.telegramUserId) return errRes(401, 'Ouvrez Truevalue depuis Telegram et authentifiez votre session avant de souscrire.');
      const requestedPlan = body?.plan;
      const plan = !requestedPlan ? cryptoPlanById(cfg, 'monthly') : cryptoPlanById(cfg, requestedPlan);
      if (!plan) return errRes(400, 'Formule d’abonnement inconnue.');
      let promoRecord = null;
      const promoInput = normalizePromoCode(body?.promoCode);
      if (body?.promoCode && !promoInput) return errRes(400, promoReasonMessage('code_invalide'));
      if (promoInput) {
        const pv = promo.validateForUser(promoInput, auth.telegramUserId);
        if (!pv.ok) return errRes(400, promoReasonMessage(pv.reason));
        if (pv.code.type !== 'percent') return errRes(400, promoReasonMessage('code_non_reduction'));
        promoRecord = pv.code;
      }
      const expectedUsd = promoRecord ? discountedUsd(plan.priceUsd, promoRecord.value) : null;
      try {
        const invoice = await createNowPaymentsInvoice({
          cfg,
          fetchImpl: doFetch,
          plan,
          telegramUserId: auth.telegramUserId,
          nonce: crypto.randomUUID(),
          promoCode: promoRecord?.code || null,
          expectedUsd,
          ipnCallbackUrl: `${cfg.publicBaseUrl}/api/billing/nowpayments-ipn`,
          successUrl: `${cfg.publicBaseUrl}/?paiement=crypto-succes`,
          cancelUrl: `${cfg.publicBaseUrl}/?paiement=crypto-annule`,
        });
        return jsonRes({
          ok: true,
          invoice_url: invoice.invoiceUrl,
          invoice_id: invoice.invoiceId,
          plan: plan.id,
          days: plan.days,
          price_usd: expectedUsd ?? plan.priceUsd,
          price_currency: 'usd',
          sandbox: invoice.sandbox,
          ...(promoRecord ? { promo_code: promoRecord.code, discount_percent: promoRecord.value, full_price_usd: plan.priceUsd } : {}),
        });
      } catch {
        return errRes(502, 'Service de paiement crypto temporairement indisponible.');
      }
    }
    if (method === 'POST' && routePath === '/api/billing/nowpayments-ipn') {
      if (!cfg.nowPaymentsEnabled || !cfg.nowPaymentsIpnSecret) return errRes(503, 'NOWPayments non configuré sur ce serveur.');
      const payload = body || {};
      const signature = request.headers.get('x-nowpayments-sig') || '';
      if (!verifyIpnSignature(payload, signature, cfg.nowPaymentsIpnSecret)) return errRes(401, 'Signature IPN invalide.');
      const parsedOrder = parseOrderId(payload.order_id);
      let promoRecord = null;
      let expectedUsd = null;
      if (parsedOrder?.promoCode) {
        promoRecord = promo.getCode(parsedOrder.promoCode);
        const ipnPlan = cryptoPlanById(cfg, parsedOrder.planId);
        if (promoRecord?.type === 'percent' && ipnPlan) {
          expectedUsd = discountedUsd(ipnPlan.priceUsd, promoRecord.value);
        }
      }
      const decision = evaluateIpnPayload(payload, cfg, expectedUsd);
      if (decision.action !== 'credit') return jsonRes({ ok: true, ignored: true, reason: decision.reason });
      const { telegramUserId, plan, paymentId, chargeId } = decision;
      const existing = settings.getSubscription(telegramUserId);
      // Anti-rejeu par payment_id (parité Express).
      const ledgerKey = `processed_crypto_payments:${telegramUserId}`;
      let processed = [];
      try { processed = JSON.parse(settings.getSetting(ledgerKey) || '[]'); } catch { processed = []; }
      if (!Array.isArray(processed)) processed = [];
      let credited = false;
      if (!processed.includes(paymentId) && existing?.charge_id !== chargeId) {
        settings.upsertSubscription({
          telegramUserId: String(telegramUserId),
          status: 'active',
          plan: plan.id,
          expiresAt: nextExpiryAfterCredit(existing, plan),
          chargeId,
        });
        const seeded = String(existing?.charge_id || '').startsWith('np:') ? existing.charge_id.slice(3) : null;
        settings.setSetting(ledgerKey, JSON.stringify([...processed, ...(seeded && !processed.includes(seeded) ? [seeded] : []), paymentId]));
        recordCreditedPaymentPromo(promo, {
          userId: String(telegramUserId),
          promoCode: promoRecord?.type === 'percent' ? promoRecord.code : null,
          paymentRef: paymentId,
          currency: 'usd',
          amountPaid: Number(payload.price_amount),
        });
        credited = true;
      } else if (existing?.charge_id === chargeId && !processed.includes(paymentId)) {
        settings.setSetting(ledgerKey, JSON.stringify([...processed, paymentId]));
      }
      await flushState(ctx);
      return jsonRes({ ok: true, credited });
    }

    // --- Codes promo & affiliation (parité Express) ---
    if (method === 'POST' && routePath === '/api/billing/promo/validate') {
      if (!auth.authenticated || !auth.telegramUserId) return errRes(401, 'Ouvrez Truevalue depuis Telegram et authentifiez votre session.');
      const pv = promo.validateForUser(body?.code, auth.telegramUserId);
      if (!pv.ok) return errRes(400, promoReasonMessage(pv.reason));
      return jsonRes({
        ok: true, code: pv.code.code, type: pv.code.type,
        ...(pv.code.type === 'percent' ? { percent: pv.code.value } : { days: pv.code.value }),
      });
    }
    if (method === 'POST' && routePath === '/api/billing/promo/redeem') {
      if (!auth.authenticated || !auth.telegramUserId) return errRes(401, 'Ouvrez Truevalue depuis Telegram et authentifiez votre session.');
      const uid = String(auth.telegramUserId);
      const existing = settings.getSubscription(uid);
      const credit = promo.freeDaysCredit({ code: body?.code, userId: uid, subscription: existing });
      if (!credit.ok) return errRes(400, promoReasonMessage(credit.reason));
      settings.upsertSubscription({
        telegramUserId: uid, status: 'active', plan: existing?.plan || 'promo',
        expiresAt: credit.expiresAt, chargeId: `promo:${credit.code.code}`,
      });
      promo.recordRedemption(credit.code.code, uid, { kind: 'free_days', ref: credit.code.code });
      await flushState(ctx);
      return jsonRes({ ok: true, code: credit.code.code, days: credit.days, expires_at: credit.expiresAt });
    }
    if (method === 'POST' && routePath === '/api/billing/affiliate/claim') {
      if (!auth.authenticated || !auth.telegramUserId) return errRes(401, 'Ouvrez Truevalue depuis Telegram et authentifiez votre session.');
      const r = promo.claimAffiliateCode(String(auth.telegramUserId), body?.code);
      if (r.reason === 'auto_parrainage') return errRes(400, 'Vous ne pouvez pas vous parrainer vous-même.');
      if (r.reason === 'code_affilie_invalide') return errRes(400, 'Code affilié invalide.');
      if (r.attributed) await flushState(ctx);
      return jsonRes({ ok: true, attributed: Boolean(r.attributed), affiliate_id: r.affiliateId || null });
    }
    if (method === 'GET' && routePath === '/api/billing/affiliate/me') {
      if (!auth.authenticated || !auth.telegramUserId) return errRes(401, 'Ouvrez Truevalue depuis Telegram et authentifiez votre session.');
      const me = promo.myAffiliate(String(auth.telegramUserId));
      const username = String(cfg.telegramBotUsername || '').replace(/^@/, '').trim();
      return jsonRes({
        ok: true,
        affiliate_code: me.code,
        affiliate_link: username && me.startParam ? `https://t.me/${username}?start=${me.startParam}` : null,
        attributed_to: me.attributedTo,
        filleuls: me.filleuls,
        pending_stars: me.pendingStars,
        pending_usd: me.pendingUsd,
        paid_stars: me.paidStars,
        paid_usd: me.paidUsd,
        entries_count: me.entries.length,
      });
    }
    if (method === 'GET' && routePath === '/api/auth/admin/promo-codes') {
      const denied = requireAdmin(auth);
      if (denied) return denied;
      return jsonRes({ ok: true, codes: promo.listCodes() });
    }
    if (method === 'POST' && routePath === '/api/auth/admin/promo-codes') {
      const denied = requireAdmin(auth);
      if (denied) return denied;
      const r = promo.createCode(body || {});
      if (!r.ok) return errRes(r.reason === 'code_existant' ? 409 : 400, promoReasonMessage(r.reason));
      await flushState(ctx);
      return jsonRes({ ok: true, code: r.code }, 201);
    }
    if (method === 'POST' && routePath === '/api/auth/admin/promo-codes/disable') {
      const denied = requireAdmin(auth);
      if (denied) return denied;
      const r = promo.disableCode(body?.code);
      if (!r.ok) return errRes(r.reason === 'code_inconnu' ? 404 : 400, promoReasonMessage(r.reason));
      await flushState(ctx);
      return jsonRes({ ok: true, code: r.code });
    }
    if (method === 'GET' && routePath === '/api/auth/admin/affiliates') {
      const denied = requireAdmin(auth);
      if (denied) return denied;
      return jsonRes({ ok: true, affiliates: promo.summaries() });
    }
    if (method === 'POST' && routePath === '/api/auth/admin/affiliates/settle') {
      const denied = requireAdmin(auth);
      if (denied) return denied;
      const r = promo.settleAffiliate(body?.affiliateId);
      await flushState(ctx);
      return jsonRes({ ok: true, settled: r });
    }

    // --- Alertes ---
    if (method === 'GET' && routePath === '/api/v2/alertes') {
      const userId = auth.telegramUserId;
      if (!userId) return errRes(401, 'Authentification Telegram requise.');
      if (delayed) return errRes(403, PRO_ALERTS_MESSAGE);
      const sub = alerts.getSubscription(userId);
      return jsonRes({
        ok: true,
        bot_url: alerts._botLink ? alerts._botLink() : null,
        actif: Boolean(sub?.actif),
        chat_id_connu: Boolean(sub?.chat_id),
        regles: alerts.rulesFor(sub),
        dernier_envoi: alerts.lastSentFor ? alerts.lastSentFor(userId) : null,
        abonnement_souscrit: Boolean(settings.getSubscription?.(userId)?.active),
      });
    }
    if (method === 'POST' && routePath === '/api/v2/alertes') {
      const userId = auth.telegramUserId;
      if (!userId) return errRes(401, 'Authentification Telegram requise.');
      if (delayed) return errRes(403, PRO_ALERTS_MESSAGE);
      if (body?.test === true) {
        const sent = await alerts.sendTestMessage(userId);
        if (!sent.ok) return errRes(502, 'Message test non délivré. Vérifiez que le bot peut écrire dans votre chat.');
        return jsonRes({ ok: true, envoye: true });
      }
      if (body?.actif === undefined && body?.regles && typeof body.regles === 'object') {
        const sub = alerts.updateRules(userId, body.regles, auth.lang);
        bumpUsageSetting(settings, 'follows_sync');
        await flushState(ctx);
        return jsonRes({
          ok: true,
          actif: Boolean(sub?.actif),
          chat_id_connu: Boolean(sub?.chat_id),
          regles: alerts.rulesFor(sub),
        });
      }
      const actif = body?.actif === true || body?.actif === '1';
      if (actif) {
        const existing = alerts.getSubscription(userId);
        if (!existing?.chat_id) return errRes(409, 'Ouvrez le bot Telegram et envoyez /alertes pour activer vos alertes.');
        const sub = alerts.subscribe(userId, null, body?.regles || {}, auth.lang);
        bumpUsageSetting(settings, 'alert_activated');
        await flushState(ctx);
        return jsonRes({
          ok: true, actif: true,
          chat_id_connu: Boolean(sub?.chat_id),
          regles: alerts.rulesFor(sub),
        });
      }
      const sub = alerts.deactivate(userId);
      await flushState(ctx);
      return jsonRes({ ok: true, actif: false, desabonne: Boolean(sub), chat_id_connu: Boolean(sub?.chat_id) });
    }

    return errRes(404, 'Route inconnue.');
  }

  async function scheduledHandler(event, ctx) {
    try {
      await ensureLoaded();
    } catch (err) {
      console.error('[worker] hydratation cron impossible:', err?.message || err);
      return { error: err?.message || String(err) };
    }
    // Même relecture avant le tick : une copie mémoire périmée ne doit
    // ni piloter la collecte ni être réécrite au flush de fin de tick.
    await refreshCoreIfStale();
    try {
      const result = await handleCollectTickInternal(ctx);
      console.log('[worker] tick terminé:', JSON.stringify({
        kind: result.tick?.kind,
        date: result.tick?.date,
        alertes: result.alertes?.envoyees,
        stockage: result.stockage?.saved,
        ...(result.stockage?.errors?.length ? { stockageErreurs: result.stockage.errors.slice(0, 5) } : {}),
      }));
      return result;
    } catch (err) {
      console.error('[worker] tick cron impossible:', err?.message || err);
      return { error: err?.message || String(err) };
    }
  }

  // Filet global : toute exception non geree devient un JSON propre
  // (l'UI peut l'afficher/reessayer) plutot qu'une page d'erreur edge.
  const safeFetch = (request, ctx) => fetchHandler(request, ctx).catch((err) => {
    console.error('[worker] erreur non geree:', err?.message || err, err?.stack || '');
    return errRes(500, 'Erreur interne du serveur.');
  });
  return { fetch: safeFetch, scheduled: scheduledHandler, _internals: { labStore, store: blobStore, settings, alerts, cfg, mergeAlertStates } };
}

let defaultApp = null;
function getDefaultApp(env) {
  if (!defaultApp) defaultApp = createWorkerApp({ env });
  return defaultApp;
}

export default {
  fetch(request, env, ctx) {
    return getDefaultApp(env).fetch(request, ctx);
  },
  scheduled(event, env, ctx) {
    return getDefaultApp(env).scheduled(event, ctx);
  },
};
