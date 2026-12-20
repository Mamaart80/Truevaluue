// Configuration lue depuis l'environnement pour l'Observatoire (Flashscore)
// et la sécurité. L'ancienne fonctionnalité Écarts (Arbworld, Polymarket,
// ESPN, SportScore) a été abandonnée : ses variables ne sont plus lues.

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

function envFloat(key, fallback) {
  const v = env(key);
  if (v === null) return fallback;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadConfig() {
  return {
    port: envInt('PORT', 3000),
    dataDir: env('DATA_DIR') || 'data',
    syncIntervalSecs: envInt('SYNC_INTERVAL_SECS', 600),
    adminPasscode: env('ADMIN_PASSCODE'),
    sessionSecret: env('SESSION_SECRET'),
    paymentsEnabled: env('PAYMENTS_ENABLED') === '1',
    telegramBotToken: env('TELEGRAM_BOT_TOKEN'),
    telegramWebhookSecret: env('TELEGRAM_WEBHOOK_SECRET'),
    telegramBotUsername: env('TELEGRAM_BOT_USERNAME'),
    // Chat privé de l'administrateur avec le bot : alertes de santé de collecte.
    telegramAdminChatId: env('TELEGRAM_ADMIN_CHAT_ID'),
    alertQuietTz: env('ALERT_QUIET_TZ') || 'Europe/Paris',
    telegramProStarsPrice: envInt('TELEGRAM_PRO_STARS_PRICE', 2000),
    telegramProStarsPriceWeek: envInt('TELEGRAM_PRO_STARS_PRICE_WEEK', 500),
    telegramProStarsPriceYear: envInt('TELEGRAM_PRO_STARS_PRICE_YEAR', 15000),
    // Paiement crypto NOWPayments (interrupteur séparé de PAYMENTS_ENABLED,
    // qui reste le maître de l'accès payant). Prix USD des formules :
    // défauts = équivalent valeur Stars (500/2000/15000 XTR à ~0,013 $).
    nowPaymentsEnabled: env('NOWPAYMENTS_ENABLED') === '1',
    nowPaymentsApiKey: env('NOWPAYMENTS_API_KEY'),
    nowPaymentsIpnSecret: env('NOWPAYMENTS_IPN_SECRET'),
    nowPaymentsSandbox: env('NOWPAYMENTS_SANDBOX') === '1',
    nowPaymentsPriceWeekUsd: envFloat('NOWPAYMENTS_PRICE_WEEK_USD', 6.5),
    nowPaymentsPriceMonthlyUsd: envFloat('NOWPAYMENTS_PRICE_MONTH_USD', 26),
    nowPaymentsPriceYearUsd: envFloat('NOWPAYMENTS_PRICE_YEAR_USD', 190),
  alertDailyCap: envInt('ALERT_DAILY_CAP', 10),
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
  // URL publique stable (canoniques, OG, security.txt). Production =
  // Worker Cloudflare ; l'URL Render historique est suspendue (billing).
  // Surchargeable via PUBLIC_BASE_URL.
  publicBaseUrl: (env('PUBLIC_BASE_URL') || 'https://truevalue.ratdepromo80.workers.dev').replace(/\/+$/, ''),
  };
}

// Formules d'abonnement Pro (Telegram Stars). Les prix viennent de la
// configuration ; les durées sont fixes. `pro_monthly` est l'ancien nom
// du plan mensuel (payloads de factures déjà émises) : alias accepté.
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
