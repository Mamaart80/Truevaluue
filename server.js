// Serveur HTTP Express : API JSON, authentification Telegram/Admin, facturation Stars,
// calibration SQLite et interface WebApp (/site).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import express from 'express';

import { createFlashscoreClient } from './src/flashscore.js';
import { detectSchemas } from './src/detecteur.js';
import {
  balancedFlag,
  catalogue72,
  classifyConfiguration,
  configurationVersion,
  dedupeObservations,
  favoriteBand,
  favoriteOf,
  hoursBeforeKickoff,
  kickoffFromDate,
  fdrAdjust,
  goalsProfile,
  marketMetrics,
  matchPhase,
  normalizeOdds,
  optionsWith,
  performanceByMarketAndLeague,
  projectConfigurationsForApp,
  projectPerformanceForApp,
  rankSides,
  simulatedRoi,
  twoProportionPValue,
  variationFromSnapshots,
  weeklySeriesFromOutcomes,
  wilsonInterval,
} from './src/observatoire.js';
import {
  extractBearerToken,
  hashPasscode,
  signSessionToken,
  verifyEnvPasscode,
  verifyPasscodeHash,
  verifySessionToken,
  verifyTelegramInitData,
} from './src/auth.js';
import { CalibrationStore } from './src/calibration.js';
import { delayedMeta, isPubliclyVisible } from './src/publicDelay.js';
import { createSupabaseStorage } from './src/supabaseStorage.js';
import { summarizeOdds } from './src/odds.js';
import { buildProPlans, loadConfig, proPlanById } from './src/config.js';
import { createRateLimiter } from './src/rateLimit.js';
import { LEGAL_PAGES, renderLegalPage } from './site/legal.js';

import { TelegramAlerts, aggregateAlertStats } from './src/telegramAlerts.js';
import { bumpUsageSetting, publicUsageSummary, USAGE_COUNTERS_KEY } from './src/usageCounters.js';
import { evaluateCollectionHealth, revertUndeliveredAlert } from './src/collectionHealth.js';
import {
  PRO_GRACE_MS,
  buildCryptoPlans,
  cryptoPlanById,
  createNowPaymentsInvoice,
  evaluateIpnPayload,
  nextExpiryAfterCredit,
  parseOrderId,
  verifyIpnSignature,
} from './src/nowpayments.js';
import { sendDueExpiryReminders } from './src/expiryReminders.js';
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
} from './src/promo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_DIR = path.join(__dirname, 'site');
const MODULES_DIR = path.join(SITE_DIR, 'modules');
const GZIP_JSON_MIN_BYTES = 1024;
const IS_PROD = process.env.NODE_ENV === 'production';
// Mini App Telegram : pas d'indexation, et URL publique stable pour les
// balises canoniques/OG et les fichiers de découverte. Surchargeable via
// PUBLIC_BASE_URL (dashboard Render) si le domaine change.
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || 'https://truevalue.ratdepromo80.workers.dev').replace(/\/+$/, '');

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
  res.setHeader('Cache-Control', IS_PROD ? 'public, max-age=300' : 'public, max-age=0, must-revalidate');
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
    calibration: new CalibrationStore(path.join(dataDir, 'observations.json'), {
      forceJson: cfg.storageBackend === 'supabase',
    }),
  };
}

