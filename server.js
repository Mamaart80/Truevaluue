// Serveur HTTP Express : API JSON, authentification Telegram/Admin, facturation Stars,
// calibration SQLite et interface WebApp (/site).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import express from 'express';

import { mapWithConcurrency } from './src/async.js';
import { createFlashscoreClient } from './src/flashscore.js';
import {
  balancedFlag,
  catalogue72,
  classifyConfiguration,
  configurationVersion,
  favoriteOf,
  fdrAdjust,
  goalsProfile,
  marketMetrics,
  normalizeOdds,
  optionsWith,
  performanceByMarketAndLeague,
  rankSides,
  simulatedRoi,
  twoProportionPValue,
  variationFromSnapshots,
  wilsonInterval,
} from './src/observatoire.js';
import {
  extractBearerToken,
  hashPasscode,
  redactComparePayload,
  redactConfigurationsPayload,
  redactSignalsPayload,
  signSessionToken,
  verifyEnvPasscode,
  verifyPasscodeHash,
  verifySessionToken,
  verifyTelegramInitData,
} from './src/auth.js';
import { CalibrationStore } from './src/calibration.js';
import { createSupabaseStorage } from './src/supabaseStorage.js';
import { createHistorique } from './historique/index.mjs';
import { buildComparison } from './src/compare.js';
import {
  buildConfigurations,
  buildConfigurationsFromData,
  buildSignals,
  buildSignalsFromData,
  SIGNAL_PRESETS,
} from './src/configurations.js';
import { loadConfig } from './src/config.js';
import { createLiveData } from './src/liveData.js';
import { enrich, fixtureKey, normalizeTeam, parseKickoff, round2 } from './src/enrich.js';
import {
  DEFAULT_LEAGUES,
  EspnResultsClient,
  LEAGUES,
  VALID_LEAGUE_SLUGS,
} from './src/espn.js';
import { ALL_MARKETS, marketDef, parseMarketKey } from './src/market.js';
import { MatchState } from './src/model.js';
import { PolymarketBook } from './src/polymarket.js';
import { createRateLimiter } from './src/rateLimit.js';
import { LEGAL_PAGES, renderLegalPage } from './site/legal.js';
import { DEFAULT_PROPOSAL_PRESET } from './src/recommend.js';
import { buildUserAgent, Scraper } from './src/scrape.js';
import { competitionSlugs, SportScoreClient } from './src/sportscore.js';
import * as th from './src/thresholds.js';

import {
  buildBilan,
  buildEcarts,
  buildEcartDetail,
  buildMatchs,
  buildSourcesStatus,
  recordGapSnapshots,
} from './src/apiV2.js';
import { GapSnapshotsStore } from './src/gapSnapshots.js';
import { TelegramAlerts } from './src/telegramAlerts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_DIR = path.join(__dirname, 'site');
const MODULES_DIR = path.join(SITE_DIR, 'modules');
const LEGACY_DIR = path.join(__dirname, 'site-legacy');
const GZIP_JSON_MIN_BYTES = 1024;
const DEFAULT_SPORTSCORE_SLUGS = ['italian-serie-c', 'greek-super-league-2'];
const IS_PROD = process.env.NODE_ENV === 'production';
// Mini App Telegram : pas d'indexation, et URL publique stable pour les
// balises canoniques/OG et les fichiers de découverte. Surchargeable via
// PUBLIC_BASE_URL (dashboard Render) si le domaine change.
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || 'https://truevalue-zsw1.onrender.com').replace(/\/+$/, '');

function readJsonFile(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
  try {
    return JSON.parse(raw);
  } catch {
    // Un fichier tronqué par un arrêt brutal ne doit pas être confondu avec
    // un fichier absent : on le signale au lieu de perdre silencieusement l'état.
    console.warn(`JSON illisible, utilisation de la valeur par défaut: ${file}`);
    return fallback;
  }
}

