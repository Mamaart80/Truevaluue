// Configuration lue depuis l'environnement pour les 4 sources de données et la sécurité.

import fs from 'node:fs';
import path from 'node:path';

function loadDotEnvIfPresent() {
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore .env read errors
  }
}

loadDotEnvIfPresent();

// Taille d'échantillon minimale avant de désigner une « meilleure catégorie ».
export const DEFAULT_CALIBRATION_MIN_N = 30;

function env(key) {
  const v = process.env[key];
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function envInt(key, fallback) {
  const v = env(key);
  if (v === null) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function loadConfig() {
  return {
    port: envInt('PORT', 3000),
    dataDir: env('DATA_DIR') || 'data',
    syncIntervalSecs: envInt('SYNC_INTERVAL_SECS', 600),
    calibrationMinN: envInt('CALIBRATION_MIN_N', DEFAULT_CALIBRATION_MIN_N),
    adminPasscode: env('ADMIN_PASSCODE'),
    sessionSecret: env('SESSION_SECRET'),
    paymentsEnabled: env('PAYMENTS_ENABLED') === '1',
    telegramBotToken: env('TELEGRAM_BOT_TOKEN'),
    telegramWebhookSecret: env('TELEGRAM_WEBHOOK_SECRET'),
    telegramBotUsername: env('TELEGRAM_BOT_USERNAME'),
    alertQuietTz: env('ALERT_QUIET_TZ') || 'Europe/Paris',
    telegramProStarsPrice: envInt('TELEGRAM_PRO_STARS_PRICE', 1500),
  alertNetMinPp: envInt('ALERT_NET_MIN_PP', 4),
  alertPmMinLiquidityUsd: envInt('ALERT_PM_MIN_LIQUIDITY_USD', 5000),
  alertMaxAgeS: envInt('ALERT_MAX_AGE_S', 600),
  alertDailyCap: envInt('ALERT_DAILY_CAP', 10),
  sourceStaleSecs: envInt('SOURCE_STALE_SECS', 600),
  // Déploiement : stockage distant Supabase (ou 'local' en dev) et cron externe.
  storageBackend: env('STORAGE_BACKEND') || 'local',
  // Délai maximal des appels Supabase Storage : sans borne, une réponse qui
  // pend bloque le démarrage du serveur. Le flush porte sur un fichier à la
  // fois ; l'hydratation télécharge tout l'état (plusieurs Mo), donc un
  // délai propre, très supérieur.
  supabaseTimeoutMs: Math.max(1, envInt('SUPABASE_TIMEOUT_SECS', 30)) * 1000,
  supabaseHydrateTimeoutMs: Math.max(1, envInt('SUPABASE_HYDRATE_TIMEOUT_SECS', 90)) * 1000,
  supabaseUrl: env('SUPABASE_URL'),
  // Nouvelle clé secrète (sb_secret_...) recommandée ; l'ancien service_role
  // reste accepté pour la compatibilité (dépréciation annoncée pour 2027).
  supabaseServiceKey: env('SUPABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY'),
  cloudflareAccountId: env('CLOUDFLARE_ACCOUNT_ID'),
  cloudflareKvNamespaceId: env('CLOUDFLARE_KV_NAMESPACE_ID'),
  cloudflareApiToken: env('CLOUDFLARE_API_TOKEN'),
  cronSecret: env('CRON_SECRET'),
  syncMode: env('SYNC_MODE') || 'internal',
    arbworldBase: env('ARBWORLD_BASE') || 'https://arbworld.net/fr/moneyway',
    cacheTtlSecs: envInt('CACHE_TTL_SECS', 20),
    staleTtlSecs: envInt('STALE_TTL_SECS', 900),
    // Cache des réponses /api/v2 : les données sont servies immédiatement,
    // le rafraîchissement réseau se fait en arrière-plan.
    apiCacheTtlSecs: envInt('API_CACHE_TTL_SECS', 30),
    apiCacheStaleMaxSecs: envInt('API_CACHE_STALE_MAX_SECS', 1800),
    scraperContact: env('SCRAPER_CONTACT'),
    espnEnabled: env('ESPN_ENABLED') !== '0',
    sportscoreUrl: env('SPORTSCORE_URL') || 'https://sportscore.com',
    sportscoreApiKey: env('SPORTSCORE_API_KEY'),
    sportscoreHost: env('SPORTSCORE_HOST'),
    sportscoreDisabled: env('SPORTSCORE_DISABLED') === '1',
    polymarketEnabled: env('POLYMARKET_ENABLED') !== '0',
    polymarketUrl: env('POLYMARKET_URL') || 'https://gamma-api.polymarket.com',
  // Disponibilité légale variable selon les pays : permet de retirer les liens PM.
  showPmLinks: env('SHOW_PM_LINKS') !== '0',
  // Laboratoire v2 — Flashscore (feed x-fsign + GraphQL de cotes).
  // Aucune clé : l'accès repose sur un en-tête statique et une géo donnée.
  flashscoreEnabled: env('FLASHSCORE_ENABLED') !== '0',
  flashscoreFeedHost:
    env('FLASHSCORE_FEED_HOST') || 'https://local-global.flashscore.ninja/2/x/feed',
  flashscoreOddsUrl: env('FLASHSCORE_ODDS_URL') || 'https://global.ds.lsapp.eu/odds/pq_graphql',
  flashscoreFsign: env('FLASHSCORE_FSIGN'),
  flashscoreOddsHash: env('FLASHSCORE_ODDS_HASH'),
  flashscoreProjectId: envInt('FLASHSCORE_PROJECT_ID', 2),
  flashscoreRetryBaseMs: envInt('FLASHSCORE_RETRY_BASE_MS', 5000),
  flashscoreGeo: env('FLASHSCORE_GEO') || 'FR',
  flashscoreSubdivision: env('FLASHSCORE_SUBDIVISION'),
  flashscoreUserAgent: env('FLASHSCORE_UA'),
  // Espacement des appels : c'est le seul garde-fou de débit, il n'y a plus de
  // plafond de compétitions ni de matchs. On impose un plancher de 200 ms même
  // si une configuration (ou un test) demande 0, pour ne jamais marteler le feed.
  flashscoreDelayMs: Math.max(200, envInt('FLASHSCORE_DELAY_MS', 1500)),
  flashscoreFetchHalfTime: env('FLASHSCORE_FETCH_HALF_TIME') !== '0',
  labMarginMethod: env('LAB_MARGIN_METHOD') || 'proportional',
  labBalancedThresholdPp: envInt('LAB_BALANCED_THRESHOLD_PP', 4),
  labMinSignatureN: envInt('LAB_MIN_SIGNATURE_N', 100),
  labMinLeagueN: envInt('LAB_MIN_LEAGUE_N', 20),
  labBackfillDays: envInt('LAB_BACKFILL_DAYS', 3),
  // Taille moyenne d'un lot de collecte par passage de cron. Le client tire
  // ensuite entre 0,6× et 1,4× pour que le débit reste irrégulier.
  labBatchSize: envInt('LAB_BATCH_SIZE', 20),
  // Rétention des observations Lab terminées (scores présents) : au-delà,
  // elles sont purgées au moment de la persistance pour borner la croissance
  // du fichier. 0 = aucune purge. Les observations sans score sont toujours
  // conservées (leur clôture reste à récupérer).
  labRetentionDays: envInt('LAB_RETENTION_DAYS', 365),
  // Observatoire historique (BetExplorer) : activé par défaut ; les tests
  // qui exercent le cron le désactivent pour ne jamais collecter en réel.
  historiqueEnabled: env('HISTORIQUE_ENABLED') !== '0',
  // URL publique stable (canoniques, OG, security.txt). Surchargeable si le
  // domaine Render change.
  publicBaseUrl: (env('PUBLIC_BASE_URL') || 'https://truevalue-zsw1.onrender.com').replace(/\/+$/, ''),
  };
}