export function createApp(sourcesOrCfg = null) {
  const sources =
    sourcesOrCfg && sourcesOrCfg.cfg ? sourcesOrCfg : createSources(sourcesOrCfg || loadConfig());

  const { cfg } = sources;
  const calibration =
    sources.calibration ||
    new CalibrationStore(
      path.resolve(process.cwd(), cfg.dataDir || 'data', 'observations.json')
    );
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
  // Une seule observation par match et par jour (fixtureId|date) : les
  // doublons historiques ne doivent pas peser dans les taux ni les listes.
  labStore.observations = dedupeObservations(labStore.observations || []);
  // Version des données Lab, incrémentée à chaque persistance : sert de
  // partie de l'empreinte du cache de dérivation (voir labFingerprint).
  let labDataVersion = 0;
  // Empêche deux collectes simultanées (cron + route admin) : le débit est
  // volontairement faible pour ne pas faire bannir l'IP par Flashscore.
  let labRunInProgress = false;
  // Nombre maximal de snapshots conservés par côté et par match (voir collectLabDate).
  const MAX_SNAPSHOTS_PER_SIDE = 50;
  const storedOddsHash = (() => { try { return calibration.getSetting('flashscore_odds_hash'); } catch { return null; } })();
  const storedFsign = (() => { try { return calibration.getSetting('flashscore_fsign'); } catch { return null; } })();
  const storedOddsUrl = (() => { try { return calibration.getSetting('flashscore_odds_url'); } catch { return null; } })();
  const labCfg = {
    ...cfg,
    flashscoreDiscoveredHash: storedOddsHash || undefined,
    flashscoreDiscoveredFsign: storedFsign || undefined,
    flashscoreDiscoveredOddsUrl: storedOddsUrl || undefined,
    onOddsHashDiscovered: (hash) => { try { calibration.setSetting('flashscore_odds_hash', hash); } catch { /* best-effort */ } },
    onFsignDiscovered: (sign) => { try { calibration.setSetting('flashscore_fsign', sign); } catch { /* best-effort */ } },
    onOddsUrlDiscovered: (url) => { try { calibration.setSetting('flashscore_odds_url', url); } catch { /* best-effort */ } },
  };
  sources.lab = sources.lab || {
    flashscore: createFlashscoreClient({ cfg: labCfg }),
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
      "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https:; connect-src 'self' https://fonts.googleapis.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none';"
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
  // Alertes Telegram : mêmes réglages et abonnements que le reste de l'application.
  const alerts = sources.alerts || new TelegramAlerts({ cfg, calibration });
  sources.alerts = alerts;
  // Codes promo + affiliation : service sur les réglages du magasin
  // (CalibrationStore ici, MiniSettings côté Worker — même interface).
  const promo = sources.promo || createPromoService(calibration);
  sources.promo = promo;
  // Flush immédiat vers Supabase après toute mutation d'état facturée
  // (paiements, promo, affiliation) : sans lui, l'écriture reste locale
  // à l'instance et peut disparaître (même garde-fou que le webhook).
  const flushBillingState = async () => {
    if (!remoteStorage.enabled) return;
    try {
      await remoteStorage.flush(path.dirname(calibration.filePath), { continueOnError: true });
    } catch (err) {
      console.error('Flush Supabase après opération de facturation impossible:', err?.message || err);
    }
  };

  // Déclenchement des alertes après chaque synchronisation (5.1), sans jamais
  // exposer de promesse de gain. Sans bot token ou sans abonné, aucun appel réseau.
  const runAlertTick = async () => {
    try {
      const labResult = await alerts.evaluateLabAndSend({ observations: labStore.observations, stats: aggregateAlertStats(labStore.observations || []) });
      if (labResult.envoyees > 0) bumpUsageSetting(calibration, 'alert_sent', { by: labResult.envoyees });
      return { envoyees: labResult.envoyees || 0, observatoire: labResult };
    } catch (err) {
      console.error('Tick alertes Observatoire impossible:', err?.message || err);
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
    // Santé de la collecte : alerte admin une fois par épisode (blocage,
    // panne durable ≥ 2 h, désactivation), rétablissement notifié aussi.
    // Sans TELEGRAM_ADMIN_CHAT_ID, notifyAdmin ne fait aucun envoi réseau.
    try {
      const labStatus = lab?.status || sources.lab.flashscore?.status?.() || null;
      const labDates = Array.isArray(lab?.dates) ? lab.dates : [];
      const labResultats = Array.isArray(lab?.resultats) ? lab.resultats : [];
      const runSuccess = labDates.some((r) => (r.observations > 0) || (r.resultats > 0) || (r.evenements > 0 && (r.cotes_echouees || 0) < r.evenements))
        || labResultats.some((r) => r.resultats > 0);
      let healthState = {};
      try { healthState = JSON.parse(calibration.getSetting('collection_health_state') || '{}'); } catch { healthState = {}; }
      const health = evaluateCollectionHealth({
        status: labStatus,
        run: {
          attempted: labDates.length > 0 || Boolean(lab?.error),
          success: runSuccess,
          disabled: Boolean(lab?.skipped),
        },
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
      calibration.setSetting('collection_health_state', JSON.stringify(healthState2));
    } catch (err) {
      console.error('[collecte] évaluation de santé impossible:', err?.message || err);
    }
    const alertes = await runAlertTick();
    // Rappels d'échéance Pro (J-3/J-1/grâce) : seulement quand l'accès
    // est réellement conditionné au paiement, sinon bruit sans objet.
    let rappelsExpiration = null;
    try {
      if (cfg.paymentsEnabled) {
        rappelsExpiration = await sendDueExpiryReminders({
          subscriptions: calibration.listSubscriptions?.() || [],
          getMarker: (key) => calibration.getSetting(key),
          claimMarker: (key, value) => calibration.claimSettingOnce(key, value),
          sendToUser: (uid, text) => alerts.sendMessageToUser(uid, text),
        });
      }
    } catch (err) {
      console.error('Rappels d’échéance impossibles:', err?.message || err);
    }
    const stockage = await remoteStorage.flush(path.dirname(calibration.filePath), { continueOnError: true });
    return {
      alertes,
      rappelsExpiration,
      lab,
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
  // Bucket sensible : POST uniquement (parité Worker). Les lectures
  // (statut auth, observatoire) saturaient le plafond en navigation
  // normale et renvoyaient 429 sur le login admin.
  app.use(
    ['/api/auth', '/api/billing/checkout', '/api/billing/crypto/checkout', '/api/billing/promo', '/api/billing/affiliate', '/api/v2', '/api/observatoire', '/api/cron/sync'],
    (req, res, next) => (req.method === 'GET' ? next() : sensitiveLimiter(req, res, next))
  );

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

  // Accès public aux données Observatoire : quand les paiements sont
  // actifs, un visiteur non-Pro non-admin voit les données retardées de
  // 48 h (filtre appliqué dans chaque lecture). Les abonnés Pro et l'admin
  // lisent le temps réel. PAYMENTS_ENABLED=0 : aucun filtrage.
  const isDelayedRequest = (req) => Boolean(cfg.paymentsEnabled && !req.auth?.isPro && !req.auth?.isAdmin);
  const scopeKey = (req) => (isDelayedRequest(req) ? 'delayed' : 'full');
  const visibleObservations = (req, now = Date.now()) => {
    const list = dedupeObservations(labStore?.observations || []);
    return isDelayedRequest(req) ? list.filter((o) => isPubliclyVisible(o, now)) : list;
  };
  const withDelayMeta = (req, payload, now = Date.now(), extra = {}) => (
    isDelayedRequest(req) ? { ...payload, retard: delayedMeta(now, extra) } : payload
  );

  function isAdminConfigured() {
    return Boolean(cfg.adminPasscode) || Boolean(calibration.getSetting('admin_passcode_hash'));
  }

  function isAdminClaimed() {
    return Boolean(calibration.getSetting('admin_passcode_hash'));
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
      subscription_plan: sub?.plan || null,
      admin_configured: isAdminConfigured(),
      admin_claimed: isAdminClaimed(),
      billing_configured: paymentsEnabled ? Boolean(cfg.telegramBotToken) : false,
      pro_price_stars: buildProPlans(cfg).find((p) => p.id === 'monthly').priceStars,
      pro_plans: buildProPlans(cfg),
      nowpayments_enabled: Boolean(cfg.nowPaymentsEnabled),
      crypto_plans: buildCryptoPlans(cfg),
      usage: publicUsageSummary(calibration.getSetting(USAGE_COUNTERS_KEY)),
      subscription_grace_until:
        sub?.expires_at && Number.isFinite(Date.parse(sub.expires_at))
          ? new Date(Date.parse(sub.expires_at) + PRO_GRACE_MS).toISOString()
          : null,
      affiliate_code: affiliateCodeForUserId(req.auth.telegramUserId),
      affiliate_start_param: affiliateStartParam(req.auth.telegramUserId),
    });
  });

  app.post('/api/auth/telegram', async (req, res) => {
    const initData = req.body?.initData;
    const verified = verifyTelegramInitData(initData, cfg.telegramBotToken);
    if (!verified.ok) {
      return sendError(req, res, 401, verified.error);
    }
    // Attribution affiliée par lien bot (?start=aff_…) : premier
    // rattachement gagne, jamais bloquant pour l'authentification.
    try {
      const affId = affiliateIdFromStartParam(verified.startParam);
      if (affId) {
        const attr = promo.recordAttribution(String(verified.user.id), affId);
        if (attr.attributed) await flushBillingState();
      }
    } catch { /* best effort */ }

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
    bumpUsageSetting(calibration, 'auth_ok');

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
        subscription_plan: sub?.plan || null,
        pro_price_stars: buildProPlans(cfg).find((p) => p.id === 'monthly').priceStars,
        pro_plans: buildProPlans(cfg),
        nowpayments_enabled: Boolean(cfg.nowPaymentsEnabled),
        crypto_plans: buildCryptoPlans(cfg),
        usage: publicUsageSummary(calibration.getSetting(USAGE_COUNTERS_KEY)),
        subscription_grace_until:
          sub?.expires_at && Number.isFinite(Date.parse(sub.expires_at))
            ? new Date(Date.parse(sub.expires_at) + PRO_GRACE_MS).toISOString()
            : null,
        affiliate_code: affiliateCodeForUserId(verified.user.id),
        affiliate_start_param: affiliateStartParam(verified.user.id),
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

    const requestedPlan = req.body?.plan;
    const plan = !requestedPlan ? proPlanById(cfg, 'monthly') : proPlanById(cfg, requestedPlan);
    if (!plan) {
      return sendError(req, res, 400, 'Formule d’abonnement inconnue.');
    }
    // Code promo éventuel : réduction en % uniquement au paiement
    // (les jours gratuits s'échangent via /billing/promo/redeem).
    let promoRecord = null;
    const promoInput = normalizePromoCode(req.body?.promoCode);
    if (req.body?.promoCode && !promoInput) {
      return sendError(req, res, 400, promoReasonMessage('code_invalide'));
    }
    if (promoInput) {
      const pv = promo.validateForUser(promoInput, req.auth.telegramUserId);
      if (!pv.ok) return sendError(req, res, 400, promoReasonMessage(pv.reason));
      if (pv.code.type !== 'percent') return sendError(req, res, 400, promoReasonMessage('code_non_reduction'));
      promoRecord = pv.code;
    }
    const amountStars = promoRecord ? discountedStars(plan.priceStars, promoRecord.value) : plan.priceStars;
    const invoicePayload = JSON.stringify({
      telegramUserId: req.auth.telegramUserId,
      plan: plan.id,
      nonce: crypto.randomUUID(),
      ...(promoRecord ? { promoCode: promoRecord.code } : {}),
    });

    try {
      const tgResp = await fetch(
        `https://api.telegram.org/bot${cfg.telegramBotToken}/createInvoiceLink`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `Truevalue Pro · ${plan.days} jours`,
            description:
              'Accès complet aux configurations, seuils ajustables et 72 signatures sans limite.',
            payload: invoicePayload,
            currency: 'XTR',
            prices: [{ label: `Abonnement Truevalue Pro (${plan.days} jours)`, amount: amountStars }],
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
        plan: plan.id,
        days: plan.days,
        ...(promoRecord ? { promo_code: promoRecord.code, discount_percent: promoRecord.value, full_amount_stars: plan.priceStars } : {}),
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
      const plan = proPlanById(cfg, parsedPayload.plan || 'monthly');
      const chargeId = sp.telegram_payment_charge_id || null;
      // Remise promo éventuelle : le payload de facture (créé par le
      // serveur au checkout) porte le code ; le montant attendu est
      // recalculé depuis le code en base — jamais depuis le client.
      const promoRecord = normalizePromoCode(parsedPayload.promoCode) ? promo.getCode(parsedPayload.promoCode) : null;
      const promoPercent = promoRecord?.type === 'percent' ? promoRecord.value : null;
      const expectedStars = plan && promoPercent ? discountedStars(plan.priceStars, promoPercent) : plan?.priceStars;
      if (userId && plan && sp.currency === 'XTR' && Number(sp.total_amount || 0) >= expectedStars) {
        const existing = calibration.getSubscription(userId);
        // Anti-rejeu : les identifiants des paiements déjà crédités sont
        // conservés par utilisateur (liste dans les réglages) ;
        // sans identifiant de paiement, aucun crédit (fail closed) —
        // Telegram fournit toujours telegram_payment_charge_id.
        const chargesKey = `processed_charges:${userId}`;
        let processedCharges = [];
        try { processedCharges = JSON.parse(calibration.getSetting(chargesKey) || '[]'); } catch { processedCharges = []; }
        if (!Array.isArray(processedCharges)) processedCharges = [];
        // existing.charge_id compte aussi comme traité : dernier paiement
        // d'avant la liste (ou fenêtre de crash entre les deux écritures).
        if (chargeId && !processedCharges.includes(chargeId) && existing?.charge_id !== chargeId) {
          // Cumul : la nouvelle période s'ajoute au temps restant éventuel.
          const now = Date.now();
          const existingExpiry = existing?.active ? Date.parse(existing.expires_at || '') : NaN;
          const base = Number.isFinite(existingExpiry) && existingExpiry > now ? existingExpiry : now;
          const expiresAt = new Date(base + plan.days * 86_400_000).toISOString();
          calibration.upsertSubscription({
            telegramUserId: String(userId),
            status: 'active',
            plan: plan.id,
            expiresAt,
            chargeId,
          });
          const seeded = existing?.charge_id && !processedCharges.includes(existing.charge_id) ? [existing.charge_id] : [];
          calibration.setSetting(chargesKey, JSON.stringify([...processedCharges, ...seeded, chargeId]));
          // Utilisation promo + commission affiliée (branche créditée uniquement).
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
          calibration.setSetting(chargesKey, JSON.stringify([...processedCharges, chargeId]));
        }
      }
    }

    await flushState();
    return sendJson(req, res, 200, { ok: true });
  });

  /* ---- PAIEMENT CRYPTO NOWPAYMENTS ----
   * Facture à la volée (page hébergée NOWPayments, crypto au choix de
   * l'acheteur) puis IPN signé : seul `finished` crédite l'abonnement
   * (anti-rejeu par payment_id, cumul comme Stars). L'interrupteur est
   * séparé (NOWPAYMENTS_ENABLED) ; PAYMENTS_ENABLED reste le maître de
   * l'accès. Sandbox : NOWPAYMENTS_SANDBOX=1 + clés sandbox. */
  app.post('/api/billing/crypto/checkout', async (req, res) => {
    if (!cfg.nowPaymentsEnabled) {
      return sendError(req, res, 410, 'Le paiement crypto est actuellement désactivé.');
    }
    if (!cfg.nowPaymentsApiKey || !cfg.nowPaymentsIpnSecret) {
      return sendError(req, res, 503, 'Paiement crypto non configuré sur ce serveur.');
    }
    if (!req.auth?.authenticated || !req.auth.telegramUserId) {
      return sendError(
        req,
        res,
        401,
        'Ouvrez Truevalue depuis Telegram et authentifiez votre session avant de souscrire.'
      );
    }
    const requestedPlan = req.body?.plan;
    const plan = !requestedPlan ? cryptoPlanById(cfg, 'monthly') : cryptoPlanById(cfg, requestedPlan);
    if (!plan) {
      return sendError(req, res, 400, 'Formule d’abonnement inconnue.');
    }
    let promoRecord = null;
    const promoInput = normalizePromoCode(req.body?.promoCode);
    if (req.body?.promoCode && !promoInput) {
      return sendError(req, res, 400, promoReasonMessage('code_invalide'));
    }
    if (promoInput) {
      const pv = promo.validateForUser(promoInput, req.auth.telegramUserId);
      if (!pv.ok) return sendError(req, res, 400, promoReasonMessage(pv.reason));
      if (pv.code.type !== 'percent') return sendError(req, res, 400, promoReasonMessage('code_non_reduction'));
      promoRecord = pv.code;
    }
    const expectedUsd = promoRecord ? discountedUsd(plan.priceUsd, promoRecord.value) : null;
    try {
      const invoice = await createNowPaymentsInvoice({
        cfg,
        plan,
        telegramUserId: req.auth.telegramUserId,
        nonce: crypto.randomUUID(),
        promoCode: promoRecord?.code || null,
        expectedUsd,
        ipnCallbackUrl: `${publicBaseUrl}/api/billing/nowpayments-ipn`,
        successUrl: `${publicBaseUrl}/?paiement=crypto-succes`,
        cancelUrl: `${publicBaseUrl}/?paiement=crypto-annule`,
      });
      return sendJson(req, res, 200, {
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
    } catch (err) {
      console.error('Checkout crypto impossible:', err?.message || err);
      return sendError(req, res, 502, 'Service de paiement crypto temporairement indisponible.');
    }
  });

  app.post('/api/billing/nowpayments-ipn', async (req, res) => {
    if (!cfg.nowPaymentsEnabled || !cfg.nowPaymentsIpnSecret) {
      return sendError(req, res, 503, 'NOWPayments non configuré sur ce serveur.');
    }
    const payload = req.body || {};
    const signature = req.headers?.['x-nowpayments-sig'];
    if (!verifyIpnSignature(payload, signature, cfg.nowPaymentsIpnSecret)) {
      return sendError(req, res, 401, 'Signature IPN invalide.');
    }
    // Remise éventuelle : le code voyage dans l'order_id ; le montant
    // attendu est recalculé depuis le code en base (jamais depuis l'IPN).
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
    if (decision.action !== 'credit') {
      return sendJson(req, res, 200, { ok: true, ignored: true, reason: decision.reason });
    }
    const { telegramUserId, plan, paymentId, chargeId } = decision;
    const existing = calibration.getSubscription(telegramUserId);
    // Anti-rejeu par payment_id, conservés par utilisateur (parité Stars).
    const ledgerKey = `processed_crypto_payments:${telegramUserId}`;
    let processed = [];
    try { processed = JSON.parse(calibration.getSetting(ledgerKey) || '[]'); } catch { processed = []; }
    if (!Array.isArray(processed)) processed = [];
    let credited = false;
    if (!processed.includes(paymentId) && existing?.charge_id !== chargeId) {
      calibration.upsertSubscription({
        telegramUserId: String(telegramUserId),
        status: 'active',
        plan: plan.id,
        expiresAt: nextExpiryAfterCredit(existing, plan),
        chargeId,
      });
      const seeded = String(existing?.charge_id || '').startsWith('np:') ? existing.charge_id.slice(3) : null;
      calibration.setSetting(
        ledgerKey,
        JSON.stringify([...processed, ...(seeded && !processed.includes(seeded) ? [seeded] : []), paymentId])
      );
      recordCreditedPaymentPromo(promo, {
        userId: String(telegramUserId),
        promoCode: promoRecord?.type === 'percent' ? promoRecord.code : null,
        paymentRef: paymentId,
        currency: 'usd',
        amountPaid: Number(payload.price_amount),
      });
      credited = true;
    } else if (existing?.charge_id === chargeId && !processed.includes(paymentId)) {
      calibration.setSetting(ledgerKey, JSON.stringify([...processed, paymentId]));
    }
    await flushBillingState();
    return sendJson(req, res, 200, { ok: true, credited });
  });

  /* ---- CODES PROMO & AFFILIATION ----
   * Validation sans consommation, échange immédiat des jours gratuits,
   * rattachement affilié (lien bot ou code manuel). Les réductions
   * percent ne se consomment qu'au paiement crédité (voir webhooks). */
  const requireTelegramUser = (req, res) => {
    if (!req.auth?.authenticated || !req.auth.telegramUserId) {
      sendError(req, res, 401, 'Ouvrez Truevalue depuis Telegram et authentifiez votre session.');
      return false;
    }
    return true;
  };

  app.post('/api/billing/promo/validate', (req, res) => {
    if (!requireTelegramUser(req, res)) return;
    const pv = promo.validateForUser(req.body?.code, req.auth.telegramUserId);
    if (!pv.ok) return sendError(req, res, 400, promoReasonMessage(pv.reason));
    return sendJson(req, res, 200, {
      ok: true,
      code: pv.code.code,
      type: pv.code.type,
      ...(pv.code.type === 'percent' ? { percent: pv.code.value } : { days: pv.code.value }),
    });
  });

  app.post('/api/billing/promo/redeem', async (req, res) => {
    if (!requireTelegramUser(req, res)) return;
    const uid = String(req.auth.telegramUserId);
    const existing = calibration.getSubscription(uid);
    const credit = promo.freeDaysCredit({ code: req.body?.code, userId: uid, subscription: existing });
    if (!credit.ok) return sendError(req, res, 400, promoReasonMessage(credit.reason));
    calibration.upsertSubscription({
      telegramUserId: uid,
      status: 'active',
      plan: existing?.plan || 'promo',
      expiresAt: credit.expiresAt,
      chargeId: `promo:${credit.code.code}`,
    });
    promo.recordRedemption(credit.code.code, uid, { kind: 'free_days', ref: credit.code.code });
    await flushBillingState();
    return sendJson(req, res, 200, { ok: true, code: credit.code.code, days: credit.days, expires_at: credit.expiresAt });
  });

  app.post('/api/billing/affiliate/claim', async (req, res) => {
    if (!requireTelegramUser(req, res)) return;
    const r = promo.claimAffiliateCode(String(req.auth.telegramUserId), req.body?.code);
    if (r.reason === 'auto_parrainage') return sendError(req, res, 400, 'Vous ne pouvez pas vous parrainer vous-même.');
    if (r.reason === 'code_affilie_invalide') return sendError(req, res, 400, 'Code affilié invalide.');
    if (r.attributed) await flushBillingState();
    return sendJson(req, res, 200, { ok: true, attributed: Boolean(r.attributed), affiliate_id: r.affiliateId || null });
  });

  app.get('/api/billing/affiliate/me', (req, res) => {
    if (!requireTelegramUser(req, res)) return;
    const me = promo.myAffiliate(String(req.auth.telegramUserId));
    const username = String(cfg.telegramBotUsername || '').replace(/^@/, '').trim();
    return sendJson(req, res, 200, {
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
  });

  app.get('/api/auth/admin/promo-codes', requireAdmin, (req, res) => {
    return sendJson(req, res, 200, { ok: true, codes: promo.listCodes() });
  });

  app.post('/api/auth/admin/promo-codes', requireAdmin, async (req, res) => {
    const r = promo.createCode(req.body || {});
    if (!r.ok) return sendError(req, res, r.reason === 'code_existant' ? 409 : 400, promoReasonMessage(r.reason) || 'Code promo invalide.');
    await flushBillingState();
    return sendJson(req, res, 201, { ok: true, code: r.code });
  });

  app.post('/api/auth/admin/promo-codes/disable', requireAdmin, async (req, res) => {
    const r = promo.disableCode(req.body?.code);
    if (!r.ok) return sendError(req, res, r.reason === 'code_inconnu' ? 404 : 400, promoReasonMessage(r.reason));
    await flushBillingState();
    return sendJson(req, res, 200, { ok: true, code: r.code });
  });

  app.get('/api/auth/admin/affiliates', requireAdmin, (req, res) => {
    return sendJson(req, res, 200, { ok: true, affiliates: promo.summaries() });
  });

  app.post('/api/auth/admin/affiliates/settle', requireAdmin, async (req, res) => {
    const r = promo.settleAffiliate(req.body?.affiliateId);
    await flushBillingState();
    return sendJson(req, res, 200, { ok: true, settled: r });
  });

  /* ---- ANCIENNES FONCTIONNALITÉS ÉCARTS (ABANDONNÉES) ----
   * La fonctionnalité Écarts du site principal a été abandonnée au profit
   * de l'Observatoire seul (source Flashscore). Ces routes répondent 410
   * avec un en-tête Link successor-version au lieu de données périmées. */
  const goneEcarts = (successor) => (req, res) => {
    res.setHeader('Link', `<${successor}>; rel="successor-version"`);
    return sendError(req, res, 410, 'Fonctionnalité Écarts abandonnée : Truevalue est désormais l’Observatoire seul (source Flashscore).');
  };
  app.get('/api/compare', goneEcarts('/api/observatoire/performance'));
  app.get('/api/configurations', goneEcarts('/api/observatoire/configurations'));
  app.get('/api/signals', goneEcarts('/api/observatoire/performance'));
  app.get('/api/signals/results', goneEcarts('/api/observatoire/performance'));
  app.get('/api/calibration', goneEcarts('/api/observatoire/performance'));
  app.post('/api/calibration/sync', goneEcarts('/api/observatoire/performance'));
  app.get('/api/v2/ecarts', goneEcarts('/api/observatoire/performance'));
  app.get('/api/v2/ecarts/:id', goneEcarts('/api/observatoire/performance'));
  app.get('/api/v2/matchs', goneEcarts('/api/observatoire/matches'));
  app.get('/api/v2/bilan', goneEcarts('/api/observatoire/performance'));
  app.get('/api/v2/resultats', goneEcarts('/api/observatoire/matches'));
  app.get('/api/v2/sources/status', goneEcarts('/api/observatoire/overview'));

  app.get('/api/health', (req, res) => {
    return sendJson(req, res, 200, {
      ok: true,
      sources: ['observatoire'],
      enabled: {
        observatoire: cfg.flashscoreEnabled !== false,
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
      const collectedAt = Date.parse(labStore.meta?.collectedAt || '');
      const labFresh = Number.isFinite(collectedAt) && Date.now() - collectedAt < 24 * 3600_000;
      if (!labFresh) problems.push('aucune donnée Observatoire fraîche');
    }
    return sendJson(req, res, problems.length ? 503 : 200, {
      ok: problems.length === 0,
      ...(problems.length ? { problems } : {}),
      storage: remoteStorage.enabled ? 'supabase' : 'local',
      persistence: persistence?.etat || 'unknown',
    });
  });

  /* ---- ANCIENNES SOURCES (SUPPRIMÉES) ----
   * Inspecteur Arbworld/Polymarket/ESPN/SportScore retiré avec la
   * fonctionnalité Écarts : l'Observatoire n'utilise que Flashscore. */
  const goneSource = (req, res) => {
    res.setHeader('Link', '</api/observatoire/overview>; rel="successor-version"');
    return sendError(req, res, 410, 'Source supprimée avec la fonctionnalité Écarts : l’Observatoire utilise uniquement Flashscore.');
  };
  app.get('/api/sources', goneSource);
  app.get('/api/sources/arbworld', goneSource);
  app.get('/api/sources/polymarket', goneSource);
  app.get('/api/sources/espn', goneSource);
  app.get('/api/sources/sportscore', goneSource);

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

  // Alertes Telegram : l'identité vient du token signé émis après validation
  // serveur de initData (auth.js), jamais d'un paramètre client de confiance.
  app.get('/api/v2/alertes', (req, res) => {
    const userId = req.auth?.telegramUserId;
    if (!userId) return sendError(req, res, 401, 'Authentification Telegram requise.');
    if (isDelayedRequest(req)) return sendError(req, res, 403, 'Abonnement Pro requis pour les alertes Telegram.');
    const sub = alerts.getSubscription(userId);
    return sendJson(req, res, 200, {
      ok: true,
      bot_url: alerts._botLink ? alerts._botLink() : null,
      actif: Boolean(sub?.actif),
      // Un abonnement sans chat_id connu ne peut rien recevoir : l'UI doit
      // pouvoir l'afficher au lieu de prétendre que tout est actif.
      chat_id_connu: Boolean(sub?.chat_id),
      regles: alerts.rulesFor(sub),
      dernier_envoi: alerts.lastSentFor ? alerts.lastSentFor(userId) : null,
      abonnement_souscrit: Boolean(calibration.getSubscription?.(userId)?.active),
    });
  });

  app.post('/api/v2/alertes', (req, res) => {
    const userId = req.auth?.telegramUserId;
    if (!userId) return sendError(req, res, 401, 'Authentification Telegram requise.');
    if (isDelayedRequest(req)) return sendError(req, res, 403, 'Abonnement Pro requis pour les alertes Telegram.');
    // Message test à la demande depuis la page Alertes.
    if (req.body?.test === true) {
      alerts.sendTestMessage(userId).then((sent) => {
        if (!sent.ok) return sendError(req, res, 502, 'Message test non délivré. Vérifiez que le bot peut écrire dans votre chat.');
        return sendJson(req, res, 200, { ok: true, envoye: true });
      }).catch(() => sendError(req, res, 502, 'Message test non délivré. Vérifiez que le bot peut écrire dans votre chat.'));
      return;
    }
    // Réglages seuls (Profil/Suivis) : aucun changement d'activation.
    if (req.body?.actif === undefined && req.body?.regles && typeof req.body.regles === 'object') {
      const sub = alerts.updateRules(userId, req.body.regles, req.auth.lang);
      bumpUsageSetting(calibration, 'follows_sync');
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
      bumpUsageSetting(calibration, 'alert_activated');
      return sendJson(req, res, 200, {
        ok: true,
        actif: true,
        chat_id_connu: Boolean(sub?.chat_id),
        regles: alerts.rulesFor(sub),
      });
    }
    const sub = alerts.deactivate(userId);
    return sendJson(req, res, 200, { ok: true, actif: false, desabonne: Boolean(sub), chat_id_connu: Boolean(sub?.chat_id) });
  });

  /* ---- OBSERVATOIRE DES MARCHÉS (ex-Lab v2, source Flashscore unique) ---- */
  const LAB_MARKETS = ['1x2', 'btts', 'half-time', 'over-under-1-5', 'over-under-2-5', 'over-under-3-5', 'half-full-time', 'correct-score'];
  const LAB_INTENSITY_THRESHOLDS = [4, 12, 24, 40];
  // Zone géographique d'une ligue : préfixe avant « : » (« ENGLAND: … »),
  // sinon le nom complet (ligue sans préfixe = sa propre zone).
  const zoneOfLeague = (lg) => {
    const name = String(lg || '?').trim();
    const idx = name.indexOf(':');
    return idx > 0 ? name.slice(0, idx).trim() : name;
  };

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
    if (market === 'half-full-time') {
      const h = result.homeHt;
      const a = result.awayHt;
      if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
      const ht = h > a ? '1' : h < a ? '2' : 'X';
      const ft = hs > as ? '1' : hs < as ? '2' : 'X';
      return `${ht}/${ft}`;
    }
    if (market === 'correct-score') return `${hs}:${as}`;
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
    const dedupedList = dedupeObservations(list);
    const records = [];
    for (const obs of dedupedList) {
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
      kickoffAt: kickoffFromDate(fixture.kickoffAt) || kickoffFromDate(fixture.date) || kickoffFromDate(result.kickoffAt) || kickoffFromDate(result.date),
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
    const allObservations = dedupeObservations(labStore?.observations || []);
    const observations = visibleObservations(req);
    const coverage = {};
    for (const key of LAB_MARKETS) coverage[key] = observations.filter((o) => (o.markets?.[key] || []).some((s) => Number.isFinite(s.probPct))).length;
    const period = observations.map((o) => String(o.date || '').slice(0, 10)).filter(Boolean).sort();
    const playedPeriod = observations
      .filter((o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore) && o.results?.resultVerified !== false)
      .map((o) => String(o.date || '').slice(0, 10))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();
    const fullSource = sources.lab.flashscore?.status?.() || { nom: 'flashscore', active: false };
    return sendJson(req, res, 200, withDelayMeta(req, {
      ok: true,
      version: sources.lab.version,
      // Public : état binaire sans nom ni mécanique de collecte.
      // Le détail complet (nom, géo, appels, statut HTTP, blocage) est
      // réservé à l'admin authentifié.
      source: req.auth?.isAdmin
        ? fullSource
        : { active: Boolean(fullSource.active), blocked: Boolean(fullSource.blocked) },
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
    }, Date.now(), { observations_masquees: Math.max(0, allObservations.length - observations.length) }));
  });

  app.get('/api/lab/v2/configurations', (req, res) => {
    const parts = ['configurations', 'marges'].includes(String(req.query?.parts)) ? String(req.query.parts) : 'all';
    const view = String(req.query?.view) === 'app' ? 'app' : '';
    const obsList = visibleObservations(req);
    const payload = cachedLab(`${scopeKey(req)}:configurations:${req.query.minN || ''}:${req.query.balanced || ''}:${req.query.intensity || 'all'}:${req.query.market || 'all'}:${req.query.source || 'observatoire'}:${parts}:${view}`, () => {
    // Par défaut, seules les catégories avec au moins un match enregistré
    // sont visibles : le catalogue complet des 72 signatures reste dans
    // le champ `catalogue`, mais la liste `configurations` ne contient
    // que les codes effectivement observés (n >= 1). ?minN=100 reste
    // possible pour ne garder que les signatures statistiquement établies.
    const minN = Math.max(1, Number.parseInt(String(req.query?.minN || '1'), 10) || 1);
    const balanced = ['0', '1', 'true', 'false'].includes(String(req.query?.balanced)) ? String(req.query.balanced) : null;
    const intensity = String(req.query?.intensity || 'all');
    const market = String(req.query?.market || 'all');
    // Par défaut, seule la source collectée par le service (Flashscore)
    // alimente les configurations ; ?source=all réintègre les archives.
    const requestedSource = String(req.query?.source || 'observatoire');
    const sourceFilter = requestedSource === 'observatoire' ? 'flashscore' : requestedSource;
    const byCode = new Map();
    const eligible = [];
    for (const obs of obsList) {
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
    const buildStats = (code, items, extra = {}) => {
        const dates = items.map((o) => String(o.date || '').slice(0, 10)).filter(Boolean).sort();
        const played = items.filter(
          (o) =>
            Number.isFinite(o.results?.homeScore) &&
            Number.isFinite(o.results?.awayScore) &&
            o.results?.resultVerified !== false
        );
        // Sans favori 1X2 (signature partielle acceptée dès 3 marchés), le
        // match n'est pas évaluable sur le taux : il ne doit pas compter comme un miss.
        const evaluable = played.filter((o) => favoriteOf(o.markets?.['1x2'] || []));
        const hits = evaluable.filter((o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label).length;
        // Fenêtre récente glissante (30 jours) ancrée sur la dernière date
        // jouée du périmètre : une date future (match à venir) ne décale
        // pas la fenêtre.
        const playedDates = played.map((o) => String(o.date || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
        const recentEnd = playedDates.at(-1) || null;
        const recentStart = recentEnd
          ? new Date(Date.parse(`${recentEnd}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10)
          : null;
        const recentPlayed = recentEnd
          ? played.filter((o) => { const d = String(o.date || '').slice(0, 10); return d >= recentStart && d <= recentEnd; })
          : [];
        const recentEvaluable = recentPlayed.filter((o) => favoriteOf(o.markets?.['1x2'] || []));
        const recentHits = recentEvaluable.filter((o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label).length;
        const recentBrier = recentEvaluable.length
          ? Math.round((recentEvaluable.reduce((sum, o) => {
              const fav = favoriteOf(o.markets?.['1x2'] || []);
              return sum + (fav.probPct / 100 - (labOutcomeFor('1x2', o.results) === fav.label ? 1 : 0)) ** 2;
            }, 0) / recentEvaluable.length) * 1000) / 1000
          : null;
        const ic = wilsonInterval(hits, evaluable.length, labOptions.wilsonZ);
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
          marches[key] = { ...marketMetrics(rows, { ...labOptions, priorRate, ...(key === '1x2' ? {} : { serie: false }) }), roi_indicatif: roi };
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
        // Meme allege que le Worker (voir worker/index.js) : pas de
        // par_ligue_marche pour les marges, ROI imbrique limite aux
        // champs lus par le client.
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
          const lgPlayed = leagueItems.filter(
            (o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore) && o.results?.resultVerified !== false
          );
          const lgFav = lgPlayed
            .map((o) => ({ o, fav: favoriteOf(o.markets?.['1x2'] || []) }))
            .filter((x) => x.fav);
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
          // Le statut se juge sur le seuil configuré, pas sur le minN de la
          // requête : ?minN=1 ne doit pas déclarer un échantillon exploitable.
          statut: evaluable.length === 0 ? 'aucun résultat' : evaluable.length < labOptions.minSignatureN ? 'échantillon insuffisant' : 'exploitable',
        };
    };
    const wantConfigurations = parts !== 'marges';
    const wantMarges = parts !== 'configurations';
    const configurations = wantConfigurations
      ? [...byCode.entries()]
        // `minN` est un vrai filtre : on ne remonte pas les signatures dont
        // l'échantillon est trop petit pour être interprété.
        .filter(([, items]) => items.length >= minN)
        .map(([code, items]) => buildStats(code, items))
        .sort((a, b) => b.n - a.n)
      : [];
    // Marges : mêmes statistiques regroupées par sous-ensembles de blocs
    // (1 à 3 blocs connus, les autres en `*`). Une observation n'entre dans
    // un groupe que si ses blocs masqués-inclus sont tous connus ; le bloc
    // masqué-out est ignoré quelle que soit sa valeur (connue ou `?`).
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
      version: sources.lab.version,
      catalogue: catalogue72(),
      configurations,
      marges,
      filtres: { minN, balanced, intensity, market, source: sourceFilter, parts },
    };
    return view === 'app' ? projectConfigurationsForApp(payload) : payload;
    });
    return sendJson(req, res, 200, withDelayMeta(req, payload));
  });

  app.get('/api/lab/v2/performance', (req, res) => {
    const view = String(req.query?.view) === 'app' ? 'app' : '';
    const obsList = visibleObservations(req);
    const delayed = isDelayedRequest(req);
    const payload = cachedLab(`${scopeKey(req)}:performance:${req.query.market || 'all'}:${req.query.league || 'all'}:${req.query.minN || ''}:${view}`, () => {
    const minN = Math.max(1, Number.parseInt(String(req.query?.minN || labOptions.minLeagueN), 10) || labOptions.minLeagueN);
    const records = delayed ? computeLabRecords(obsList) : labRecords();
    const market = String(req.query?.market || 'all');
    const league = String(req.query?.league || 'all');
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
      const [icLo, icHi] = wilsonInterval(hits, evaluable.length);
      const dates = played.map((o) => String(o.date || '').slice(0, 10)).filter(Boolean).sort();
      const end = dates.at(-1) || null;
      const start = end ? new Date(Date.parse(`${end}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10) : null;
      const recentItems = end ? played.filter((o) => { const d = String(o.date || '').slice(0, 10); return d >= start && d <= end; }) : [];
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
    const obsByLeague = {};
    for (const o of obsList) {
      if (league !== 'all' && (o.league || '?') !== league) continue;
      const lgName = o.league || '?';
      if (!obsByLeague[lgName]) obsByLeague[lgName] = [];
      obsByLeague[lgName].push(o);
    }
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
      version: sources.lab.version,
      n_observations: filtered.length,
      par_marche: perMarket,
      par_ligue: perLeague,
      par_zone: perZone,
      par_ligue_et_marche: performanceByMarketAndLeague(filtered, { ...labOptions, minLeagueN: minN }),
      roi_indicatif: simulatedRoi(filtered, labOptions),
      avertissement: 'Performance = qualité de lecture du marché, pas un rendement de pari. ROI indicatif uniquement.',
    };
    return view === 'app' ? projectPerformanceForApp(payload) : payload;
    });
    return sendJson(req, res, 200, withDelayMeta(req, payload));
  });

  app.get('/api/lab/v2/odds', (req, res) => {
    // ?light=1 : l'écran Cotes n'utilise pas le détail mouvement × ligue
    // (le plus volumineux de la réponse) ; il n'est servi qu'aux fiches
    // marché / ligue, qui demandent la version complète.
    const light = req.query.light === '1';
    const payload = cachedLab(`${scopeKey(req)}:odds${light ? ':light' : ''}`, () => {
      const summary = summarizeOdds(visibleObservations(req), labOptions);
      if (light && summary.mouvements_resultat) {
        summary.mouvements_resultat = { ...summary.mouvements_resultat, par_ligue_marche: [] };
      }
      return { ok: true, version: sources.lab.version, ...summary };
    });
    return sendJson(req, res, 200, withDelayMeta(req, payload));
  });

  app.get('/api/lab/v2/detector', (req, res) => {
    const payload = cachedLab(`${scopeKey(req)}:detector`, () => ({
      ok: true,
      version: sources.lab.version,
      avertissement: 'Détection en direct : ROI calculé sur la fenêtre de validation (40 % les plus récents) aux cotes relevées à la collecte, pas aux cotes de clôture. Statut « émergent » = provisoire.',
      ...detectSchemas(visibleObservations(req), {}),
    }));
    return sendJson(req, res, 200, withDelayMeta(req, payload));
  });

  app.get('/api/lab/v2/convergences', (req, res) => {
    const payload = cachedLab(`${scopeKey(req)}:convergences`, () => {
    const items = visibleObservations(req).filter((o) => (o.concordance?.convergences || 0) > 0);
    return {
      ok: true,
      total: items.length,
      items: items.slice(0, 100).map((o) => ({
        fixtureId: o.fixtureId, home: o.home, away: o.away, league: o.league, date: o.date,
        code: o.signature?.code || null, ...o.concordance,
      })),
    };
    });
    return sendJson(req, res, 200, withDelayMeta(req, payload));
  });

  app.get('/api/lab/v2/contradictions', (req, res) => {
    const payload = cachedLab(`${scopeKey(req)}:contradictions`, () => {
    const items = visibleObservations(req).filter((o) => (o.concordance?.contradictions || 0) > 0 || o.signature?.coherent === false);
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
    return sendJson(req, res, 200, withDelayMeta(req, payload));
  });

  app.get('/api/lab/v2/movements', (req, res) => {
    const payload = cachedLab(`${scopeKey(req)}:movements:${req.query.code || ''}:${req.query.fixtureId || ''}:${req.query.limit || ''}:${req.query.vue || ''}`, () => {
    const items = [];
    for (const o of visibleObservations(req)) {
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
    // Une ligne par match × marché : la face qui a le plus bougé (l'autre
    // est son miroir comptable, elle ne raconte rien de plus).
    const byPair = new Map();
    for (const it of items) {
      const k = `${it.fixtureId}|${it.market}`;
      const cur = byPair.get(k);
      if (!cur || Math.abs(it.deltaPp || 0) > Math.abs(cur.deltaPp || 0)) byPair.set(k, it);
    }
    const deduped = [...byPair.values()];
    const codeFilter = String(req.query?.code || '');
    const fixtureFilter = String(req.query?.fixtureId || '');
    // Code a masque (miroir du Worker) : '*' ou '?' = toute valeur du bloc.
    const wantParts = codeFilter ? codeFilter.split('|').map((part) => part.trim()) : null;
    const codeMatches = (code) => !wantParts || wantParts.every((part, idx) => !part || part === '*' || part === '?' || String(code || '').split('|').map((x) => x.trim())[idx] === part);
    // Vue détail (fiche match) : toutes les issues du match, groupées par
    // marché, sans la déduplication « plus forte variation » des listes.
    const detail = String(req.query?.vue || '') === 'detail' && Boolean(fixtureFilter);
    const filtered = (detail ? items : deduped).filter((it) =>
      codeMatches(it.code) && (!fixtureFilter || String(it.fixtureId) === fixtureFilter));
    if (detail) {
      filtered.sort((a, b) => (LAB_MARKETS.indexOf(a.market) - LAB_MARKETS.indexOf(b.market)) || String(a.side).localeCompare(String(b.side)));
    } else {
      // Plus forte variation d'abord : ce sont les trajectoires qui racontent quelque chose.
      filtered.sort((a, b) => Math.abs(b.deltaPp || 0) - Math.abs(a.deltaPp || 0) || String(b.date || '').localeCompare(String(a.date || '')));
    }
    const parsedLimit = Number.parseInt(String(req.query?.limit), 10);
    const limit = Number.isFinite(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 100;
    return { ok: true, total: filtered.length, items: filtered.slice(0, limit) };
    });
    return sendJson(req, res, 200, withDelayMeta(req, payload));
  });

  app.get('/api/lab/v2/patterns', (req, res) => {
    const obsList = visibleObservations(req);
    const payload = cachedLab(`${scopeKey(req)}:patterns`, () => {
    const records = isDelayedRequest(req) ? computeLabRecords(obsList) : labRecords();
    // Le taux de référence et son effectif doivent venir du MÊME ensemble :
    // précédemment le taux était calculé sur 1X2 seul mais le dénominateur
    // comptait les six marchés, ce qui divisait la variance par ~6 et
    // fabriquait de la significativité. `null` si pas assez de données : rien inventé.
    const base = records.filter((r) => r.market === '1x2');
    const globalRate = marketMetrics(base, { ...labOptions, minLeagueN: labOptions.minSignatureN, serie: false }).taux ?? null;
    const byCode = new Map();
    for (const o of obsList) {
      if (!o.signature?.code) continue;
      if (!byCode.has(o.signature.code)) byCode.set(o.signature.code, []);
      byCode.get(o.signature.code).push(o);
    }
    const baseHits = base.filter((r) => r.outcome === r.favoriteLabel).length;
    // Évaluable = score connu, non contredit, et favori 1X2 présent (même
    // ensemble que `base`, sinon le dénominateur du reste serait faux).
    const evaluableOf = (items) =>
      items.filter(
        (o) =>
          Number.isFinite(o.results?.homeScore) &&
          Number.isFinite(o.results?.awayScore) &&
          o.results?.resultVerified !== false &&
          favoriteOf(o.markets?.['1x2'] || [])
      );
    const hitOf = (o) => labOutcomeFor('1x2', o.results) === favoriteOf(o.markets?.['1x2'] || [])?.label;
    const makeCandidate = (code, played, bande = null, mouvement = null) => {
      const hits = played.filter(hitOf).length;
      // Comparaison au RESTE de la base (le motif en fait partie) :
      // comparer au global complet mélangerait des échantillons non indépendants.
      const p = twoProportionPValue(hits, played.length, baseHits - hits, base.length - played.length);
      // Validation temporelle : découverte sur les 60 % les plus anciens
      // (tri stable par date), validation sur les 40 % restants.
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
    // Stratification par bande de force du favori Résultat, dérivée à la
    // lecture des probabilités stockées : la signature v1 reste intacte.
    const byBand = new Map();
    for (const o of obsList) {
      if (!o.signature?.code) continue;
      const bande = favoriteBand(favoriteOf(o.markets?.['1x2'] || [])?.probPct);
      if (!bande) continue;
      const key = `${o.signature.code}||${bande}`;
      if (!byBand.has(key)) byBand.set(key, []);
      byBand.get(key).push(o);
    }
    const bandCandidates = [...byBand.entries()]
      .filter(([, items]) => evaluableOf(items).length >= labOptions.minSignatureN)
      .map(([key, items]) => {
        const cut = key.lastIndexOf('||');
        return makeCandidate(key.slice(0, cut), evaluableOf(items), key.slice(cut + 2));
      });
    // Stratification par état de mouvement du favori Résultat (ouverture →
    // dernier relevé), dérivée des snapshots stockés à la lecture.
    const byMovement = new Map();
    for (const o of obsList) {
      if (!o.signature?.code) continue;
      const fav = favoriteOf(o.markets?.['1x2'] || []);
      if (!fav) continue;
      const variation = variationFromSnapshots(o.snapshots || [], '1x2', fav.label);
      if (!variation?.state) continue;
      const key = `${o.signature.code}||${variation.state}`;
      if (!byMovement.has(key)) byMovement.set(key, []);
      byMovement.get(key).push(o);
    }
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
      version: sources.lab.version,
      testsExplored: fdr.testsExplored,
      referenceTauxPct: globalRate,
      avertissement: 'Comparaisons multiples : correction FDR appliquée. Chaque motif porte sa validation temporelle (tauxValidation, 40 % les plus récents) : un motif n’est durable que si elle confirme la découverte.',
      // nulls last : un motif sans q-value n’est pas significatif et ne remonte pas.
      motifs: candidates.sort((a, b) => (a.qValue == null) - (b.qValue == null) || a.qValue - b.qValue).slice(0, 50),
    };
    });
    return sendJson(req, res, 200, withDelayMeta(req, payload));
  });

  app.get('/api/lab/v2/compare', (req, res) => {
    const payload = cachedLab(`${scopeKey(req)}:compare:${req.query.codes || ''}`, () => {
    const codes = String(req.query?.codes || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6);
    const byCode = new Map();
    for (const o of visibleObservations(req)) {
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
    return sendJson(req, res, 200, withDelayMeta(req, payload));
  });

  // Lecture paginée des observations : route en lecture seule, aucun score n'est
  // recalculé ni inventé (les scores viennent exclusivement des observations).
  app.get('/api/lab/v2/matches', (req, res) => {
    const obsList = visibleObservations(req);
    const payload = cachedLab(`${scopeKey(req)}:matches:${req.query.tri || ''}:${req.query.date || 'all'}:${req.query.league || 'all'}:${req.query.source || 'flashscore'}:${req.query.limit || ''}:${req.query.offset || ''}:${req.query.signature || ''}:${req.query.fixtureId || ''}:${req.query.market || ''}:${req.query.when || ''}:${req.query.zone || ''}`, () => {
    const tri = String(req.query?.tri) === 'date-asc' ? 'date-asc' : 'date-desc';
    const dateFilter = String(req.query?.date || 'all');
    const leagueFilter = String(req.query?.league || 'all');
    // Les observations historiques d'avant la migration ont une autre source
    // (`therundown`) et des signatures partielles : on ne les affiche que sur
    // demande explicite pour ne pas mélanger deux jeux de données.
    const requestedSource = String(req.query?.source || 'observatoire');
    const sourceFilter = requestedSource === 'observatoire' ? 'flashscore' : requestedSource;
    const parsedLimit = Number.parseInt(String(req.query?.limit), 10);
    const limit = Number.isFinite(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 200;
    const parsedOffset = Number.parseInt(String(req.query?.offset), 10);
    const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
    const signatureFilter = String(req.query?.signature || '');
    const fixtureFilter = String(req.query?.fixtureId || '');
    const marketFilter = String(req.query?.market || '');
    const whenFilter = ['up', 'past'].includes(String(req.query?.when || '')) ? String(req.query.when) : 'all';
    const zoneFilter = String(req.query?.zone || '').trim().toUpperCase();
    const hasScore = (o) => Number.isFinite(o.results?.homeScore) && Number.isFinite(o.results?.awayScore);

    const baseFiltered = obsList.filter((o) => {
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
      // (computeLabRecords) : favori present sur le marche ET issue
      // calculable. Les a-venir (pas de score) restent affiches avec leur
      // favori de marche, mais sans etre evaluables. Un match sans favori
      // sur le marche ou totalement absent du marche sort de la liste.
      if (marketFilter) {
        if (!favoriteOf(o.markets?.[marketFilter] || [])) return false;
        const outcome = labOutcomeFor(marketFilter, o.results || {});
        if (outcome === null && hasScore(o) && o.results?.resultVerified !== false) return false;
      }
      if (zoneFilter && zoneOfLeague(o.league).toUpperCase() !== zoneFilter) return false;
      return true;
    });
    // Compteurs sur l'ensemble filtré de base (avant `when` et pagination) :
    // c'est ce qui alimente les onglets et taux côté UI sans charger les matchs.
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

    const dates = [...new Set(filtered.map((o) => String(o.date || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))]
      .sort()
      .reverse();
    const leagues = [...new Set(filtered.map((o) => o.league || '?'))].sort((a, b) => a.localeCompare(b, 'fr'));
    const sourceNames = [...new Set(obsList.map((o) => o.source || 'flashscore'))].sort();

    const matchs = sorted.slice(offset, offset + limit).map((o) => {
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
        marches: LAB_MARKETS.filter((key) => (o.markets?.[key] || []).some((s) => Number.isFinite(s?.probPct))).length,
        source: o.source || 'flashscore',
        capturedAt: o.capturedAt || null,
      };
    });

    return {
      ok: true,
      version: sources.lab.version,
      total: filtered.length,
      counts,
      dates,
      leagues,
      sources: sourceNames,
      source: sourceFilter,
      matchs,
    };
    });
    // Public : le nom de la source n'est jamais exposé (détail admin uniquement).
    const basePayload = withDelayMeta(req, payload);
    const publicPayload = req.auth?.isAdmin ? basePayload : {
      ...basePayload,
      source: 'observatoire',
      sources: [...new Set((basePayload.sources || []).map(() => 'observatoire'))],
      matchs: (basePayload.matchs || []).map((m) => ({ ...m, source: 'observatoire' })),
    };
    return sendJson(req, res, 200, publicPayload);
  });

  // Collecte Flashscore : source unique du Lab v2.
  app.post(['/api/lab/v2/collect-flashscore', '/api/lab/v2/collect'], requireAdmin, async (req, res) => {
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
      "default-src 'self'; script-src 'self' https://telegram.org https://*.telegram.org; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self' https://fonts.googleapis.com; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"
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

  app.get('/lang-init.js', (req, res) => {
    return sendAsset(req, res, 'application/javascript; charset=utf-8', getStaticAsset(path.join(SITE_DIR, 'lang-init.js')));
  });

  // Aperçu local du système de design (étape 2) : jamais servi en production.
  if (!IS_PROD) {
    app.get('/design', (req, res) => {
      htmlHeaders(res);
      return sendAsset(req, res, 'text/html; charset=utf-8', getStaticAsset(path.join(SITE_DIR, 'design-preview.html')));
    });
  }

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
  const sources = cfgOrSources && cfgOrSources.cfg ? cfgOrSources : createSources(cfgOrSources || loadConfig());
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
            await sources.runLabCollection?.();
            await sources.runAlertTick?.();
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
  console.log(`Truevalue — port ${cfg.port} (Observatoire Flashscore)`);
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