function writeJsonFile(file, value, { compact = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = compact ? JSON.stringify(value) : JSON.stringify(value, null, 2);
  // Écriture atomique : un crash pendant l'écriture ne laisse pas un JSON
  // tronqué qui serait remplacé par un tableau vide au prochain démarrage.
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${body}\n`, 'utf8');
  fs.renameSync(temp, file);
}

function validIsoDate(value) {
  const s = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function loadStaticAsset(filePath) {
  const raw = fs.readFileSync(filePath);
  const gzip = zlib.gzipSync(raw, { level: 6 });
  const etag = `"${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24)}"`;
  return { raw, gzip, etag };
}

const staticAssetCache = new Map();

function getStaticAsset(filePath) {
  if (IS_PROD && staticAssetCache.has(filePath)) {
    return staticAssetCache.get(filePath);
  }
  const asset = loadStaticAsset(filePath);
  if (IS_PROD) {
    staticAssetCache.set(filePath, asset);
  }
  return asset;
}

function acceptsGzip(req) {
  const header = req.headers?.['accept-encoding'];
  return typeof header === 'string' && /\bgzip\b/i.test(header);
}

function todayIsoUtc() {
  return new Date().toISOString().slice(0, 10);
}

function normalizeIsoDate(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{8}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  return null;
}

function toEspnDateParam(raw) {
  const iso = normalizeIsoDate(raw);
  return iso ? iso.replace(/-/g, '') : null;
}

function parsePaginationQuery(query) {
  const rawLimit = Number.parseInt(String(query?.limit || '200'), 10);
  const rawOffset = Number.parseInt(String(query?.offset || '0'), 10);
  return {
    limit: Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, rawLimit)) : 200,
    offset: Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0,
  };
}

function sendJson(req, res, status, payload) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Vary', 'Accept-Encoding');

  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  if (body.length >= GZIP_JSON_MIN_BYTES && acceptsGzip(req)) {
    // Niveau 1 : compression quasi identique, beaucoup moins de CPU par requête.
    const zipped = zlib.gzipSync(body, { level: 1 });
    res.setHeader('Content-Encoding', 'gzip');
    res.status(status).send(zipped);
    return;
  }
  res.status(status).send(body);
}

function sendError(req, res, status, message) {
  sendJson(req, res, status, { ok: false, error: message });
}

function sendAsset(req, res, contentType, asset) {
  res.setHeader('Cache-Control', IS_PROD ? 'public, max-age=300' : 'no-cache');
  res.setHeader('ETag', asset.etag);
  res.setHeader('Vary', 'Accept-Encoding');

  const ifNoneMatch = req.headers?.['if-none-match'];
  if (
    typeof ifNoneMatch === 'string' &&
    ifNoneMatch.split(',').some((tag) => tag.trim() === asset.etag)
  ) {
    res.status(304).end();
    return;
  }

  res.setHeader('Content-Type', contentType);
  if (acceptsGzip(req)) {
    res.setHeader('Content-Encoding', 'gzip');
    res.status(200).send(asset.gzip);
    return;
  }
  res.status(200).send(asset.raw);
}

function constantTimeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createSources(cfg = loadConfig()) {
  const dataDir = path.resolve(process.cwd(), cfg.dataDir || 'data');
  return {
    cfg,
    scraper: new Scraper(cfg.arbworldBase, {
      ttlSecs: cfg.cacheTtlSecs,
      staleTtlSecs: cfg.staleTtlSecs,
      userAgent: buildUserAgent(cfg.scraperContact),
    }),
    polymarket: new PolymarketBook(
      th.EXCHANGE_CACHE_TTL_SECS * 1000,
      cfg.polymarketUrl,
      th.EXCHANGE_MISS_CACHE_TTL_SECS * 1000
    ),
    espn: new EspnResultsClient(60_000),
    sportscore: new SportScoreClient(
      th.SPORTSCORE_CACHE_TTL_SECS * 1000,
      cfg.sportscoreUrl,
      {
        apiKey: cfg.sportscoreApiKey,
        host: cfg.sportscoreHost,
      }
    ),
    calibration: new CalibrationStore(path.join(dataDir, 'observations.json'), {
      forceJson: cfg.storageBackend === 'supabase',
    }),
  };
}

export function createApp(sourcesOrCfg = null) {
  const sources =
    sourcesOrCfg && sourcesOrCfg.scraper && sourcesOrCfg.polymarket
      ? sourcesOrCfg
      : createSources(sourcesOrCfg || loadConfig());

  const { cfg, scraper, polymarket, espn, sportscore } = sources;
  const calibration =
    sources.calibration ||
    new CalibrationStore(
      path.resolve(process.cwd(), cfg.dataDir || 'data', 'observations.json')
    );
  // Historique réel de l'écart (Phase 3.1) : partagé avec la sync de fond via `sources`.
  const gapStore =
    sources.gapStore ||
    new GapSnapshotsStore({
      db: calibration.db || null,
      filePath: path.join(path.dirname(calibration.filePath), 'gap_snapshots.json'),
      reportError: (ok, operation, err) => calibration._recordPersistence?.(ok, operation, err),
    });
  sources.gapStore = gapStore;

  // Laboratoire v2 : moteurs purs + Data Hub Flashscore (source unique).
  const labOptions = optionsWith({
    marginMethod: cfg.labMarginMethod,
    balancedThresholdPp: cfg.labBalancedThresholdPp,
    minSignatureN: cfg.labMinSignatureN,
    minLeagueN: cfg.labMinLeagueN,
  });
  const labDir = path.dirname(calibration.filePath);
  const labStore = sources.labStore || {
    observationsPath: path.join(labDir, 'lab-observations.json'),
    metaPath: path.join(labDir, 'lab-meta.json'),
    observations: readJsonFile(path.join(labDir, 'lab-observations.json'), []),
    meta: readJsonFile(path.join(labDir, 'lab-meta.json'), { version: configurationVersion(labOptions) }),
  };
  sources.labStore = labStore;
  // Version des données Lab, incrémentée à chaque persistance : sert de
  // partie de l'empreinte du cache de dérivation (voir labFingerprint).
  let labDataVersion = 0;
  // Empêche deux collectes simultanées (cron + route admin) : le débit est
  // volontairement faible pour ne pas faire bannir l'IP par Flashscore.
  let labRunInProgress = false;
  // Nombre maximal de snapshots conservés par côté et par match (voir collectLabDate).
  const MAX_SNAPSHOTS_PER_SIDE = 50;
  sources.lab = sources.lab || {
    flashscore: createFlashscoreClient({ cfg }),
    options: labOptions,
    version: configurationVersion(labOptions),
  };

  // Application Express : créée AVANT tout montage de routeur (historique
  // ci-dessous). La déclarer plus bas provoquait une ReferenceError TDZ
  // avalée par le catch, et le routeur historique n'était jamais monté.
  const app = express();
  // Un seul saut de proxy de confiance (bord Render) : req.ip suit alors la
  // dernière entrée de X-Forwarded-For, ajoutée par Render, et non la
  // première, entièrement forgeable par le client (voir src/rateLimit.js).
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';"
    );
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (req.method === 'OPTIONS') {
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      return res.status(204).end();
    }
    return next();
  });

  const publicBaseUrl = cfg.publicBaseUrl || PUBLIC_BASE_URL;
  const appStartedAt = Date.now();

  // Stockage distant (Render n'a pas de disque persistant en plan gratuit).
  const remoteStorage = sources.remoteStorage || createSupabaseStorage({ cfg });
  sources.remoteStorage = remoteStorage;
  // Observatoire historique : module autonome, préfixe et clés Supabase dédiés.
  // Montage synchrone (avant le gestionnaire 404) ; l'hydratation continue en fond.
  // La config Supabase vient de cfg (jamais de process.env brut) : en 'local',
  // l'historique reste sur les fichiers locaux et ne touche pas la base prod.
  let historique = null;
  if (cfg.historiqueEnabled !== false) {
    try {
      historique = createHistorique({
        dataDir: path.dirname(calibration.filePath),
        cronSecret: cfg.cronSecret,
        config:
          cfg.storageBackend === 'supabase'
            ? {
                SUPABASE_URL: cfg.supabaseUrl || '',
                SUPABASE_SECRET_KEY: cfg.supabaseServiceKey || '',
              }
            : {},
      });
      app.use('/observatoire-historique', historique.router);
    } catch (error) {
      console.error('[historique] initialisation impossible:', error?.message || error);
      historique = null;
    }
  }
  // Alertes Telegram : mêmes réglages et abonnements que le reste de l'application.
  const alerts = sources.alerts || new TelegramAlerts({ cfg, calibration });
  sources.alerts = alerts;

  // Collecte live partagée : une seule acquisition par fenêtre pour toutes les
  // routes v2, avec reprise immédiate sur instantané disque au démarrage.
  const liveData =
    sources.liveData ||
    createLiveData({
      scraper,
      polymarket,
      maxPmLookup: 28,
      ttlMs: Number(cfg.apiCacheTtlSecs) > 0 ? Number(cfg.apiCacheTtlSecs) * 1000 : 30_000,
      staleMaxMs: Number(cfg.apiCacheStaleMaxSecs) > 0 ? Number(cfg.apiCacheStaleMaxSecs) * 1000 : 30 * 60_000,
      snapshotPath: path.join(path.dirname(calibration.filePath), 'api-snapshot.json'),
    });
  sources.liveData = liveData;

  // Signaux et configurations sont deux vues du même jeu de données : on ne
  // le collecte qu'une fois, puis on dérive les deux moteurs (routes v2 + alertes).
  async function derivedV2Data() {
    const { fixtures, quotesByKey, warnings } = await liveData.getDataset();
    return {
      signals: buildSignalsFromData(fixtures, quotesByKey, { warnings }),
      configurations: buildConfigurationsFromData(fixtures, quotesByKey, { warnings }),
    };
  }

  // Cache de réponses propre à cette instance : plusieurs onglets/clients
  // partagent le même travail sans contaminer une autre application de test.
  const v2ResponseCache = new Map();
  const v2ResponseInflight = new Map();
  async function cachedV2(key, ttlMs, build) {
    const hit = v2ResponseCache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    if (v2ResponseInflight.has(key)) return v2ResponseInflight.get(key);
    const task = (async () => {
      const value = await build();
      if (v2ResponseCache.size >= 200) {
        const oldest = v2ResponseCache.keys().next().value;
        if (oldest !== undefined) v2ResponseCache.delete(oldest);
      }
      v2ResponseCache.set(key, { at: Date.now(), value });
      return value;
    })();
    v2ResponseInflight.set(key, task);
    try {
      return await task;
    } finally {
      v2ResponseInflight.delete(key);
    }
  }

  // Déclenchement des alertes après chaque synchronisation (5.1), sans jamais
  // exposer de promesse de gain. Sans bot token ou sans abonné, aucun appel réseau.
  const runAlertTick = async () => {
    try {
      const { signals, configurations } = await derivedV2Data();
      const ecarts = buildEcarts({
        signals,
        configurations,
        showPmLinks: cfg.showPmLinks !== false,
        heartbeats: calibration.getSourceHeartbeats?.(),
      }).ecarts;
      const sourcesStatus = buildSourcesStatus({ cfg, scraper, polymarket, espn, sportscore, calibration, gapStore });
      const ecartResult = await alerts.evaluateAndSend({ ecarts, sourcesStatus });
      // Alertes Observatoire : nouveautés Flashscore (signatures complètes
      // fortes du jour) déjà collectées par le cron — même anti-spam/plafond.
      let labResult = { envoyees: 0 };
      try {
        labResult = await alerts.evaluateLabAndSend({ observations: labStore.observations });
      } catch (err) {
        console.error('Tick alertes Observatoire impossible:', err?.message || err);
      }
      return {
        ...ecartResult,
        envoyees: (ecartResult.envoyees || 0) + (labResult.envoyees || 0),
        observatoire: labResult,
      };
    } catch (err) {
      console.error('Tick alertes Telegram impossible:', err?.message || err);
      return { envoyees: 0, erreur: err?.message || String(err) };
    }
  };
  sources.runAlertTick = runAlertTick;

  // Synchronisation complète + sauvegarde Cloudflare, utilisée par le cron externe.
  const runSyncAndFlushInternal = async () => {
    // Le Lab passe en premier : la collecte Flashscore est la partie lente et
    // elle doit être persistée même si la synchronisation générale dépasse le
    // délai de la requête Render.
    let lab = null;
    try {
      lab = (await sources.runLabCollection?.()) || null;
    } catch (err) {
      lab = { error: err?.message || String(err) };
    }
    // Lot court de l'Observatoire historique : même cron, stockage séparé.
    let historiqueBatch = null;
    try {
      historiqueBatch = (await historique?.runBatch({ limit: 8 })) || null;
    } catch (err) {
      historiqueBatch = { error: err?.message || String(err) };
    }
    const [cmpResult, sigResult] = await Promise.all([
      buildComparison({ scraper, polymarket, force: false, maxFixtures: 28 }),
      buildSignals({ scraper, polymarket, force: false, maxPmLookup: 28 }),
    ]);
    const snapshots = recordGapSnapshots(sources, cmpResult.rows);
    const recorded = calibration.recordFromComparison(cmpResult.rows);
    const recordedSignals = calibration.recordFromSignals(sigResult);
    const settlement = await calibration.settle({ espn, sportscore, cfg });
    // Mémorise la fraîcheur réelle de chaque source avant le tick d'alertes :
    // les caches HTTP sont perdus à chaque redémarrage Render.
    const sourceStatus = buildSourcesStatus({ cfg, scraper, polymarket, espn, sportscore, calibration, gapStore });
    const heartbeats = {};
    for (const source of sourceStatus.sources) {
      if (Number.isFinite(source.age_s)) {
        heartbeats[source.nom] = Date.now() - source.age_s * 1000;
      }
    }
    if (Object.keys(heartbeats).length) calibration.recordSourceHeartbeats(heartbeats);
    const alertes = await runAlertTick();
    // Le cron alimente aussi le cache des routes v2 : la prochaine requête
    // utilisateur est servie depuis ce jeu de données sans attendre le réseau.
    try {
      await sources.liveData?.refresh();
    } catch (err) {
      console.warn('Rafraîchissement cache API impossible :', err?.message || err);
    }
    const stockage = await remoteStorage.flush(path.dirname(calibration.filePath), { continueOnError: true });
    return {
      recorded,
      recorded_signals: recordedSignals,
      settlement,
      gap_snapshots: snapshots,
      alertes,
      lab,
      historique: historiqueBatch,
      stockage,
    };
  };
  // Garde anti-concurrence : deux passages de cron (ou un cron + un appel
  // manuel) ne doivent jamais écrire les mêmes fichiers en parallèle.
  let syncInProgress = false;
  const runSyncAndFlush = async () => {
    if (syncInProgress) return { skipped: 'sync déjà en cours' };
    syncInProgress = true;
    try {
      return await runSyncAndFlushInternal();
    } finally {
      syncInProgress = false;
    }
  };
  sources.runSyncAndFlush = runSyncAndFlush;

  const apiLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120 });
  const sensitiveLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 20 });

  app.use('/api', apiLimiter);
  // Le webhook Telegram est exclu : ce sont des updates poussés par Telegram,
  // pas des appels clients, et un 429 provoquerait des réessais inutiles.
  app.use(
    ['/api/auth', '/api/billing/checkout', '/api/v2', '/api/observatoire', '/api/calibration/sync', '/api/cron/sync'],
    sensitiveLimiter
  );

  // Les routes /api/* historiques restent intactes mais sont marquées dépréciées (§2.7).
  app.use('/api', (req, res, next) => {
    const sub = req.path || '';
    if (
      !sub.startsWith('/v2/') &&
      !sub.startsWith('/observatoire/') &&
      !sub.startsWith('/auth/') &&
      !sub.startsWith('/billing/') &&
      !sub.startsWith('/ready') &&
      !sub.startsWith('/health')
    ) {
      res.setHeader('Deprecation', 'true');
      res.setHeader('Sunset', 'Wed, 31 Dec 2027 23:59:59 GMT');
      res.setHeader('Link', '</api/v2/ecarts>; rel="successor-version"');
    }
    return next();
  });

  // « Observatoire » est le nouveau nom de l'ancien Lab v2. Les routes
  // historiques /api/lab/v2/* restent servies telles quelles ; on réécrit
  // seulement les nouvelles vers le même gestionnaire, sans dupliquer de code.
  app.use((req, _res, next) => {
    if (req.url?.startsWith('/api/observatoire/')) {
      req.url = req.url.replace('/api/observatoire/', '/api/lab/v2/');
    }
    return next();
  });

  // Auth middleware: vérifie le jeton Bearer uniquement en mémoire côté serveur
  app.use((req, _res, next) => {
    const token = extractBearerToken(req);
    const claims = token ? verifySessionToken(token) : null;
    if (!claims) {
      req.auth = {
        authenticated: false,
        role: 'guest',
        isAdmin: false,
        isPro: false,
        telegramUserId: null,
        username: null,
        firstName: null,
      };
      return next();
    }

    const isAdmin = claims.role === 'admin';
    const liveSub = claims.telegramUserId
      ? calibration.getSubscription(claims.telegramUserId)
      : null;
    // Quand les paiements sont actifs, le statut Pro se recalcule depuis
    // l'abonnement en base à chaque requête : un jeton émis pendant une
    // période Pro ne survit pas 7 jours à l'expiration de l'abonnement.
    const isPro =
      claims.proPreviewOff === true
        ? false
        : isAdmin ||
          (cfg.paymentsEnabled ? Boolean(liveSub?.active) : Boolean(claims.isPro));

    req.auth = {
      authenticated: true,
      role: claims.role || 'user',
      isAdmin,
      isPro,
      proPreviewOff: claims.proPreviewOff === true,
      telegramUserId: claims.telegramUserId || null,
      username: claims.username || null,
      firstName: claims.firstName || null,
      lang: claims.lang || null,
    };
    return next();
  });

  function isAdminConfigured() {
    return Boolean(cfg.adminPasscode) || Boolean(calibration.getSetting('admin_passcode_hash'));
  }

  function isAdminClaimed() {
    return Boolean(calibration.getSetting('admin_passcode_hash'));
  }

  function effectiveReadAuth(req) {
    if (!cfg.paymentsEnabled) {
      return { ...req.auth, isPro: true, proPreviewOff: false };
    }
    return req.auth;
  }

  function requireAdmin(req, res, next) {
    if (!req.auth?.authenticated) {
      return sendError(req, res, 401, 'Authentification administrateur requise.');
    }
    if (!req.auth.isAdmin) {
      return sendError(req, res, 403, 'Accès réservé à l’administrateur.');
    }
    return next();
  }

  function parseProposalQuery(query) {
    const rawPreset =
      typeof query?.preset === 'string' ? query.preset.trim() : DEFAULT_PROPOSAL_PRESET;
    const preset = SIGNAL_PRESETS[rawPreset] ? rawPreset : DEFAULT_PROPOSAL_PRESET;
    const overrides = {};
    for (const key of [
      'minNetEdgePp',
      'minBfVolume',
      'minPmLiquidity',
      'maxSpreadPts',
      'maxAdverseDropPct',
    ]) {
      const raw = query?.[key];
      if (raw === undefined || raw === null || raw === '') continue;
      const v = Number(raw);
      if (Number.isFinite(v) && v >= 0) overrides[key] = v;
    }
    return {
      preset,
      thresholdOverrides: Object.keys(overrides).length > 0 ? overrides : null,
    };
  }

  /* ---- AUTH & MONÉTISATION ---- */
  app.get('/api/auth/status', (req, res) => {
    const paymentsEnabled = Boolean(cfg.paymentsEnabled);
    const sub =
      paymentsEnabled && req.auth.telegramUserId
        ? calibration.getSubscription(req.auth.telegramUserId)
        : null;
    return sendJson(req, res, 200, {
      ok: true,
      authenticated: req.auth.authenticated,
      role: req.auth.role,
      is_admin: req.auth.isAdmin,
      is_pro: paymentsEnabled ? req.auth.isPro : true,
      payments_enabled: paymentsEnabled,
      telegram_user_id: req.auth.telegramUserId,
      username: req.auth.username,
      first_name: req.auth.firstName,
      subscription_expires_at: sub?.expires_at || null,
      admin_configured: isAdminConfigured(),
      admin_claimed: isAdminClaimed(),
      billing_configured: paymentsEnabled ? Boolean(cfg.telegramBotToken) : false,
      pro_price_stars: cfg.telegramProStarsPrice ?? 1500,
    });
  });

  app.post('/api/auth/telegram', (req, res) => {
    const initData = req.body?.initData;
    const verified = verifyTelegramInitData(initData, cfg.telegramBotToken);
    if (!verified.ok) {
      return sendError(req, res, 401, verified.error);
    }

    const paymentsEnabled = Boolean(cfg.paymentsEnabled);
    const sub = paymentsEnabled ? calibration.getSubscription(verified.user.id) : null;
    const isPro = paymentsEnabled ? Boolean(sub?.active) : true;
    const token = signSessionToken({
      role: 'user',
      isPro,
      telegramUserId: verified.user.id,
      username: verified.user.username,
      firstName: verified.user.first_name,
      lang: verified.user.language_code || null,
    });

    return sendJson(req, res, 200, {
      ok: true,
      token,
      auth: {
        authenticated: true,
        role: 'user',
        is_admin: false,
        is_pro: isPro,
        payments_enabled: paymentsEnabled,
        telegram_user_id: verified.user.id,
        username: verified.user.username,
        first_name: verified.user.first_name,
        subscription_expires_at: sub?.expires_at || null,
      },
    });
  });

  app.post('/api/auth/admin/claim', (req, res) => {
    if (isAdminConfigured()) {
      return sendError(
        req,
        res,
        409,
        'Un accès administrateur est déjà configuré. Utilisez la connexion admin.'
      );
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (passcode.length < 8) {
      return sendError(
        req,
        res,
        400,
        'Le code administrateur doit contenir au moins 8 caractères.'
      );
    }

    const hash = hashPasscode(passcode);
    const claimed = calibration.claimSettingOnce('admin_passcode_hash', hash);
    if (!claimed) {
      return sendError(req, res, 409, 'L’accès administrateur vient déjà d’être initialisé.');
    }

    const token = signSessionToken({ role: 'admin', isPro: true });
    return sendJson(req, res, 201, {
      ok: true,
      token,
      auth: {
        authenticated: true,
        role: 'admin',
        is_admin: true,
        is_pro: true,
        admin_configured: true,
        admin_claimed: true,
      },
    });
  });

  app.post('/api/auth/admin/login', (req, res) => {
    if (!isAdminConfigured()) {
      return sendError(
        req,
        res,
        403,
        'Aucun accès administrateur configuré. Initialisez-le d’abord.'
      );
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (!passcode) {
      return sendError(req, res, 400, 'Code administrateur requis.');
    }

    const envValid = cfg.adminPasscode ? verifyEnvPasscode(passcode, cfg.adminPasscode) : false;
    const storedHash = calibration.getSetting('admin_passcode_hash');
    const hashValid = storedHash ? verifyPasscodeHash(passcode, storedHash) : false;

    if (!envValid && !hashValid) {
      return sendError(req, res, 401, 'Code administrateur invalide.');
    }

    const token = signSessionToken({ role: 'admin', isPro: true });
    return sendJson(req, res, 200, {
      ok: true,
      token,
      auth: {
        authenticated: true,
        role: 'admin',
        is_admin: true,
        is_pro: true,
        admin_configured: true,
        admin_claimed: isAdminClaimed(),
      },
    });
  });

  app.post('/api/auth/admin/pro-preview', requireAdmin, (req, res) => {
    if (!cfg.paymentsEnabled) {
      return sendError(req, res, 410, 'Le paiement est actuellement désactivé.');
    }
    const enabled = req.body?.enabled !== false;
    const token = signSessionToken({
      role: 'admin',
      isPro: enabled,
      proPreviewOff: !enabled,
    });
    return sendJson(req, res, 200, {
      ok: true,
      token,
      is_pro: enabled,
      is_admin: true,
    });
  });

  app.post('/api/billing/checkout', async (req, res) => {
    if (!cfg.paymentsEnabled) {
      return sendError(req, res, 410, 'Le paiement est actuellement désactivé.');
    }
    if (!cfg.telegramBotToken) {
      return sendError(
        req,
        res,
        503,
        'Paiement Telegram Stars non configuré sur ce serveur (TELEGRAM_BOT_TOKEN requis).'
      );
    }
    if (!req.auth?.authenticated || !req.auth.telegramUserId) {
      return sendError(
        req,
        res,
        401,
        'Ouvrez Truevalue depuis Telegram et authentifiez votre session avant de souscrire.'
      );
    }

    const amountStars = Math.max(1, Number(cfg.telegramProStarsPrice || 1500));
    const invoicePayload = JSON.stringify({
      telegramUserId: req.auth.telegramUserId,
      plan: 'pro_monthly',
      nonce: crypto.randomUUID(),
    });

    try {
      const tgResp = await fetch(
        `https://api.telegram.org/bot${cfg.telegramBotToken}/createInvoiceLink`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Truevalue Pro · 30 jours',
            description:
              'Accès complet aux signaux BF×PM, seuils ajustables et 72 signatures sans limite.',
            payload: invoicePayload,
            currency: 'XTR',
            prices: [{ label: 'Abonnement Truevalue Pro (30 jours)', amount: amountStars }],
          }),
          signal: AbortSignal.timeout(8_000),
        }
      );
      const body = await tgResp.json().catch(() => null);
      if (!tgResp.ok || !body?.ok || !body?.result) {
        console.error('Erreur createInvoiceLink Telegram:', body);
        return sendError(req, res, 502, 'Impossible de générer la facture Telegram Stars.');
      }
      return sendJson(req, res, 200, {
        ok: true,
        invoice_url: body.result,
        currency: 'XTR',
        amount_stars: amountStars,
      });
    } catch (err) {
      console.error('Erreur billing checkout:', err);
      return sendError(req, res, 502, 'Service de paiement Telegram temporairement indisponible.');
    }
  });

  app.post('/api/billing/telegram-webhook', async (req, res) => {
    if (!cfg.telegramWebhookSecret) {
      return sendError(req, res, 503, 'Webhook Telegram non configuré sur ce serveur.');
    }
    const headerSecret = req.headers?.['x-telegram-bot-api-secret-token'];
    if (
      typeof headerSecret !== 'string' ||
      !constantTimeStringEqual(headerSecret, cfg.telegramWebhookSecret)
    ) {
      return sendError(req, res, 401, 'Signature webhook invalide.');
    }
    const update = req.body || {};
    // Le stockage Render n'a pas de disque persistant : toute mutation d'état
    // (abonnement aux alertes, paiement) doit être poussée dans Supabase immédiatement.
    const flushState = async () => {
      if (!remoteStorage.enabled) return;
      try {
        await remoteStorage.flush(path.dirname(calibration.filePath), { continueOnError: true });
      } catch (err) {
        console.error('Flush Supabase après webhook impossible:', err?.message || err);
      }
    };
    // Les commandes /start, /alertes et /stop fonctionnent même si les paiements sont
    // désactivés (PAYMENTS_ENABLED=0 par défaut).
    const command = await alerts.handleUpdate(update);
    if (command.handled) {
      await flushState();
      return sendJson(req, res, 200, { ok: true, command: command.command || null, error: command.error || null });
    }
    if (!cfg.paymentsEnabled) {
      // Telegram attend un 200 pour tout update, même ignoré, sinon il réessaie.
      return sendJson(req, res, 200, { ok: true, ignored: true, reason: 'paiements désactivés' });
    }

    if (update.pre_checkout_query && cfg.telegramBotToken) {
      try {
        await fetch(`https://api.telegram.org/bot${cfg.telegramBotToken}/answerPreCheckoutQuery`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pre_checkout_query_id: update.pre_checkout_query.id,
            ok: true,
          }),
          signal: AbortSignal.timeout(5_000),
        });
      } catch (err) {
        console.error('Erreur answerPreCheckoutQuery:', err);
      }
    }

    const sp = update.message?.successful_payment;
    if (sp) {
      let parsedPayload = {};
      try {
        parsedPayload = JSON.parse(sp.invoice_payload || '{}');
      } catch {
        parsedPayload = {};
      }
      const userId = parsedPayload.telegramUserId || update.message?.from?.id;
      const minStars = Math.max(1, Number(cfg.telegramProStarsPrice || 1500));
      if (userId && sp.currency === 'XTR' && Number(sp.total_amount || 0) >= minStars) {
        const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
        calibration.upsertSubscription({
          telegramUserId: String(userId),
          status: 'active',
          plan: parsedPayload.plan || 'pro_monthly',
          expiresAt,
          chargeId: sp.telegram_payment_charge_id || null,
        });
      }
    }

    await flushState();
    return sendJson(req, res, 200, { ok: true });
  });

  /* ---- API ANALYSE & DONNÉES ---- */
  app.get('/api/compare', async (req, res) => {
    const force = req.query?.force === '1' && Boolean(req.auth?.isAdmin);
    const maxParam = Number.parseInt(String(req.query?.max || '28'), 10);
    const maxFixtures = Number.isFinite(maxParam) ? Math.min(40, Math.max(1, maxParam)) : 28;
    const shouldRecord = req.query?.record !== '0';
    const { preset, thresholdOverrides } = parseProposalQuery(req.query);
    const isDefaultSnapshot = preset === DEFAULT_PROPOSAL_PRESET && !thresholdOverrides;

    try {
      const result = await buildComparison({
        scraper,
        polymarket,
        force,
        maxFixtures,
        preset,
        thresholdOverrides,
      });
      let recorded = null;
      if (shouldRecord && isDefaultSnapshot && result.rows.length > 0) {
        recorded = calibration.recordFromComparison(result.rows);
      }
      return sendJson(
        req,
        res,
        200,
        redactComparePayload(
          {
            ok: true,
            ...result,
            recorded,
          },
          effectiveReadAuth(req)
        )
      );
    } catch (err) {
      console.error('Erreur /api/compare:', err);
      return sendError(req, res, 502, 'Comparaison des marchés momentanément indisponible.');
    }
  });

  app.get('/api/configurations', async (req, res) => {
    const force = req.query?.force === '1' && Boolean(req.auth?.isAdmin);
    const maxParam = Number.parseInt(String(req.query?.max || '28'), 10);
    const maxPmLookup = Number.isFinite(maxParam) ? Math.min(40, Math.max(1, maxParam)) : 28;

    const thresholds = {};
    for (const key of [
      'equilibreMaxPp',
      'faibleMaxPp',
      'modereeMaxPp',
      'forteMaxPp',
      'stableMaxPct',
      'strongMovePct',
    ]) {
      const v = Number(req.query?.[key]);
      if (Number.isFinite(v) && v > 0) thresholds[key] = v;
    }

    try {
      const report = await buildConfigurations({
        scraper,
        polymarket,
        calibration,
        force,
        maxPmLookup,
        thresholds,
      });
      return sendJson(
        req,
        res,
        200,
        redactConfigurationsPayload(
          {
            ok: true,
            ...report,
          },
          effectiveReadAuth(req)
        )
      );
    } catch (err) {
      console.error('Erreur /api/configurations:', err);
      return sendError(req, res, 502, 'Analyse des configurations momentanément indisponible.');
    }
  });

  app.get('/api/signals', async (req, res) => {
    const force = req.query?.force === '1' && Boolean(req.auth?.isAdmin);
    const maxParam = Number.parseInt(String(req.query?.max || '28'), 10);
    const maxPmLookup = Number.isFinite(maxParam) ? Math.min(40, Math.max(1, maxParam)) : 28;
    const shouldRecord = req.query?.record !== '0';
    const { preset, thresholdOverrides } = parseProposalQuery(req.query);
    const isDefaultSnapshot = preset === DEFAULT_PROPOSAL_PRESET && !thresholdOverrides;

    try {
      const result = await buildSignals({
        scraper,
        polymarket,
        force,
        maxPmLookup,
        preset,
        thresholdOverrides,
      });
      let recorded = null;
      if (
        shouldRecord &&
        isDefaultSnapshot &&
        Array.isArray(result.all_signals) &&
        result.all_signals.length > 0
      ) {
        recorded = calibration.recordFromSignals(result);
      }
      return sendJson(
        req,
        res,
        200,
        redactSignalsPayload(
          {
            ok: true,
            ...result,
            recorded,
          },
          effectiveReadAuth(req)
        )
      );
    } catch (err) {
      console.error('Erreur /api/signals:', err);
      return sendError(req, res, 502, 'Calcul des signaux momentanément indisponible.');
    }
  });

  app.get('/api/signals/results', async (req, res) => {
    const doSettle = req.query?.settle === '1';
    if (doSettle) {
      if (!req.auth?.authenticated) {
        return sendError(req, res, 401, 'Authentification administrateur requise pour régler.');
      }
      if (!req.auth.isAdmin) {
        return sendError(req, res, 403, 'Accès administrateur requis pour régler les scores.');
      }
    }
    const category = typeof req.query?.category === 'string' ? req.query.category.trim() : 'all';
    const { limit, offset } = parsePaginationQuery(req.query);

    try {
      let settlement = null;
      if (doSettle) {
        settlement = await calibration.settle({ espn, sportscore, cfg });
      }
      return sendJson(req, res, 200, {
        ok: true,
        settlement,
        ...calibration.signalResultsReport({ category, limit, offset, minN: cfg.calibrationMinN }),
      });
    } catch (err) {
      console.error('Erreur /api/signals/results:', err);
      return sendError(req, res, 502, 'Résultats des signaux momentanément indisponibles.');
    }
  });

  app.get('/api/calibration', async (req, res) => {
    const doSettle = req.query?.settle === '1';
    if (doSettle) {
      if (!req.auth?.authenticated) {
        return sendError(req, res, 401, 'Authentification administrateur requise pour régler.');
      }
      if (!req.auth.isAdmin) {
        return sendError(req, res, 403, 'Accès administrateur requis pour régler les scores.');
      }
    }
    const category = typeof req.query?.category === 'string' ? req.query.category.trim() : 'all';
    const { limit, offset } = parsePaginationQuery(req.query);

    try {
      let settlement = null;
      if (doSettle) {
        settlement = await calibration.settle({ espn, sportscore, cfg });
      }
      return sendJson(req, res, 200, {
        ok: true,
        settlement,
        ...calibration.report({ category, limit, offset, minN: cfg.calibrationMinN }),
      });
    } catch (err) {
      console.error('Erreur /api/calibration:', err);
      return sendError(req, res, 502, 'Rapport de calibration momentanément indisponible.');
    }
  });

  app.post('/api/calibration/sync', requireAdmin, async (req, res) => {
    try {
      const force = req.query?.force === '1';
      const [cmpResult, sigResult] = await Promise.all([
        buildComparison({
          scraper,
          polymarket,
          force,
          maxFixtures: 28,
        }),
        buildSignals({
          scraper,
          polymarket,
          force,
          maxPmLookup: 28,
        }),
      ]);
      const snapshots = recordGapSnapshots(sources, cmpResult.rows);
      const recorded = calibration.recordFromComparison(cmpResult.rows);
      const recordedSignals = calibration.recordFromSignals(sigResult);
      const settlement = await calibration.settle({ espn, sportscore, cfg });
      return sendJson(req, res, 200, {
        ok: true,
        recorded,
        recorded_signals: recordedSignals,
        settlement,
        gap_snapshots: snapshots,
        alertes: await runAlertTick(),
        signal_results: calibration.signalResultsReport({ minN: cfg.calibrationMinN }),
        ...calibration.report({ minN: cfg.calibrationMinN }),
      });
    } catch (err) {
      console.error('Erreur POST /api/calibration/sync:', err);
      return sendError(req, res, 502, 'Synchronisation des scores momentanément impossible.');
    }
  });

  app.get('/api/health', (req, res) => {
    return sendJson(req, res, 200, {
      ok: true,
      sources: ['arbworld', 'polymarket', 'espn', 'sportscore'],
      enabled: {
        arbworld: true,
        polymarket: cfg.polymarketEnabled !== false,
        espn: cfg.espnEnabled !== false,
        sportscore: !cfg.sportscoreDisabled,
      },
    });
  });

  // Readiness : distingue « le processus répond » (/api/health, liveness)
  // de « le service peut réellement servir » (stockage cohérent avec la
  // configuration déclarée, persistance sans erreur, sources pas toutes
  // périmées passé le délai de grâce du démarrage).
  app.get('/api/ready', (req, res) => {
    const problems = [];
    if (cfg.storageBackend === 'supabase' && !remoteStorage.enabled) {
      problems.push(`stockage Supabase inactif (manque : ${remoteStorage.missing.join(', ') || 'configuration'})`);
    }
    const persistence = calibration.getPersistenceStatus?.();
    if (persistence && persistence.etat !== 'ok') {
      const err = persistence.erreur_persistance;
      problems.push(`persistance en erreur : ${err?.operation || 'inconnue'} — ${err?.message || 'inconnue'}`);
    }
    const inGrace = Date.now() - appStartedAt < 120_000;
    if (!inGrace) {
      const status = buildSourcesStatus({ cfg, scraper, polymarket, espn, sportscore, calibration, gapStore });
      const anyFresh = (status.sources || []).some((s) => s.etat === 'ok');
      if (!anyFresh) problems.push('aucune source fraîche');
    }
    return sendJson(req, res, problems.length ? 503 : 200, {
      ok: problems.length === 0,
      ...(problems.length ? { problems } : {}),
      storage: remoteStorage.enabled ? 'supabase' : 'local',
      persistence: persistence?.etat || 'unknown',
    });
  });

  /* ---- INSPECTEUR SOURCES (ADMIN STRICT) ---- */
  app.get('/api/sources', requireAdmin, (req, res) => {
    return sendJson(req, res, 200, {
      ok: true,
      sources: [
        {
          id: 'arbworld',
          name: 'Arbworld / Betfair',
          endpoint: '/api/sources/arbworld',
          enabled: true,
        },
        {
          id: 'polymarket',
          name: 'Polymarket (Gamma / CLOB)',
          endpoint: '/api/sources/polymarket',
          enabled: cfg.polymarketEnabled !== false,
        },
        {
          id: 'espn',
          name: 'ESPN Soccer Scoreboard',
          endpoint: '/api/sources/espn',
          enabled: cfg.espnEnabled !== false,
        },
        {
          id: 'sportscore',
          name: 'SportScore',
          endpoint: '/api/sources/sportscore',
          enabled: !cfg.sportscoreDisabled,
        },
      ],
      arbworld_markets: ALL_MARKETS.map((key) => {
        const def = marketDef(key);
        return {
          key: def.key,
          label: def.label,
          short: def.short,
          shape: def.shape,
          slot_labels: def.slot_labels,
          help: def.help,
        };
      }),
      espn_leagues: LEAGUES,
      espn_default_leagues: DEFAULT_LEAGUES,
      sportscore_slugs: [
        { slug: 'italian-serie-c', name: 'Serie C (Italie)' },
        { slug: 'greek-super-league-2', name: 'Super League 2 (Grèce)' },
        { slug: 'elite-league-u20', name: 'Elite League U20' },
        { slug: 'international-friendly', name: 'Amicaux internationaux' },
        { slug: 'bulgarian-first-league', name: 'Première ligue bulgare' },
      ],
    });
  });

  app.get('/api/sources/arbworld', requireAdmin, async (req, res) => {
    const rawMarket =
      typeof req.query?.market === 'string' ? req.query.market.trim() : '1x2';
    const force = req.query?.force === '1';

    try {
      if (rawMarket === 'all') {
        const markets = await mapWithConcurrency(ALL_MARKETS, 3, async (key) => {
          const def = marketDef(key);
          const reply = await scraper.fetch(key, force);
          const rows = enrich(reply.rows, key, reply.source, reply.ageSeconds);
          const totalVolume = round2(rows.reduce((acc, r) => acc + (r.total_volume || 0), 0));
          return {
            key: def.key,
            label: def.label,
            short: def.short,
            shape: def.shape,
            fetch_source: reply.source,
            age_seconds: reply.ageSeconds,
            updated_at: reply.dataUpdatedAt,
            error: reply.error,
            total_volume: totalVolume,
            count: rows.length,
            rows,
          };
        });
        return sendJson(req, res, 200, {
          ok: true,
          source: 'arbworld',
          market: 'all',
          markets,
        });
      }

      const key = parseMarketKey(rawMarket);
      if (!key) {
        return sendError(req, res, 400, `Marché Arbworld inconnu : ${rawMarket}`);
      }

      const def = marketDef(key);
      const reply = await scraper.fetch(key, force);
      const rows = enrich(reply.rows, key, reply.source, reply.ageSeconds);
      const totalVolume = round2(rows.reduce((acc, r) => acc + (r.total_volume || 0), 0));

      return sendJson(req, res, 200, {
        ok: true,
        source: 'arbworld',
        market: def.key,
        label: def.label,
        short: def.short,
        shape: def.shape,
        slot_labels: def.slot_labels,
        fetch_source: reply.source,
        age_seconds: reply.ageSeconds,
        updated_at: reply.dataUpdatedAt,
        error: reply.error,
        total_volume: totalVolume,
        count: rows.length,
        rows,
      });
    } catch (err) {
      console.error('Erreur /api/sources/arbworld:', err);
      return sendError(req, res, 502, 'Source Arbworld momentanément indisponible.');
    }
  });

  app.get('/api/sources/polymarket', requireAdmin, async (req, res) => {
    if (cfg.polymarketEnabled === false) {
      return sendJson(req, res, 200, {
        ok: true,
        source: 'polymarket',
        enabled: false,
        count: 0,
        events: [],
      });
    }

    const force = req.query?.force === '1';
    const home = typeof req.query?.home === 'string' ? req.query.home.trim() : '';
    const away = typeof req.query?.away === 'string' ? req.query.away.trim() : '';

    if (home && away) {
      const rawDate = typeof req.query?.date === 'string' ? req.query.date.trim() : '';
      const kickoffAt = rawDate ? parseKickoff(rawDate) : null;
      const meta = { error: null };
      const quote = await polymarket.quote(
        fixtureKey(home, away),
        home,
        away,
        kickoffAt,
        { force, meta }
      );
      if (meta.error && !quote) {
        console.error('Erreur quote Polymarket:', meta.error);
        return sendError(req, res, 502, 'Source Polymarket momentanément indisponible.');
      }
      return sendJson(req, res, 200, {
        ok: true,
        source: 'polymarket',
        enabled: true,
        mode: 'match',
        home,
        away,
        quote,
      });
    }

    const q = typeof req.query?.q === 'string' ? req.query.q.trim() : '';
    const parsedLimit = Number.parseInt(String(req.query?.limit || '15'), 10);
    const limit = Number.isFinite(parsedLimit) ? Math.min(30, Math.max(1, parsedLimit)) : 15;

    try {
      const events = await polymarket.search(q, { limit, force });
      return sendJson(req, res, 200, {
        ok: true,
        source: 'polymarket',
        enabled: true,
        mode: q ? 'search' : 'active',
        query: q,
        count: events.length,
        events,
      });
    } catch (err) {
      console.error('Erreur /api/sources/polymarket:', err);
      return sendError(req, res, 502, 'Source Polymarket momentanément indisponible.');
    }
  });

  app.get('/api/sources/espn', requireAdmin, async (req, res) => {
    if (cfg.espnEnabled === false) {
      return sendJson(req, res, 200, {
        ok: true,
        source: 'espn',
        enabled: false,
        count: 0,
        errors: [],
        events: [],
      });
    }

    const rawLeague = typeof req.query?.league === 'string' ? req.query.league.trim() : '';
    const slugs = rawLeague
      ? rawLeague
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 12)
      : DEFAULT_LEAGUES;

    const invalidSlug = slugs.find((s) => !VALID_LEAGUE_SLUGS.has(s));
    if (invalidSlug) {
      return sendError(req, res, 400, `Ligue ESPN invalide : ${invalidSlug}`);
    }

    const rawDate = typeof req.query?.date === 'string' ? req.query.date.trim() : '';
    if (rawDate && !normalizeIsoDate(rawDate)) {
      return sendError(req, res, 400, 'Format de date invalide (attendu : YYYY-MM-DD).');
    }
    const espnDate = rawDate ? toEspnDateParam(rawDate) : null;

    const { events, errors } = await espn.many(slugs, espnDate, 4);
    return sendJson(req, res, 200, {
      ok: true,
      source: 'espn',
      enabled: true,
      leagues: slugs,
      date: rawDate ? normalizeIsoDate(rawDate) : null,
      count: events.length,
      errors,
      events,
    });
  });

  app.get('/api/sources/sportscore', requireAdmin, async (req, res) => {
    if (cfg.sportscoreDisabled) {
      return sendJson(req, res, 200, {
        ok: true,
        source: 'sportscore',
        enabled: false,
        count: 0,
        warnings: [],
        events: [],
      });
    }

    const rawDate = typeof req.query?.date === 'string' ? req.query.date.trim() : '';
    const day = rawDate ? normalizeIsoDate(rawDate) : todayIsoUtc();
    if (!day) {
      return sendError(req, res, 400, 'Format de date invalide (attendu : YYYY-MM-DD).');
    }

    const rawSlug = typeof req.query?.slug === 'string' ? req.query.slug.trim() : '';
    const rawLeague = typeof req.query?.league === 'string' ? req.query.league.trim() : '';

    let slugs;
    if (rawSlug) {
      slugs = rawSlug
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 8);
    } else if (rawLeague) {
      slugs = competitionSlugs(rawLeague);
      if (slugs.length === 0) slugs = [rawLeague];
    } else {
      slugs = DEFAULT_SPORTSCORE_SLUGS;
    }

    const invalidSlug = slugs.find((s) => !/^[a-z0-9-]+$/i.test(s));
    if (invalidSlug) {
      return sendError(req, res, 400, `Slug SportScore invalide : ${invalidSlug}`);
    }

    const requests = slugs.map((slug) => [day, slug]);
    const { events, warnings } = await sportscore.many(requests, 4);
    return sendJson(req, res, 200, {
      ok: true,
      source: 'sportscore',
      enabled: true,
      slugs,
      date: day,
      count: events.length,
      warnings,
      events,
    });
  });

  // Cron Cloudflare -> Render : sync + flush KV, protégé par un secret partagé.
  app.post('/api/cron/sync', async (req, res) => {
    if (!cfg.cronSecret) {
      return sendError(req, res, 503, 'CRON_SECRET non configuré sur ce serveur.');
    }
    const provided = String(req.headers?.['x-cron-secret'] || '');
    if (!provided || !constantTimeStringEqual(provided, cfg.cronSecret)) {
      return sendError(req, res, 401, 'Secret cron invalide.');
    }
    try {
      return sendJson(req, res, 200, { ok: true, ...(await runSyncAndFlush()) });
    } catch (err) {
      console.error('Erreur /api/cron/sync:', err);
      return sendError(req, res, 502, 'Synchronisation momentanément indisponible.');
    }
  });

  /* ---- API v2 : surface publique, snake_case, aucune clé interne ---- */
  const v2CacheMs = Number(cfg.apiCacheTtlSecs) > 0 ? Number(cfg.apiCacheTtlSecs) * 1000 : 30_000;
  const v2Configurations = async () => (await derivedV2Data()).configurations;

  app.get('/api/v2/ecarts', async (req, res) => {
    try {
      const type = String(req.query?.type || 'all');
      const payload = await cachedV2(`ecarts:${type}`, v2CacheMs, async () => {
        const { signals, configurations } = await derivedV2Data();
        return buildEcarts({
          signals,
          configurations,
          type,
          showPmLinks: cfg.showPmLinks !== false,
          heartbeats: calibration.getSourceHeartbeats?.(),
        });
      });
      return sendJson(req, res, 200, payload);
    } catch (err) {
      console.error('Erreur /api/v2/ecarts:', err);
      return sendError(req, res, 502, 'Écarts momentanément indisponibles.');
    }
  });

  app.get('/api/v2/ecarts/:id', async (req, res) => {
    try {
      const id = req.params.id;
      const detail = await cachedV2(`ecart:${id}`, v2CacheMs, async () => {
        const { signals, configurations } = await derivedV2Data();
        return buildEcartDetail({
          id,
          signals,
          configurations,
          gapStore,
          showPmLinks: cfg.showPmLinks !== false,
          heartbeats: calibration.getSourceHeartbeats?.(),
        });
      });
      if (!detail) return sendError(req, res, 404, 'Écart introuvable.');
      return sendJson(req, res, 200, detail);
    } catch (err) {
      console.error('Erreur /api/v2/ecarts/:id:', err);
      return sendError(req, res, 502, 'Détail de l’écart momentanément indisponible.');
    }
  });

  app.get('/api/v2/matchs', async (req, res) => {
    try {
      const q = String(req.query?.q || '');
      const payload = await cachedV2(`matchs:${q}`, v2CacheMs, async () => {
        const configurations = await v2Configurations();
        return buildMatchs({ configurations, q });
      });
      return sendJson(req, res, 200, payload);
    } catch (err) {
      console.error('Erreur /api/v2/matchs:', err);
      return sendError(req, res, 502, 'Matchs momentanément indisponibles.');
    }
  });

  app.get('/api/v2/bilan', (req, res) => {
    try {
      const report = calibration.report({ limit: 500, minN: cfg.calibrationMinN });
      const periode = ['7', '30', 'all'].includes(String(req.query?.periode)) ? String(req.query.periode) : '30';
      // `buildBilan` applique la période à la liste des derniers résultats ;
      // les statistiques globales restent calculées sur tout l'historique.
      return sendJson(req, res, 200, buildBilan({ calibrationReport: report, periode }));
    } catch (err) {
      console.error('Erreur /api/v2/bilan:', err);
      return sendError(req, res, 502, 'Bilan momentanément indisponible.');
    }
  });

  // Résultats : ESPN d'abord, repli sur la source du Lab v2 pour les matchs
  // introuvables (changelog UI, entrée 011). Aucun score n'est inventé.
  const resultatsCache = { at: 0, payload: null };
  const resultatsKey = (h, a, date) =>
    `${normalizeTeam(h)}|${normalizeTeam(a)}|${String(date || '').slice(0, 10)}`;
  const resultatDate = (raw) => {
    const at = Date.parse(raw);
    return Number.isFinite(at) ? at : null;
  };

  let resultatsRefreshing = null;
  function refreshResultats() {
    if (resultatsRefreshing) return resultatsRefreshing;
    resultatsRefreshing = (async () => {
      let events = [];
      let espnError = null;
      if (cfg.espnEnabled !== false) {
        try {
          const answer = await Promise.race([
            espn.many(DEFAULT_LEAGUES, null, 4),
            new Promise((_, reject) => setTimeout(() => reject(new Error('ESPN : délai dépassé')), 5000)),
          ]);
          events = Array.isArray(answer?.events) ? answer.events : [];
        } catch (err) {
          espnError = err?.message || 'ESPN indisponible';
          console.warn('Résultats ESPN indisponibles :', espnError);
        }
      }

      const items = [];
      const seenKeys = new Set();
      for (const ev of events) {
        if (ev.state !== MatchState.InProgress && ev.state !== MatchState.Finished) continue;
        const live = ev.state === MatchState.InProgress;
        const key = resultatsKey(ev.home_team, ev.away_team, ev.date);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        items.push({
          id: `espn:${ev.id}`,
          h: ev.home_team || null,
          a: ev.away_team || null,
          lg: ev.league_name || null,
          st: live ? 'live' : 'ft',
          sc: [ev.home_score, ev.away_score].every(Number.isFinite) ? `${ev.home_score}-${ev.away_score}` : null,
          res: null, // le résultat du signal n'est pas fourni par ESPN
          src: 'ESPN',
          min: live ? ev.status_detail || null : null,
          date: String(ev.date || '').slice(0, 10),
          d: resultatDate(ev.date),
        });
      }

      // Repli : observations Lab v2 (Flashscore). Le score Flashscore fait foi :
      // aucun recoupement n'est requis pour afficher le résultat du signal.
      for (const o of labStore.observations || []) {
        const r = o.results || {};
        if (!Number.isFinite(r.homeScore) || !Number.isFinite(r.awayScore)) continue;
        if (r.resultVerified === false) continue; // score en conflit interne : ne pas l'afficher comme résultat
        const key = resultatsKey(o.home, o.away, o.date);
        if (seenKeys.has(key)) continue; // ESPN prioritaire en cas de divergence
        seenKeys.add(key);
        const favorite = favoriteOf(o.markets?.['1x2'] || [])?.label || null;
        const outcome = labOutcomeFor('1x2', r);
        items.push({
          id: `lab:${o.fixtureId || key}`,
          h: o.home || null,
          a: o.away || null,
          lg: o.league || null,
          st: 'ft',
          sc: `${r.homeScore}-${r.awayScore}`,
          res: favorite && outcome ? (outcome === favorite ? 'c' : 'i') : null,
          src: 'Observatoire',
          min: null,
          date: String(o.date || '').slice(0, 10),
          d: resultatDate(o.date),
        });
      }

      items.sort((x, y) => (y.st === 'live') - (x.st === 'live') || (y.d ?? 0) - (x.d ?? 0));
      resultatsCache.at = Date.now();
      resultatsCache.payload = {
        ok: true,
        resultats: items,
        count: items.length,
        sources: { espn: events.length, lab: labStore.observations?.length || 0, erreur: espnError },
        avertissement: 'Scores : ESPN, à défaut la source de données de l’Observatoire (Flashscore).',
      };
      return resultatsCache.payload;
    })().finally(() => {
      resultatsRefreshing = null;
    });
    return resultatsRefreshing;
  }

  app.get('/api/v2/resultats', async (req, res) => {
    try {
      // Les matchs en direct restent frais (30 s) mais aucun utilisateur
      // n'attend ESPN : on sert la dernière réponse pendant le rechargement.
      if (!resultatsCache.payload) await refreshResultats();
      else if (Date.now() - resultatsCache.at > 30_000) {
        refreshResultats().catch((err) => console.warn('Rafraîchissement résultats impossible :', err?.message || err));
      }
      return sendJson(req, res, 200, resultatsCache.payload);
    } catch (err) {
      console.error('Erreur /api/v2/resultats:', err);
      return sendError(req, res, 502, 'Résultats momentanément indisponibles.');
    }
  });

  app.get('/api/v2/sources/status', (req, res) => {
    return sendJson(
      req,
      res,
      200,
      buildSourcesStatus({
        cfg,
        scraper,
        polymarket,
        espn,
        sportscore,
        calibration,
        gapStore,
      })
    );
  });

  // Alertes Telegram : l'identité vient du token signé émis après validation
  // serveur de initData (auth.js), jamais d'un paramètre client de confiance.
  app.get('/api/v2/alertes', (req, res) => {
    const userId = req.auth?.telegramUserId;
    if (!userId) return sendError(req, res, 401, 'Authentification Telegram requise.');
    const sub = alerts.getSubscription(userId);
    return sendJson(req, res, 200, {
      ok: true,
      actif: Boolean(sub?.actif),
      // Un abonnement sans chat_id connu ne peut rien recevoir : l'UI doit
      // pouvoir l'afficher au lieu de prétendre que tout est actif.
      chat_id_connu: Boolean(sub?.chat_id),
      regles: alerts.rulesFor(sub),
      abonnement_souscrit: Boolean(calibration.getSubscription?.(userId)?.active),
    });
  });

  app.post('/api/v2/alertes', (req, res) => {
    const userId = req.auth?.telegramUserId;
    if (!userId) return sendError(req, res, 401, 'Authentification Telegram requise.');
    // Réglages seuls (Profil/Suivis) : aucun changement d'activation.
    if (req.body?.actif === undefined && req.body?.regles && typeof req.body.regles === 'object') {
      const sub = alerts.updateRules(userId, req.body.regles, req.auth.lang);
      return sendJson(req, res, 200, {
        ok: true,
        actif: Boolean(sub?.actif),
        chat_id_connu: Boolean(sub?.chat_id),
        regles: alerts.rulesFor(sub),
      });
    }
    const actif = req.body?.actif === true || req.body?.actif === '1';
    if (actif) {
      // Le chat_id n'est JAMAIS accepté du client (forgeable) : on conserve
      // celui appris par le bot. Sans lui, activer ici ne livrerait rien.
      const existing = alerts.getSubscription(userId);
      if (!existing?.chat_id) {
        return sendError(
          req,
          res,
          409,
          'Ouvrez le bot Telegram et envoyez /alertes pour activer vos alertes.'
        );
      }
      const sub = alerts.subscribe(userId, null, req.body?.regles || {}, req.auth.lang);
      return sendJson(req, res, 200, {
        ok: true,
        actif: true,
        chat_id_connu: Boolean(sub?.chat_id),
        regles: alerts.rulesFor(sub),
      });
    }
    const removed = alerts.unsubscribe(userId);
    return sendJson(req, res, 200, { ok: true, actif: false, desabonne: removed });
  });

  /* ---- OBSERVATOIRE DES MARCHÉS (ex-Lab v2, source Flashscore unique) ---- */
  const LAB_MARKETS = ['1x2', 'btts', 'half-time', 'over-under-1-5', 'over-under-2-5', 'over-under-3-5'];
  const LAB_INTENSITY_THRESHOLDS = [4, 12, 24, 40];

  const labOutcomeFor = (market, result = {}) => {
    const hs = result.homeScore;
    const as = result.awayScore;
    if (!Number.isFinite(hs) || !Number.isFinite(as)) return null;
    if (market === '1x2') return hs > as ? '1' : hs < as ? '2' : 'X';
    if (market === 'btts') return hs > 0 && as > 0 ? 'Oui' : 'Non';
    if (market === 'half-time') {
      const h = result.homeHt;
      const a = result.awayHt;
      if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
      return h > a ? '1' : h < a ? '2' : 'X';
    }
    const line = { 'over-under-1-5': 1.5, 'over-under-2-5': 2.5, 'over-under-3-5': 3.5 }[market];
    if (line === undefined) return null;
    return hs + as > line ? 'Over' : 'Under';
  };

  // Les observations antérieures à la persistance de `consensusOdds` gardent
  // le détail par bookmaker : la médiane se recalcule, plutôt que de prendre
  // arbitrairement le premier prix du tableau.
  const consensusFromBookmakers = (side) => {
    const values = Object.values(side?.oddsByBookmaker || {})
      .filter((v) => Number.isFinite(v) && v > 1)
      .sort((a, b) => a - b);
    if (!values.length) return null;
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  };

  const computeLabRecords = (list = labStore.observations) => {
    const records = [];
    for (const obs of list || []) {
      // Scores en conflit interne (somme des périodes ≠ score feed) :
      // exclus des métriques tant que la source ne les a pas réconciliés —
      // les compter reviendrait à entraîner les taux sur du suspect.
      if (obs?.results?.resultVerified === false) continue;
      for (const market of LAB_MARKETS) {
        // Source unique Flashscore : le score du feed fait foi pour les métriques.
        const sides = obs?.markets?.[market] || [];
        const fav = favoriteOf(sides);
        const outcome = labOutcomeFor(market, obs?.results || {});
        if (!fav || outcome === null) continue;
        // Cote enregistrée dès la collecte : conservée explicitement sur les
        // nouvelles observations, reconstruite depuis `rawPct` (= 100/cote)
        // pour les anciennes. Sert de repli quand la clôture manque.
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
          sides: sides
            .filter((s) => Number.isFinite(s.probPct))
            .map((s) => ({ label: s.label, probPct: s.probPct })),
          resultVerified: obs.results?.resultVerified ?? null,
        });
      }
    }
    return records;
  };

  // Empreinte des observations Lab : référentiel (réassignation dans les
  // tests) + version (persistance) + longueur (push en place). Le hachage ne
  // se recalcule que si l'un de ces signaux change.
  let labFpRef = null;
  let labFpVersion = -1;
  let labFpLength = -1;
  let labFpValue = '';
  const labFingerprint = () => {
    const obs = labStore.observations || [];
    if (obs === labFpRef && labDataVersion === labFpVersion && obs.length === labFpLength) {
      return labFpValue;
    }
    labFpValue = crypto.createHash('sha256').update(JSON.stringify(obs)).digest('hex').slice(0, 16);
    labFpRef = obs;
    labFpVersion = labDataVersion;
    labFpLength = obs.length;
    return labFpValue;
  };

  // Dérivation Lab mémoïsée : les endpoints performance/configurations/
  // patterns reconstruisaient la même liste à chaque requête. Le cache ne
  // sert que la liste complète par défaut ; les sous-listes restent calculées.
  let labRecordsCache = { fingerprint: null, value: null };
  const labRecords = (list) => {
    if (list !== undefined) return computeLabRecords(list);
    const fingerprint = labFingerprint();
    if (labRecordsCache.fingerprint === fingerprint) return labRecordsCache.value;
    const value = computeLabRecords(labStore.observations);
    labRecordsCache = { fingerprint, value };
    return value;
  };

  // Cache de réponses Lab : les dérivations déterministes (performances,
  // configurations, motifs…) ne sont reconstruites que lorsque les
  // observations changent (empreinte) — pas à chaque requête.
  const labResponseCache = new Map();
  const cachedLab = (key, build) => {
    const cacheKey = `${labFingerprint()}:${key}`;
    const hit = labResponseCache.get(cacheKey);
    if (hit) return hit;
    const value = build();
    if (labResponseCache.size >= 100) labResponseCache.clear();
    labResponseCache.set(cacheKey, value);
    return value;
  };

  // Le fichier d'observations peut peser plusieurs Mo : inutile de le réécrire
  // quand un lot n'a rien produit. Le Lab écrit en JSON compact, car ce sont
  // ces deux fichiers qui occupent l'essentiel de la valeur KV (25 Mio max).
  const labPersist = (observations, meta, { observationsChanged = true } = {}) => {
    // Rétention : les observations terminées (scores présents) plus vieilles
    // que LAB_RETENTION_DAYS sont purgées pour borner la croissance du
    // fichier. Celles sans score sont toujours gardées : leur clôture peut
    // encore être récupérée. 0 = désactivé.
    const retentionDays = Number(cfg.labRetentionDays ?? 365);
    let retained = observations;
    if (Number.isFinite(retentionDays) && retentionDays > 0) {
      const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString().slice(0, 10);
      retained = observations.filter((o) => {
        const day = String(o?.date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day >= cutoff) return true;
        return !Number.isFinite(o?.results?.homeScore) || !Number.isFinite(o?.results?.awayScore);
      });
      if (retained.length !== observations.length) {
        console.log(`[lab] rétention : ${observations.length - retained.length} observation(s) purgée(s) avant ${cutoff}`);
      }
    }
    if (observationsChanged) {
      writeJsonFile(labStore.observationsPath, retained, { compact: true });
    }
    writeJsonFile(labStore.metaPath, meta, { compact: true });
    labStore.observations = retained;
    labStore.meta = meta;
    labDataVersion += 1;
  };

  const buildLabObservation = (odds, fixturesById, resultsById, options, source = 'flashscore') => {
    const fixture = fixturesById.get(odds.fixtureId) || {};
    const result = resultsById.get(odds.fixtureId) || {};
    const markets = {};
    for (const [key, sides] of Object.entries(odds.markets || {})) {
      const normalized = normalizeOdds(sides.map((s) => s.consensusOdds ?? s.odds?.[0]), options);
      markets[key] = sides.map((s, i) => {
        // Ces cotes réelles doivent survivre à la persistance : le ROI les lit
        // et les snapshots d'ouverture en ont besoin.
        const savedOdds = Number.isFinite(s.consensusOdds)
          ? s.consensusOdds
          : Number.isFinite(s.odds?.[0])
          ? s.odds[0]
          : null;
        return {
          label: s.label,
          odds: s.odds,
          consensusOdds: savedOdds,
          openingOdds: Number.isFinite(s.openingOdds) ? s.openingOdds : null,
          recordedOdds: savedOdds,
          probPct: normalized.values[i] ?? null,
          rawPct: normalized.rawValues[i] ?? null,
          bookmaker: s.bookmaker || null,
          oddsByBookmaker: s.oddsByBookmaker || {},
        };
      });
    }
    const blockFor = (key) => {
      const sides = markets[key] || [];
      const fav = favoriteOf(sides);
      return fav
        ? { ...fav, balanced: balancedFlag(sides, options.balancedThresholdPp) }
        : null;
    };
    const lines = [1.5, 2.5, 3.5].map((line) => {
      const sides = markets[`over-under-${String(line).replace('.', '-')}`] || [];
      const fav = favoriteOf(sides);
      return { line, issue: fav?.label ?? null, probPct: fav?.probPct ?? null };
    });
    const goals = goalsProfile(lines, options);
    const signature = classifyConfiguration(
      { ft: blockFor('1x2'), btts: blockFor('btts'), ht: blockFor('half-time'), goals },
      options
    );
    const ranked = rankSides(markets['1x2'] || []);
    const margin = ranked.length >= 2 ? Math.round((ranked[0].probPct - ranked[1].probPct) * 10) / 10 : null;
    let intensity = null;
    if (Number.isFinite(margin)) {
      const [a, b, c, d] = LAB_INTENSITY_THRESHOLDS;
      intensity = margin < a ? 'equilibre' : margin < b ? 'faible' : margin < c ? 'moderee' : margin < d ? 'forte' : 'extreme';
    }
    const concordance = { convergences: 0, neutrals: 0, contradictions: 0, unavailable: 0 };
    for (const [key, sides] of Object.entries(markets)) {
      const byBook = new Map();
      // Le favori d'un bookmaker se déduit de SES cotes (la plus basse),
      // pas de la probabilité consensus — sinon tous les books convergent
      // mécaniquement vers le favori consensus et la mesure ne sert à rien.
      for (const s of sides) {
        for (const [name, odds] of Object.entries(s.oddsByBookmaker || {})) {
          if (!name || !Number.isFinite(odds) || odds <= 1) continue;
          const current = byBook.get(name);
          if (!current || odds < current.odds) byBook.set(name, { label: s.label, odds });
        }
      }
      if (byBook.size === 0) {
        concordance.unavailable += 1;
        continue;
      }
      const labels = new Set([...byBook.values()].map((v) => v.label));
      if (labels.size === 1) concordance.convergences += 1;
      else if (labels.size === 2) concordance.neutrals += 1;
      else concordance.contradictions += 1;
      void key;
    }
    // Ouverture et clôture sont deux points distincts, même quand ils viennent
    // du même passage de collecte. Les snapshots historiques sont conservés par
    // `collectLabDate` pour que la vue Mouvements ait une vraie trajectoire.
    const capturedAt = odds.updatedAt || new Date().toISOString();
    const snapshots = [];
    for (const key of LAB_MARKETS) {
      const sides = markets[key] || [];
      if (!sides.length) continue;
      const opening = normalizeOdds(sides.map((s) => s.openingOdds), options);
      const hasOpening =
        opening.complete && sides.some((s) => Number.isFinite(s.openingOdds) && s.openingOdds !== s.consensusOdds);
      for (const [i, s] of sides.entries()) {
        if (!Number.isFinite(s.probPct)) continue;
        if (hasOpening && Number.isFinite(opening.values[i])) {
          snapshots.push({ at: capturedAt, phase: 'opening', market: key, side: s.label, probPct: opening.values[i] });
        }
        snapshots.push({ at: capturedAt, phase: 'close', market: key, side: s.label, probPct: s.probPct });
      }
    }
    return {
      fixtureId: odds.fixtureId,
      date: fixture.date || result.date || null,
      league: fixture.league || odds.league || '?',
      home: fixture.home || null,
      away: fixture.away || null,
      results: {
        homeScore: result.homeScore ?? null,
        awayScore: result.awayScore ?? null,
        homeHt: result.homeHt ?? null,
        awayHt: result.awayHt ?? null,
        // Contrôle interne Flashscore : cohérence entre le score du feed et la
        // somme des périodes. Aucun recoupement externe n'est effectué.
        resultVerified: result.scoreVerified ?? null,
      },
      markets,
      signature,
      intensity,
      concordance,
      snapshots,
      source,
      capturedAt: new Date().toISOString(),
    };
  };

  // Les résultats doivent pouvoir être complétés après la clôture d'une
  // journée, même quand les cotes ne sont plus disponibles. On ne remplace
  // jamais une valeur par null : le feed ne fait qu'ajouter un score manquant.
  const applyLabResultData = (observations, resultData = [], date = null) => {
    const byId = new Map(resultData.map((f) => [String(f.id), f]));
    let updated = 0;
    const next = observations.map((obs) => {
      if (date && String(obs.date || '').slice(0, 10) !== date) return obs;
      const result = byId.get(String(obs.fixtureId));
      if (!result) return obs;
      const homeScore = Number.isFinite(result.homeScore) ? result.homeScore : obs.results?.homeScore ?? null;
      const awayScore = Number.isFinite(result.awayScore) ? result.awayScore : obs.results?.awayScore ?? null;
      const homeHt = Number.isFinite(result.homeHt) ? result.homeHt : obs.results?.homeHt ?? null;
      const awayHt = Number.isFinite(result.awayHt) ? result.awayHt : obs.results?.awayHt ?? null;
      const scoreVerified = typeof result.scoreVerified === 'boolean' ? result.scoreVerified : obs.results?.resultVerified ?? null;
      const previous = obs.results || {};
      if (
        previous.homeScore === homeScore &&
        previous.awayScore === awayScore &&
        previous.homeHt === homeHt &&
        previous.awayHt === awayHt &&
        previous.resultVerified === scoreVerified
      ) {
        return obs;
      }
      updated += 1;
      return {
        ...obs,
        results: { homeScore, awayScore, homeHt, awayHt, resultVerified: scoreVerified },
      };
    });
    return { observations: updated ? next : observations, updated };
  };

  const labCollectedDays = () => {
    const raw = labStore.meta?.collectedDays;
    const days = new Set(
      (Array.isArray(raw) ? raw : [])
        .map((d) => String(d).slice(0, 10))
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    );
    // `lastCollect` ne prouve pas qu'une journée est terminée (un lot partiel ou
    // une panne de cotes le renseigne aussi). Il ne sert de repli que pour une
    // méta antérieure à `collectedDays`, sinon il transformerait une journée
    // incomplète en journée « déjà faite » et son curseur serait perdu.
    if (!Array.isArray(raw)) {
      const last = String(labStore.meta?.lastCollect || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(last)) days.add(last);
    }
    return days;
  };

  // Avancement des jours collectés par lots : `{ date: { offset, total } }`.
  // Le jour courant reste volontairement toujours repris depuis le début.
  const labProgress = () => {
    const raw = labStore.meta?.labProgress;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  };

  const labOffsetFor = (date) => {
    const entry = labProgress()[date];
    const value = Number(entry?.offset);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  };

  // Taille de lot tirée autour de LAB_BATCH_SIZE : le débit ne dessine pas de
  // motif régulier et une journée se répartit sur plusieurs passages de cron.
  const labBatchSize = () => {
    const configured = Number(cfg.labBatchSize);
    const base = Number.isFinite(configured) ? Math.max(1, Math.min(200, Math.trunc(configured))) : 20;
    return Math.max(1, Math.round(base * (0.6 + Math.random() * 0.8)));
  };

  const collectLabDate = async (date, { offset = 0, limit = 0 } = {}) => {
    const report = await sources.lab.flashscore.collectDaily(date, { offset, limit });
    const fixturesById = new Map(report.fixtureData.map((f) => [f.id, f]));
    const resultsById = new Map(report.resultData.map((f) => [f.id, f]));
    const built = report.oddsData.map((o) => buildLabObservation(o, fixturesById, resultsById, labOptions, 'flashscore'));
    // Le Lab v2 est mono-source : plus aucun appel ESPN/SportScore pour recouper
    // les scores. Les compteurs restent à zéro pour ne pas casser les clients.
    const verification = { verified: 0, conflicts: 0, unchecked: 0 };
    const merged = [...(labStore.observations || [])];
    // Index `fixtureId|date` : l'ancien `findIndex` relançait une comparaison
    // linéaire pour chaque observation, soit un coût quadratique à chaque lot.
    const mergedIndex = new Map(merged.map((obs, i) => [`${obs.fixtureId}|${obs.date}`, i]));
    // Plafond par côté pour ne pas faire croître `snapshots` indéfiniment
    // (fichier KV + `/api/lab/v2/movements`). On garde l'ouverture la plus
    // ancienne + les N-1 relevés de clôture les plus récents.
    const capSnapshots = (snapshots) => {
      const byKey = new Map();
      for (const s of snapshots || []) {
        const k = `${s.market}|${s.side}`;
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push(s);
      }
      const out = [];
      for (const list of byKey.values()) {
        list.sort(
          (a, b) => (a.phase === 'opening' ? 0 : 1) - (b.phase === 'opening' ? 0 : 1) || String(a.at).localeCompare(String(b.at))
        );
        const openings = list.filter((s) => s.phase === 'opening').slice(0, 1);
        const others = list.filter((s) => s.phase !== 'opening');
        out.push(...openings, ...others.slice(-(MAX_SNAPSHOTS_PER_SIDE - openings.length)));
      }
      out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
      return out;
    };
    for (const obs of built) {
      const key = `${obs.fixtureId}|${obs.date}`;
      const idx = mergedIndex.get(key);
      if (idx !== undefined) {
        // On garde l'historique des snapshots : la clôture d'un passage devient
        // l'ouverture du suivant et la vue Mouvements peut reconstituer une
        // trajectoire réelle au lieu d'un unique point écrasé.
        const snapshotKey = (s) => `${s.at}|${s.phase || 'close'}|${s.market}|${s.side}`;
        const seen = new Set((merged[idx].snapshots || []).map(snapshotKey));
        obs.snapshots = capSnapshots([
          ...(merged[idx].snapshots || []),
          ...obs.snapshots.filter((s) => !seen.has(snapshotKey(s))),
        ]);
        // La cote « enregistrée dès la collecte » reste celle du premier passage :
        // un rafraîchissement de cotes ne doit pas réécrire cette référence.
        for (const [market, sides] of Object.entries(obs.markets || {})) {
          for (const side of sides) {
            const previous = (merged[idx].markets?.[market] || []).find((s) => s.label === side.label);
            if (previous && Number.isFinite(previous.recordedOdds)) side.recordedOdds = previous.recordedOdds;
          }
        }
        obs.firstCapturedAt = merged[idx].firstCapturedAt || merged[idx].capturedAt || obs.capturedAt;
        merged[idx] = obs;
      } else {
        obs.firstCapturedAt = obs.capturedAt;
        mergedIndex.set(key, merged.length);
        merged.push(obs);
      }
    }
    const withResults = applyLabResultData(merged, report.resultData, date);
    const today = new Date().toISOString().slice(0, 10);
    // Un client sans pagination renvoie `complete: true` par défaut.
    const complete = report.complete !== false;
    const total = Number.isFinite(Number(report.total)) ? Number(report.total) : null;
    const nextOffset = Number.isFinite(Number(report.nextOffset)) ? Math.trunc(Number(report.nextOffset)) : 0;
    const startOffset = Number.isFinite(Number(report.offset)) ? Math.trunc(Number(report.offset)) : 0;
    // Toutes les cotes en échec = panne (hash retiré, 5xx en série), pas une
    // journée sans prix : la date ne doit pas être marquée terminée, sinon ses
    // observations seraient perdues sans nouvelle tentative.
    const events = Number(report.events) || 0;
    const noOdds = Number(report.noOdds) || 0;
    const cotesIndisponibles = events > 0 && noOdds >= events;
    const progress = { ...labProgress() };
    if (complete && !cotesIndisponibles) delete progress[date];
    else {
      progress[date] = {
        offset: cotesIndisponibles ? startOffset : nextOffset,
        total,
        updatedAt: new Date().toISOString(),
      };
    }

    // Une journée déjà close qui se fait refuser (403) ou dont toutes les
    // cotes échouent lors d'une relance redevient à collecter, sinon le
    // rattrapage ne la reprendrait jamais.
    const collectedDays = [...labCollectedDays()].filter(
      (d) => !(d === date && (report.blocked || cotesIndisponibles))
    );
    // Une date passée n'est marquée terminée qu'une fois tous ses lots passés ;
    // une collecte interrompue par un 403 reste à refaire. Le jour courant ne
    // sort jamais de la file : il est repris à chaque passage pour rafraîchir
    // les cotes et compléter les scores une fois les matchs terminés.
    const markedCollected = !report.blocked && complete && !cotesIndisponibles && date < today && !collectedDays.includes(date);
    if (markedCollected) {
      collectedDays.push(date);
      collectedDays.sort();
    }
    labPersist(
      withResults.observations,
      {
        ...labStore.meta,
        version: sources.lab.version,
        lastCollect:
          report.blocked || cotesIndisponibles
            ? labStore.meta?.lastCollect || null
            : collectedDays.at(-1) || labStore.meta?.lastCollect || null,
        collectedDays,
        labProgress: progress,
        collectedFrom: 'flashscore',
        collectedAt: new Date().toISOString(),
        calls: report.calls,
        blocked: report.blocked,
        resultVerification: verification,
      },
      { observationsChanged: built.length > 0 || withResults.updated > 0 }
    );
    return { report, built, merged: withResults.observations, verification, resultsUpdated: withResults.updated };
  };

  // Complète les scores des observations déjà stockées, sans redemander les
  // cotes : un match terminé reste ainsi récupérable même si ses marchés sont
  // fermés ou incomplets. La date n'a pas besoin d'être dans `collectedDays`.
  const refreshLabResults = async (date) => {
    if (typeof sources.lab.flashscore?.collectResults !== 'function') {
      return { date, skipped: 'collectResults indisponible' };
    }
    const report = await sources.lab.flashscore.collectResults(date);
    const applied = applyLabResultData(labStore.observations || [], report.resultData, date);
    if (applied.updated > 0) {
      labPersist(
        applied.observations,
        {
          ...labStore.meta,
          resultUpdatedAt: new Date().toISOString(),
          resultCalls: report.calls,
        },
        { observationsChanged: true }
      );
    }
    return {
      date,
      resultats: applied.updated,
      matchs: report.resultData.length,
      appels: report.calls,
      blocked: report.blocked,
    };
  };

  // Dates récentes dont au moins une observation n'a pas encore de score final.
  const labDatesMissingResults = (today, windowDays) => {
    const days = new Set();
    const base = new Date(`${today}T00:00:00Z`).getTime();
    for (let i = 0; i <= windowDays; i += 1) {
      days.add(new Date(base - i * 86400000).toISOString().slice(0, 10));
    }
    const missing = new Set();
    for (const obs of labStore.observations || []) {
      const date = String(obs.date || '').slice(0, 10);
      if (!days.has(date)) continue;
      if (!Number.isFinite(obs.results?.homeScore) || !Number.isFinite(obs.results?.awayScore)) {
        missing.add(date);
      }
    }
    return [...missing].sort();
  };

  // Collecte quotidienne + rattrapage, appelée par /api/cron/sync.
  // Chaque passage prélève un lot du jour courant (matchs à venir comme
  // terminés) et, s'il reste un jour passé incomplet, un lot du plus ancien :
  // la charge s'étale sur la journée au lieu d'épuiser le feed d'un coup.
  sources.runLabCollection = async () => {
    const client = sources.lab.flashscore;
    if (!client?.enabled) return { skipped: 'Flashscore désactivé (FLASHSCORE_ENABLED=0)' };
    if (labRunInProgress) return { skipped: 'collecte déjà en cours' };
    labRunInProgress = true;
    try {
      const configured = Number(cfg.labBackfillDays);
      const windowDays = Number.isFinite(configured) ? Math.max(0, Math.min(30, configured)) : 3;
      const collected = labCollectedDays();
      const nowMs = Date.now();
      const today = new Date(nowMs).toISOString().slice(0, 10);
      const missing = [];
      // Du plus ancien au plus récent : les matchs les plus vieux sont les seuls
      // dont la cote de clôture et le score mi-temps sont déjà définitifs.
      for (let i = windowDays; i >= 1; i -= 1) {
        const d = new Date(nowMs - i * 86400000).toISOString().slice(0, 10);
        if (d !== today && !collected.has(d)) missing.push(d);
      }
      const batch = labBatchSize();
      const targets = missing.length ? [missing[0], today] : [today];
      const resultats = [];
      // Les scores passent avant les cotes : une panne de marchés ne doit pas
      // empêcher la clôture des matchs déjà suivis.
      for (const date of labDatesMissingResults(today, windowDays)) {
        if (client.blocked?.()) break;
        try {
          resultats.push(await refreshLabResults(date));
        } catch (err) {
          resultats.push({ date, error: err?.message || String(err) });
          if (client.blocked?.()) break;
        }
      }
      const results = [];
      for (const date of targets) {
        if (client.blocked?.()) {
          results.push({ date, error: 'collecte suspendue après un 403' });
          break;
        }
        try {
          const { report, built, merged, verification, resultsUpdated } = await collectLabDate(date, {
            offset: labOffsetFor(date),
            limit: batch,
          });
          results.push({
            date,
            evenements: report.events,
            observations: built.length,
            resultats: resultsUpdated || 0,
            ignores: report.skipped,
            cotes_echouees: report.noOdds || 0,
            resultVerification: verification,
            total: merged.length,
            appels: report.calls,
            matchs: report.total ?? null,
            suite: report.complete === false ? report.nextOffset : null,
            termine: report.complete !== false,
            warnings: report.warnings,
            blocked: report.blocked,
          });
          if (report.blocked) break;
        } catch (err) {
          results.push({ date, error: err?.message || String(err) });
          if (client.blocked?.()) break;
        }
      }
      // Persiste le Lab tout de suite : le flush final peut être coupé par le
      // délai Render, et les scores ne doivent pas dépendre de la synchro
      // générale (Arbworld/Polymarket/alertes).
      let stockage = null;
      if (
        remoteStorage.enabled &&
        (results.some((r) => r.observations > 0) || resultats.some((r) => r.resultats > 0))
      ) {
        try {
          stockage = await remoteStorage.flush(path.dirname(calibration.filePath), { continueOnError: true });
        } catch (err) {
          console.error('Flush Supabase après collecte Lab impossible:', err?.message || err);
          stockage = { error: err?.message || String(err) };
        }
      }
      return {
        dates: results,
        resultats,
        stockage,
        lastCollect: labStore.meta?.lastCollect || null,
        status: client.status?.() || null,
      };
    } finally {
      labRunInProgress = false;
    }
  };

  app.get('/api/lab/v2/overview', (req, res) => {
    const observations = labStore.observations || [];
    const coverage = {};
    for (const key of LAB_MARKETS) coverage[key] = observations.filter((o) => (o.markets?.[key] || []).some((s) => Number.isFinite(s.probPct))).length;
    const period = observations.map((o) => String(o.date || '').slice(0, 10)).filter(Boolean).sort();
    return sendJson(req, res, 200, {
      ok: true,
      version: sources.lab.version,
      source: sources.lab.flashscore?.status?.() || { nom: 'flashscore', active: false },
      observations: observations.length,
      couverture: coverage,
      signatures_completes: observations.filter((o) => o.signature?.complet).length,
      profils_incoherents: observations.filter((o) => o.signature?.coherent === false).length,
      resultats_verifies: observations.filter((o) => o.results?.resultVerified === true).length,
      resultats_conflicts: observations.filter((o) => o.results?.resultVerified === false).length,
      resultats_non_verifies: observations.filter((o) => o.results?.resultVerified == null).length,
      periode: period.length ? { min: period[0], max: period.at(-1) } : null,
      seuils: labOptions,
    });
  });

  app.get('/api/lab/v2/configurations', (req, res) => {
    const payload = cachedLab(`configurations:${req.query.minN || ''}:${req.query.balanced || ''}:${req.query.intensity || 'all'}:${req.query.market || 'all'}`, () => {
    // Par défaut, seules les catégories avec au moins un match enregistré
    // sont visibles : le catalogue complet des 72 signatures reste dans
    // le champ `catalogue`, mais la liste `configurations` ne contient
    // que les codes effectivement observés (n >= 1). ?minN=100 reste
    // possible pour ne garder que les signatures statistiquement établies.
    const minN = Math.max(1, Number.parseInt(String(req.query?.minN || '1'), 10) || 1);
    const balanced = ['0', '1', 'true', 'false'].includes(String(req.query?.balanced)) ? String(req.query.balanced) : null;
    const intensity = String(req.query?.intensity || 'all');
    const market = String(req.query?.market || 'all');
    const byCode = new Map();
    for (const obs of labStore.observations || []) {
      if (intensity !== 'all' && obs.intensity !== intensity) continue;
      if (market !== 'all' && !(obs.markets?.[market] || []).length) continue;
      const code = obs.signature?.code;
      if (!code) continue;
      const flags = obs.signature?.flags || {};
      if (balanced === '1' && !Object.values(flags).some(Boolean)) continue;
      if (balanced === '0' && Object.values(flags).some(Boolean)) continue;
      if (!byCode.has(code)) byCode.set(code, []);
      byCode.get(code).push(obs);
    }
    const configurations = [...byCode.entries()]
      // `minN` est un vrai filtre : on ne remonte pas les signatures dont
      // l'échantillon est trop petit pour être interprété.
      .filter(([, items]) => items.length >= minN)
      .map(([code, items]) => {
        const dates = items.map((o) => String(o.date || '').slice(0, 10)).filter(Boolean).sort();
        const played = items.filter(
          (o) =>
            Number.isFinite(o.results?.homeScore) &&
            Number.isFinite(o.results?.awayScore) &&
            o.results?.resultVerified !== false
        );
        const hits = played.filter((o) => labOutcomeFor('1x2', o.results) === (favoriteOf(o.markets?.['1x2'] || [])?.label ?? '')).length;
        const ic = wilsonInterval(hits, played.length, labOptions.wilsonZ);
        // Le ROI dépend de la configuration : ne jamais réutiliser le ROI global.
        const records = labRecords(items);
        const priorRate = (marketMetrics(records, labOptions).taux ?? 50) / 100;
        const roiParMarche = {};
        const marches = {};
        for (const key of LAB_MARKETS) {
          const rows = records.filter((r) => r.market === key);
          if (!rows.length) continue;
          const roi = simulatedRoi(rows, labOptions);
          roiParMarche[key] = roi.roiPct;
          marches[key] = { ...marketMetrics(rows, { ...labOptions, priorRate }), roi_indicatif: roi };
        }
        // Couverture des six marchés Lab de la configuration : une
        // observation « complète » au sens de la signature peut manquer
        // un marché en probabilités — on compte les deux séparément.
        const couvertureMarches = {};
        for (const key of LAB_MARKETS) {
          couvertureMarches[key] = items.filter((o) =>
            (o.markets?.[key] || []).some((s) => Number.isFinite(s.probPct))
          ).length;
        }
        const sixMarches = items.filter((o) =>
          LAB_MARKETS.every((key) => (o.markets?.[key] || []).some((s) => Number.isFinite(s.probPct)))
        ).length;
        const roiParLigue = {};
        for (const lg of new Set(items.map((o) => o.league || '?'))) {
          const leagueItems = items.filter((o) => (o.league || '?') === lg);
          roiParLigue[lg] = { ...simulatedRoi(labRecords(leagueItems), labOptions), n: leagueItems.length };
        }
        return {
          code,
          n: items.length,
          complete: items.every((o) => o.signature?.complet),
          flags: items.at(-1)?.signature?.flags || {},
          periode: dates.length ? { min: dates[0], max: dates.at(-1) } : null,
          favori_confirmations: hits,
          taux: played.length ? Math.round((hits / played.length) * 1000) / 10 : null,
          ic95: ic,
          joues: played.length,
          resultats_verifies: played.filter((o) => o.results?.resultVerified === true).length,
          roi_indicatif: simulatedRoi(records, labOptions),
          roi_par_marche: roiParMarche,
          roi_par_ligue: roiParLigue,
          marches,
          six_marches: sixMarches,
          couverture_marches: couvertureMarches,
          // Le statut se juge sur le seuil configuré, pas sur le minN de la
          // requête : ?minN=1 ne doit pas déclarer un échantillon exploitable.
          statut: played.length === 0 ? 'aucun résultat' : played.length < labOptions.minSignatureN ? 'échantillon insuffisant' : 'exploitable',
        };
      })
      .sort((a, b) => b.n - a.n);
    return {
      ok: true,
      version: sources.lab.version,
      catalogue: catalogue72(),
      configurations,
      filtres: { minN, balanced, intensity, market },
    };
    });
    return sendJson(req, res, 200, payload);
  });

  app.get('/api/lab/v2/performance', (req, res) => {
    const payload = cachedLab(`performance:${req.query.market || 'all'}:${req.query.league || 'all'}:${req.query.minN || ''}`, () => {
    const minN = Math.max(1, Number.parseInt(String(req.query?.minN || labOptions.minLeagueN), 10) || labOptions.minLeagueN);
    const records = labRecords();
    const market = String(req.query?.market || 'all');
    const league = String(req.query?.league || 'all');
    const filtered = records.filter((r) => (market === 'all' || r.market === market) && (league === 'all' || r.league === league));
    const priorRate = (marketMetrics(records, labOptions).taux ?? 50) / 100;
    const perMarket = {};
    for (const key of new Set(filtered.map((r) => r.market))) {
      const rows = filtered.filter((r) => r.market === key);
      perMarket[key] = {
        ...marketMetrics(rows, { ...labOptions, minLeagueN: minN, priorRate }),
        roi_indicatif: simulatedRoi(rows, labOptions),
      };
    }
    const perLeague = {};
    for (const name of new Set(filtered.map((r) => r.league))) {
      const rows = filtered.filter((r) => r.league === name);
      perLeague[name] = {
        ...marketMetrics(rows, { ...labOptions, minLeagueN: minN, priorRate }),
        roi_indicatif: simulatedRoi(rows, labOptions),
      };
    }
    return {
      ok: true,
      version: sources.lab.version,
      n_observations: filtered.length,
      par_marche: perMarket,
      par_ligue: perLeague,
      par_ligue_et_marche: performanceByMarketAndLeague(filtered, { ...labOptions, minLeagueN: minN }),
      roi_indicatif: simulatedRoi(filtered, labOptions),
      avertissement: 'Performance = qualité de lecture du marché, pas un rendement de pari. ROI indicatif uniquement.',
    };
    });
    return sendJson(req, res, 200, payload);
  });

  app.get('/api/lab/v2/convergences', (req, res) => {
    const payload = cachedLab('convergences', () => {
    const items = (labStore.observations || []).filter((o) => (o.concordance?.convergences || 0) > 0);
    return {
      ok: true,
      total: items.length,
      items: items.slice(0, 100).map((o) => ({
        fixtureId: o.fixtureId, home: o.home, away: o.away, league: o.league, date: o.date,
        code: o.signature?.code || null, ...o.concordance,
      })),
    };
    });
    return sendJson(req, res, 200, payload);
  });

  app.get('/api/lab/v2/contradictions', (req, res) => {
    const payload = cachedLab('contradictions', () => {
    const items = (labStore.observations || []).filter((o) => (o.concordance?.contradictions || 0) > 0 || o.signature?.coherent === false);
    return {
      ok: true,
      total: items.length,
      items: items.slice(0, 100).map((o) => ({
        fixtureId: o.fixtureId, home: o.home, away: o.away, league: o.league, date: o.date,
        code: o.signature?.code || null,
        contradictions: o.concordance?.contradictions || 0, profil_incoherent: o.signature?.coherent === false,
      })),
    };
    });
    return sendJson(req, res, 200, payload);
  });

  app.get('/api/lab/v2/movements', (req, res) => {
    const payload = cachedLab('movements', () => {
    const items = [];
    for (const o of labStore.observations || []) {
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
        });
      }
    }
    return { ok: true, total: items.length, items: items.slice(0, 100) };
    });
    return sendJson(req, res, 200, payload);
  });

  app.get('/api/lab/v2/patterns', (req, res) => {
    const payload = cachedLab('patterns', () => {
    const records = labRecords();
    // Le taux de référence et son effectif doivent venir du MÊME ensemble :
    // précédemment le taux était calculé sur 1X2 seul mais le dénominateur
    // comptait les six marchés, ce qui divisait la variance par ~6 et
    // fabriquait de la significativité. `null` si pas assez de données : rien inventé.
    const base = records.filter((r) => r.market === '1x2');
    const globalRate = marketMetrics(base, { ...labOptions, minLeagueN: labOptions.minSignatureN }).taux ?? null;
    const byCode = new Map();
    for (const o of labStore.observations || []) {
      if (!o.signature?.code) continue;
      if (!byCode.has(o.signature.code)) byCode.set(o.signature.code, []);
      byCode.get(o.signature.code).push(o);
    }
    const baseHits = base.filter((r) => r.outcome === r.favoriteLabel).length;
    const candidates = [...byCode.entries()]
      .filter(
        ([, items]) =>
          items.filter(
            (o) =>
              Number.isFinite(o.results?.homeScore) &&
              Number.isFinite(o.results?.awayScore) &&
              o.results?.resultVerified !== false
          ).length >= labOptions.minSignatureN
      )
      .map(([code, items]) => {
        const played = items.filter(
          (o) =>
            Number.isFinite(o.results?.homeScore) &&
            Number.isFinite(o.results?.awayScore) &&
            o.results?.resultVerified !== false
        );
        const hits = played.filter((o) => labOutcomeFor('1x2', o.results) === (favoriteOf(o.markets?.['1x2'] || [])?.label ?? '')).length;
        // Comparaison au RESTE de la base (le motif en fait partie) :
        // comparer au global complet mélangerait des échantillons non indépendants.
        const p = twoProportionPValue(hits, played.length, baseHits - hits, base.length - played.length);
        return { code, n: played.length, hits, taux: played.length ? Math.round((hits / played.length) * 1000) / 10 : null, p };
      });
    const fdr = fdrAdjust(candidates.map((c) => c.p));
    candidates.forEach((c, i) => {
      c.qValue = fdr.qValues[i];
      c.significant = Number.isFinite(c.qValue) && c.qValue < 0.05;
    });
    return {
      ok: true,
      version: sources.lab.version,
      testsExplored: fdr.testsExplored,
      referenceTauxPct: globalRate,
      avertissement: 'Comparaisons multiples : correction FDR appliquée. Aucun motif n’est déclaré gagnant sans validation hors échantillon.',
      // nulls last : un motif sans q-value n’est pas significatif et ne remonte pas.
      motifs: candidates.sort((a, b) => (a.qValue == null) - (b.qValue == null) || a.qValue - b.qValue).slice(0, 50),
    };
    });
    return sendJson(req, res, 200, payload);
  });

  app.get('/api/lab/v2/compare', (req, res) => {
    const payload = cachedLab(`compare:${req.query.codes || ''}`, () => {
    const codes = String(req.query?.codes || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6);
    const byCode = new Map();
    for (const o of labStore.observations || []) {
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
    return { ok: true, version: sources.lab.version, comparaison: result };
    });
    return sendJson(req, res, 200, payload);
  });

  // Lecture paginée des observations : route en lecture seule, aucun score n'est
  // recalculé ni inventé (les scores viennent exclusivement des observations).
  app.get('/api/lab/v2/matches', (req, res) => {
    const payload = cachedLab(`matches:${req.query.tri || ''}:${req.query.date || 'all'}:${req.query.league || 'all'}:${req.query.source || 'flashscore'}:${req.query.limit || ''}:${req.query.offset || ''}`, () => {
    const tri = String(req.query?.tri) === 'date-asc' ? 'date-asc' : 'date-desc';
    const dateFilter = String(req.query?.date || 'all');
    const leagueFilter = String(req.query?.league || 'all');
    // Les observations historiques d'avant la migration ont une autre source
    // (`therundown`) et des signatures partielles : on ne les affiche que sur
    // demande explicite pour ne pas mélanger deux jeux de données.
    const sourceFilter = String(req.query?.source || 'flashscore');
    const parsedLimit = Number.parseInt(String(req.query?.limit), 10);
    const limit = Number.isFinite(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 200;
    const parsedOffset = Number.parseInt(String(req.query?.offset), 10);
    const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

    const filtered = (labStore.observations || []).filter((o) => {
      if (dateFilter !== 'all' && String(o.date || '').slice(0, 10) !== dateFilter) return false;
      if (leagueFilter !== 'all' && (o.league || '?') !== leagueFilter) return false;
      if (sourceFilter !== 'all' && (o.source || 'flashscore') !== sourceFilter) return false;
      return true;
    });

    const sign = tri === 'date-asc' ? 1 : -1;
    const compare = (a, b) => (a < b ? -sign : a > b ? sign : 0);
    const sorted = [...filtered].sort((a, b) => {
      const byDate = compare(String(a.date || '').slice(0, 10), String(b.date || '').slice(0, 10));
      if (byDate !== 0) return byDate;
      return compare(String(a.fixtureId ?? ''), String(b.fixtureId ?? ''));
    });

    const dates = [...new Set(filtered.map((o) => String(o.date || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))]
      .sort()
      .reverse();
    const leagues = [...new Set(filtered.map((o) => o.league || '?'))].sort((a, b) => a.localeCompare(b, 'fr'));
    const sourceNames = [...new Set((labStore.observations || []).map((o) => o.source || 'flashscore'))].sort();

    const matchs = sorted.slice(offset, offset + limit).map((o) => {
      const r = o.results || {};
      return {
        fixtureId: String(o.fixtureId ?? ''),
        date: String(o.date || '').slice(0, 10),
        league: o.league || '?',
        home: o.home || null,
        away: o.away || null,
        score: Number.isFinite(r.homeScore) && Number.isFinite(r.awayScore) ? `${r.homeScore}-${r.awayScore}` : null,
        miTemps: Number.isFinite(r.homeHt) && Number.isFinite(r.awayHt) ? `${r.homeHt}-${r.awayHt}` : null,
        verified: r.resultVerified ?? null,
        favori: (() => { const f = favoriteOf(o.markets?.['1x2'] || []); return f ? { label: f.label, probPct: f.probPct } : null; })(),
        signature: o.signature?.code || null,
        complet: Boolean(o.signature?.complet),
        intensity: o.intensity || null,
        marches: LAB_MARKETS.filter((key) => (o.markets?.[key] || []).some((s) => Number.isFinite(s?.probPct))).length,
        source: o.source || 'flashscore',
        capturedAt: o.capturedAt || null,
      };
    });

    return {
      ok: true,
      version: sources.lab.version,
      total: filtered.length,
      dates,
      leagues,
      sources: sourceNames,
      source: sourceFilter,
      matchs,
    };
    });
    return sendJson(req, res, 200, payload);
  });

  // Collecte Flashscore : source unique du Lab v2.
  app.post('/api/lab/v2/collect-flashscore', requireAdmin, async (req, res) => {
    const date = String(req.body?.date || req.query?.date || '').slice(0, 10);
    if (!validIsoDate(date)) return sendError(req, res, 400, 'Date invalide (YYYY-MM-DD).');
    if (!sources.lab.flashscore?.enabled) {
      return sendError(req, res, 503, 'Flashscore désactivé (FLASHSCORE_ENABLED=0).');
    }
    if (labRunInProgress) return sendError(req, res, 409, 'Collecte déjà en cours.');
    labRunInProgress = true;
    try {
      // Même cadence que le cron : un lot par appel, avec reprise sur le
      // curseur enregistré. Une collecte manuelle ne bloque plus le process
      // pendant 20–40 min et ne repart pas de zéro après un lot partiel.
      const { report, built, merged, verification } = await collectLabDate(date, {
        offset: labOffsetFor(date),
        limit: labBatchSize(),
      });
      // Sur Render (sans disque persistant), sans flush immédiat les données
      // seraient perdues à côté d'un redémarrage avant le prochain cron.
      let stockage = null;
      if (remoteStorage.enabled) {
        try {
          stockage = await remoteStorage.flush(path.dirname(calibration.filePath), { continueOnError: true });
        } catch (err) {
          console.error('Flush Supabase après collecte Lab impossible:', err?.message || err);
          stockage = { error: err?.message || String(err) };
        }
      }
      return sendJson(req, res, 200, {
        ok: true,
        source: 'flashscore',
        date,
        evenements: report.events,
        observations: built.length,
        ignores: report.skipped,
        cotes_echouees: report.noOdds || 0,
        resultVerification: verification,
        total: merged.length,
        appels: report.calls,
        matchs: report.total ?? null,
        suite: report.complete === false ? report.nextOffset : null,
        termine: report.complete !== false,
        warnings: report.warnings,
        blocked: report.blocked,
        stockage,
      });
    } catch (err) {
      console.error('Collecte Flashscore impossible:', err?.message || err);
      return sendError(req, res, 502, err?.message || 'Collecte impossible.');
    } finally {
      labRunInProgress = false;
    }
  });

  /* ---- ASSETS STATIQUES & SPA ---- */
  // Mini App : pas d'indexation. On autorise l'iframe de Telegram Web dans la
  // CSP (X-Frame-Options ne sait pas exprimer une liste d'origines).
  const htmlHeaders = (res) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    // `default-src 'self'` couvre les directives absentes ; la mini-app charge
    // ses modules depuis la même origine. Telegram Web est autorisé à intégrer.
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://telegram.org https://*.telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"
    );
  };

  // Pages publiques factuelles : À propos, Contact, Confidentialité, CGU.
  // Le HTML est généré par le module site/legal.js pour partager l'en-tête.
  app.get(['/about', '/contact', '/privacy', '/terms'], (req, res) => {
    const slug = req.path.replace(/^\//, '');
    if (!LEGAL_PAGES.includes(slug)) return sendError(req, res, 404, 'Page introuvable.');
    htmlHeaders(res);
    res.setHeader('Cache-Control', IS_PROD ? 'public, max-age=300' : 'no-cache');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(renderLegalPage(slug, publicBaseUrl));
  });

  app.get('/.well-known/security.txt', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', IS_PROD ? 'public, max-age=3600' : 'no-cache');
    return res.status(200).send(
      [
        `Contact: https://t.me/truvaluebot`,
        'Expires: 2027-11-30T00:00:00.000Z',
        'Preferred-Languages: fr',
        `Canonical: ${publicBaseUrl}/.well-known/security.txt`,
        '',
      ].join('\n')
    );
  });

  app.get('/AGENTS.md', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', IS_PROD ? 'public, max-age=3600' : 'no-cache');
    return res.status(200).send(
      [
        '# Truevalue',
        '',
        'Mini App Telegram privée, non indexée. Pour comprendre l’outil et les règles d’audit, voir /llms.txt et /about.',
        '',
      ].join('\n')
    );
  });

  app.get('/llms.txt', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', IS_PROD ? 'public, max-age=3600' : 'no-cache');
    return res.status(200).send(
      [
        '# Truevalue',
        '',
        '> Outil d’analyse statistique des probabilités de marchés football, sous forme de Mini App Telegram. Site privé, non indexé, 18+, aucun gain garanti.',
        '',
        '## Pages publiques',
        `- [À propos](${publicBaseUrl}/about) : fonctionnement et sources de l’outil.`,
        `- [Contact](${publicBaseUrl}/contact) : contact via le bot Telegram.`,
        `- [Confidentialité](${publicBaseUrl}/privacy) : données stockées localement et traitement des sessions.`,
        `- [CGU](${publicBaseUrl}/terms) : conditions d’utilisation et avertissements.`,
        '',
      ].join('\n')
    );
  });

  app.get('/favicon.ico', (_req, res) => {
    res.status(204).end();
  });

  for (const [route, file, contentType] of [
    ['/favicon.svg', 'favicon.svg', 'image/svg+xml; charset=utf-8'],
    ['/og-image.svg', 'og-image.svg', 'image/svg+xml; charset=utf-8'],
    ['/og-image.png', 'og-image.png', 'image/png'],
  ]) {
    app.get(route, (req, res) =>
      sendAsset(req, res, contentType, getStaticAsset(path.join(SITE_DIR, file)))
    );
  }

  app.get(['/', '/index.html'], (req, res) => {
    htmlHeaders(res);
    return sendAsset(req, res, 'text/html; charset=utf-8', getStaticAsset(path.join(SITE_DIR, 'index.html')));
  });

  // En production on sert les assets minifiés générés par `npm run build:assets`
  // (les sources restent lisibles et servies en développement/tests).
  const prodAsset = (source, minified) =>
    IS_PROD && fs.existsSync(path.join(SITE_DIR, minified)) ? minified : source;

  app.get('/app.js', (req, res) => {
    const file = prodAsset('app.js', 'app.min.js');
    return sendAsset(req, res, 'application/javascript; charset=utf-8', getStaticAsset(path.join(SITE_DIR, file)));
  });

  app.get('/style.css', (req, res) => {
    const file = prodAsset('style.css', 'style.min.css');
    return sendAsset(req, res, 'text/css; charset=utf-8', getStaticAsset(path.join(SITE_DIR, file)));
  });

  const serveJsModule = (dir, file, req, res) => {
    const name = String(file || '');
    if (!/^[a-z0-9_-]+\.js$/i.test(name)) return sendError(req, res, 404, 'Module introuvable.');
    const resolved = path.resolve(dir, name);
    if (!resolved.startsWith(dir + path.sep) || !fs.existsSync(resolved)) {
      return sendError(req, res, 404, 'Module introuvable.');
    }
    return sendAsset(req, res, 'application/javascript; charset=utf-8', getStaticAsset(resolved));
  };

  app.get('/modules/:file', (req, res) => serveJsModule(MODULES_DIR, req.params.file, req, res));
  app.get('/modules/views/:file', (req, res) => serveJsModule(path.join(MODULES_DIR, 'views'), req.params.file, req, res));
  app.get('/modules/ui/:file', (req, res) => serveJsModule(path.join(MODULES_DIR, 'ui'), req.params.file, req, res));

  /* ---- INTERFACE HISTORIQUE /legacy (derrière ADMIN_PASSCODE) ---- */
  const requireLegacyAccess = (req, res, next) => {
    if (req.auth?.isAdmin) return next();
    const header = String(req.headers?.authorization || '');
    if (header.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
        const sep = decoded.indexOf(':');
        const passcode = sep >= 0 ? decoded.slice(sep + 1) : '';
        if (cfg.adminPasscode && verifyEnvPasscode(passcode, cfg.adminPasscode)) return next();
        const stored = calibration.getSetting?.('admin_passcode_hash');
        if (stored && verifyPasscodeHash(passcode, stored)) return next();
      } catch {
        // Identifiants invalides : on refuse ci-dessous.
      }
    }
    res.setHeader('WWW-Authenticate', 'Basic realm="Truevalue Legacy", charset="UTF-8"');
    return sendError(req, res, 401, 'Accès legacy réservé à l’administrateur.');
  };

  app.get(['/legacy', '/legacy/'], requireLegacyAccess, (req, res) =>
    sendAsset(req, res, 'text/html; charset=utf-8', getStaticAsset(path.join(LEGACY_DIR, 'index.html')))
  );
  app.get('/legacy/index.html', requireLegacyAccess, (req, res) =>
    sendAsset(req, res, 'text/html; charset=utf-8', getStaticAsset(path.join(LEGACY_DIR, 'index.html')))
  );
  app.get('/legacy/app.js', requireLegacyAccess, (req, res) =>
    sendAsset(req, res, 'application/javascript; charset=utf-8', getStaticAsset(path.join(LEGACY_DIR, 'app.js')))
  );
  app.get('/legacy/style.css', requireLegacyAccess, (req, res) =>
    sendAsset(req, res, 'text/css; charset=utf-8', getStaticAsset(path.join(LEGACY_DIR, 'style.css')))
  );
  app.get('/legacy/modules/:file', requireLegacyAccess, (req, res) =>
    serveJsModule(path.join(LEGACY_DIR, 'modules'), req.params.file, req, res)
  );

  app.use((req, res) => {
    return sendError(req, res, 404, 'Route inconnue.');
  });

  app.use((err, req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return sendError(req, res, 400, 'Corps JSON invalide.');
    }
    console.error('Erreur serveur non gérée:', err);
    return sendError(req, res, 500, 'Erreur interne du serveur.');
  });

  return app;
}

export async function startServer(
  cfgOrSources = null,
  { host = '0.0.0.0', port = null } = {}
) {
  const sources =
    cfgOrSources && cfgOrSources.scraper && cfgOrSources.polymarket
      ? cfgOrSources
      : createSources(cfgOrSources || loadConfig());
  if (IS_PROD && !sources.cfg?.adminPasscode) {
    throw new Error('ADMIN_PASSCODE doit être défini pour démarrer en production.');
  }
  if (IS_PROD) {
    // Fail-fast : en production, une variable manquante ne doit pas produire
    // un service dégradé silencieux (stockage local éphémère, sessions
    // régénérées à chaque boot, cron inopérant). Mieux vaut échouer au
    // démarrage, avec un message actionnable, que perdre des données.
    const cfgProd = sources.cfg || {};
    const sessionSecret = String(cfgProd.sessionSecret || process.env.SESSION_SECRET || '').trim();
    if (sessionSecret.length < 16) {
      throw new Error('SESSION_SECRET (>= 16 caractères) doit être défini pour démarrer en production.');
    }
    if (cfgProd.storageBackend === 'supabase') {
      const check = createSupabaseStorage({ cfg: cfgProd });
      if (!check.enabled) {
        throw new Error(`STORAGE_BACKEND=supabase mais configuration incomplète : ${check.missing.join(', ')}`);
      }
    }
    if (cfgProd.syncMode === 'external' && !cfgProd.cronSecret) {
      throw new Error('CRON_SECRET doit être défini quand SYNC_MODE=external en production.');
    }
  }

  // Render gratuit : pas de disque persistant. On hydrate depuis Supabase
  // avant de construire les stores, puis on-force le mode JSON.
  if (sources.cfg?.storageBackend === 'supabase') {
    const remoteStorage = createSupabaseStorage({ cfg: sources.cfg });
    sources.remoteStorage = remoteStorage;
    if (remoteStorage.enabled) {
      const dataDir = path.dirname(sources.calibration.filePath);
      try {
        const hydrated = await remoteStorage.hydrate(dataDir);
        console.log(`Supabase : ${hydrated.loaded.length} fichier(s) hydraté(s).`);
        sources.calibration = new CalibrationStore(path.join(dataDir, 'observations.json'), {
          forceJson: true,
        });
        sources.gapStore = new GapSnapshotsStore({
          db: null,
          filePath: path.join(dataDir, 'gap_snapshots.json'),
          reportError: (ok, operation, err) => sources.calibration._recordPersistence?.(ok, operation, err),
        });
        // Les fichiers Lab sont relus au moment de createApp (voir sources.labStore).
      } catch (err) {
        // Hydratation impossible (réseau, timeout) : on démarre sur l'état
        // local mais on NE poussera rien vers Supabase — sans hydratation,
        // un flush écraserait l'historique distant avec un état vide.
        // /api/ready passera en 503 tant que le stockage est désactivé ainsi.
        console.error(`Supabase : hydratation impossible (${err?.message || err}) — démarrage en local, flush distant désactivé.`);
        remoteStorage.enabled = false;
      }
    } else {
      console.warn(`Supabase inactif — variables manquantes : ${remoteStorage.missing.join(', ')}`);
    }
  }

  const app = createApp(sources);
  const listenPort = port ?? sources.cfg?.port ?? 3000;

  return new Promise((resolve, reject) => {
    const server = app.listen(listenPort, host, () => {
      const intervalSecs =
        sources.cfg?.syncMode === 'external' ? 0 : Number(sources.cfg?.syncIntervalSecs ?? 0);
      let syncTimer = null;
      if (Number.isFinite(intervalSecs) && intervalSecs > 0) {
        let bgSyncRunning = false;
        const runBackgroundSync = async () => {
          if (bgSyncRunning) return;
          bgSyncRunning = true;
          try {
            const [cmpResult, sigResult] = await Promise.all([
              buildComparison({
                scraper: sources.scraper,
                polymarket: sources.polymarket,
                force: false,
                maxFixtures: 28,
              }),
              buildSignals({
                scraper: sources.scraper,
                polymarket: sources.polymarket,
                force: false,
                maxPmLookup: 28,
              }),
            ]);
            if (cmpResult.rows.length > 0) {
              recordGapSnapshots(sources, cmpResult.rows);
              sources.calibration.recordFromComparison(cmpResult.rows);
            }
            if (Array.isArray(sigResult.all_signals) && sigResult.all_signals.length > 0) {
              sources.calibration.recordFromSignals(sigResult);
            }
            await sources.runAlertTick?.();
            await sources.calibration.settle({
              espn: sources.espn,
              sportscore: sources.sportscore,
              cfg: sources.cfg,
            });
            try {
              await sources.liveData?.refresh();
            } catch (err) {
              console.warn('Rafraîchissement cache API impossible :', err?.message || err);
            }
            if (sources.remoteStorage?.enabled) {
              await sources.remoteStorage.flush(path.dirname(sources.calibration.filePath), { continueOnError: true });
            }
          } catch (err) {
            console.error('Erreur synchronisation automatique:', err);
          } finally {
            bgSyncRunning = false;
          }
        };
        syncTimer = setInterval(runBackgroundSync, intervalSecs * 1000);
        syncTimer.unref();
      }

      server.on('close', () => {
        if (syncTimer) {
          clearInterval(syncTimer);
          syncTimer = null;
        }
      });

      resolve({ app, server, sources });
    });
    server.on('error', reject);
  });
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const cfg = loadConfig();
  const sources = createSources(cfg);
  console.log(`Truevalue — port ${cfg.port} (Arbworld, Polymarket, ESPN, SportScore)`);
  startServer(sources, { host: '0.0.0.0', port: cfg.port })
    .then(({ server }) => {
      const shutdown = () => {
        server.close(() => {
          sources.calibration.close();
          process.exit(0);
        });
        setTimeout(() => process.exit(0), 5000).unref();
      };
      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
    })
    .catch((err) => {
      console.error(`Serveur arrêté : ${err.message || err}`);
      process.exit(1);
    });
}
