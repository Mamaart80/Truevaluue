// Formules d'abonnement Pro : catalogue, checkout par formule, webhook
// (durée par formule, cumul, anti-doublon), verrouillage serveur des
// données Observatoire quand les paiements sont actifs. Parité
// Worker (fetchImpl injecté) et Express (createApp, fetch Telegram simulé).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { cfgFromEnv, buildProPlans as workerBuildProPlans, createWorkerApp } from '../worker/index.js';
import { MemoryBlobStore, SupabaseBlobStore } from '../worker/store.js';
import { createApp } from '../server.js';
import { CalibrationStore } from '../src/calibration.js';
import { TelegramAlerts } from '../src/telegramAlerts.js';
import { buildProPlans, proPlanById } from '../src/config.js';
import { signSessionToken } from '../src/auth.js';

process.env.SESSION_SECRET = 'test-session-secret-pro-plans-0123456789';

const DAY = 86_400_000;
const EXPECTED_PLANS = [
  { id: 'weekly', days: 7, priceStars: 500 },
  { id: 'monthly', days: 30, priceStars: 2000 },
  { id: 'annual', days: 365, priceStars: 15000 },
];

test('catalogue config : défauts 500/7j, 2000/30j, 15000/365j (Express et Worker)', () => {
  assert.deepEqual(buildProPlans({}), EXPECTED_PLANS);
  assert.deepEqual(workerBuildProPlans({}), EXPECTED_PLANS);
  assert.equal(proPlanById({}, 'pro_monthly').id, 'monthly', 'alias legacy');
  assert.equal(proPlanById({}, 'lifetime'), null);
  assert.equal(proPlanById({ telegramProStarsPrice: 2500 }, 'monthly').priceStars, 2500, 'env mensuel prioritaire');

  const cfg = cfgFromEnv({});
  assert.equal(cfg.paymentsEnabled, false, 'paiements éteints par défaut');
  assert.equal(cfg.telegramProStarsPrice, 2000);
  assert.equal(cfg.telegramProStarsPriceWeek, 500);
  assert.equal(cfg.telegramProStarsPriceYear, 15000);
  assert.deepEqual(workerBuildProPlans(cfg), EXPECTED_PLANS);
});

/* ---------------- Worker ---------------- */

const W_ENV = {
  ADMIN_PASSCODE: 'admin-pass-test',
  SESSION_SECRET: 'test-session-secret-pro-plans-0123456789',
  TELEGRAM_BOT_TOKEN: 'token-test',
  TELEGRAM_WEBHOOK_SECRET: 'wh-secret-test',
  PUBLIC_BASE_URL: 'https://worker.example.test',
};

const dayStr = (offsetDays = 0) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

function wSide(label, probPct, odds) {
  return { label, probPct, odds: [odds], openingOdds: odds, recordedOdds: odds, rawPct: probPct, oddsByBookmaker: { Book: odds } };
}
function wObs(index, played) {
  return {
    fixtureId: `SEED${index}`,
    date: played ? dayStr(-1) : dayStr(0),
    league: 'ENGLAND: Premier League',
    home: 'Alpha', away: 'Beta',
    results: played
      ? { homeScore: 2, awayScore: 1, homeHt: 1, awayHt: 0, resultVerified: true }
      : { homeScore: null, awayScore: null, homeHt: null, awayHt: null, resultVerified: null },
    markets: {
      '1x2': [wSide('1', 55, 1.8), wSide('X', 25, 3.9), wSide('2', 20, 4.8)],
      btts: [wSide('Oui', 60, 1.7), wSide('Non', 40, 2.1)],
      'half-time': [wSide('1', 40, 2.4), wSide('X', 35, 2.2), wSide('2', 25, 3.4)],
      'over-under-1-5': [wSide('Over', 70, 1.4), wSide('Under', 30, 2.9)],
      'over-under-2-5': [wSide('Under', 55, 1.85), wSide('Over', 45, 1.95)],
      'over-under-3-5': [wSide('Under', 75, 1.5), wSide('Over', 25, 3.4)],
    },
    signature: { code: '1 | Oui | 1 | G2', complet: true, flags: { ft: false, btts: false, ht: false, goals: false }, version: 'lab-v2:test' },
    intensity: 'forte',
    concordance: { convergences: 3, neutrals: 1, contradictions: 0, unavailable: 2 },
    snapshots: [],
    source: 'flashscore',
    capturedAt: new Date().toISOString(),
    firstCapturedAt: new Date().toISOString(),
  };
}

function makeWorker({ env = {}, subscriptions = {}, telegramCalls = [] } = {}) {
  const store = new MemoryBlobStore({
    'lab-observations.json': [wObs(0, true), wObs(1, false)],
    'lab-meta.json': { collectedAt: new Date().toISOString(), collectedDays: [dayStr(-1)], workerTick: 0 },
    'store-meta.json': { settings: {}, subscriptions, source_heartbeats: {} },
  });
  const app = createWorkerApp({
    env: { ...W_ENV, PAYMENTS_ENABLED: '1', ...env },
    store,
    fetchImpl: async (url, opts = {}) => {
      telegramCalls.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: 'https://t.me/invoice/test' }) };
    },
    createFlashscoreClientImpl: () => ({
      enabled: true,
      status: () => ({ nom: 'flashscore', active: true, blocked: false }),
      blocked: () => false,
      collectDaily: async () => { throw new Error('collecte interdite en test'); },
      collectResults: async () => { throw new Error('collecte interdite en test'); },
    }),
  });
  return { app, store };
}

async function wCall(app, pathName, { method = 'GET', token, body, headers = {} } = {}) {
  const req = new Request(`https://worker.example.test${pathName}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ctx = { waits: [], waitUntil(p) { this.waits.push(p); } };
  const res = await app.fetch(req, ctx);
  await Promise.allSettled(ctx.waits);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non JSON */ }
  return { status: res.status, json, text };
}

const userToken = (id) => signSessionToken({ role: 'user', telegramUserId: String(id), isPro: false });
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString();

async function wAdminToken(app) {
  const res = await wCall(app, '/api/auth/admin/login', { method: 'POST', body: { passcode: W_ENV.ADMIN_PASSCODE } });
  assert.equal(res.status, 200);
  return res.json.token;
}

test('worker : statut expose les 3 formules, gating 403 guest/non-abonné, 200 abonné et admin', async () => {
  const expiry10d = inDays(10);
  const { app } = makeWorker({
    subscriptions: {
      42: { telegram_user_id: '42', status: 'active', plan: 'weekly', expires_at: expiry10d, charge_id: 'old-charge' },
    },
  });

  const guestStatus = await wCall(app, '/api/auth/status');
  assert.equal(guestStatus.status, 200);
  assert.equal(guestStatus.json.payments_enabled, true);
  assert.equal(guestStatus.json.is_pro, false);
  assert.equal(guestStatus.json.pro_price_stars, 2000);
  assert.deepEqual(guestStatus.json.pro_plans, EXPECTED_PLANS);

  const guestOverview = await wCall(app, '/api/observatoire/overview');
  assert.equal(guestOverview.status, 200, 'invité : données publiques accessibles');
  assert.equal(guestOverview.json.retard?.actif, true, 'invité : vue retardée de 48 h');
  assert.equal(guestOverview.json.observations, 0, 'invité : les matchs récents (<48 h) sont masqués');
  const nonSubOverview = await wCall(app, '/api/observatoire/overview', { token: userToken(43) });
  assert.equal(nonSubOverview.status, 200, 'utilisateur sans abonnement : données publiques accessibles');
  assert.equal(nonSubOverview.json.retard?.actif, true, 'sans abonnement : vue retardée');
  const subOverview = await wCall(app, '/api/observatoire/overview', { token: userToken(42) });
  assert.equal(subOverview.status, 200, 'abonné actif');
  assert.equal(subOverview.json.retard, undefined, 'abonné : temps réel, sans retard');
  assert.equal(subOverview.json.observations, 2, 'abonné : toutes les observations');

  const subStatus = await wCall(app, '/api/auth/status', { token: userToken(42) });
  assert.equal(subStatus.json.is_pro, true);
  assert.equal(subStatus.json.subscription_plan, 'weekly');

  const adminTk = await wAdminToken(app);
  assert.equal((await wCall(app, '/api/observatoire/overview', { token: adminTk })).status, 200, 'admin exempté (parité auth)');
  const adminStatus = await wCall(app, '/api/auth/status', { token: adminTk });
  assert.equal(adminStatus.json.is_pro, true, 'admin Pro dans le statut quand paiements actifs');

  // Preview admin « verrouillé » : proPreviewOff doit verrouiller même l'admin.
  const previewOff = await wCall(app, '/api/auth/admin/pro-preview', { method: 'POST', token: adminTk, body: { enabled: false } });
  assert.equal(previewOff.status, 200);
  assert.equal((await wCall(app, '/api/observatoire/overview', { token: previewOff.json.token })).status, 200, 'admin reste exempté du gating serveur');
});

test('worker : checkout par formule (annuel, défaut mensuel, inconnue refusée)', async () => {
  const telegramCalls = [];
  const { app } = makeWorker({ telegramCalls });
  const token = userToken(42);

  const annual = await wCall(app, '/api/billing/checkout', { method: 'POST', token, body: { plan: 'annual' } });
  assert.equal(annual.status, 200);
  assert.equal(annual.json.amount_stars, 15000);
  assert.equal(annual.json.plan, 'annual');
  assert.equal(annual.json.days, 365);
  const sent = telegramCalls.at(-1);
  assert.equal(sent.body.currency, 'XTR');
  assert.equal(sent.body.prices[0].amount, 15000);
  assert.equal(JSON.parse(sent.body.payload).plan, 'annual');

  const monthly = await wCall(app, '/api/billing/checkout', { method: 'POST', token, body: {} });
  assert.equal(monthly.status, 200);
  assert.equal(monthly.json.amount_stars, 2000);
  assert.equal(monthly.json.plan, 'monthly');

  const bogus = await wCall(app, '/api/billing/checkout', { method: 'POST', token, body: { plan: 'lifetime' } });
  assert.equal(bogus.status, 400);
});

test('worker : webhook annuel avec cumul et anti-doublon, montant insuffisant refusé, legacy', async () => {
  const expiry10d = Date.parse(inDays(10));
  const { app } = makeWorker({
    subscriptions: {
      42: { telegram_user_id: '42', status: 'active', plan: 'weekly', expires_at: new Date(expiry10d).toISOString(), charge_id: 'old-charge' },
    },
  });
  const pay = (userId, plan, amount, chargeId) => wCall(app, '/api/billing/telegram-webhook', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': W_ENV.TELEGRAM_WEBHOOK_SECRET },
    body: {
      message: {
        from: { id: userId }, chat: { id: 1 },
        successful_payment: {
          currency: 'XTR', total_amount: amount,
          invoice_payload: JSON.stringify({ telegramUserId: String(userId), plan }),
          telegram_payment_charge_id: chargeId,
        },
      },
    },
  });
  const statusOf = async (id) => (await wCall(app, '/api/auth/status', { token: userToken(id) })).json;

  assert.equal((await pay(42, 'annual', 15000, 'ch-annual-1')).status, 200);
  let st = await statusOf(42);
  assert.equal(st.is_pro, true);
  assert.equal(st.subscription_plan, 'annual');
  const expectedExpiry = expiry10d + 365 * DAY;
  assert.ok(Math.abs(Date.parse(st.subscription_expires_at) - expectedExpiry) < 5000, 'cumul : expiration restante + 365 j');

  assert.equal((await pay(42, 'annual', 15000, 'ch-annual-1')).status, 200);
  st = await statusOf(42);
  assert.ok(Math.abs(Date.parse(st.subscription_expires_at) - expectedExpiry) < 5000, 'rejeu même charge_id : pas de double extension');

  assert.equal((await pay(43, 'annual', 2000, 'ch-cheap')).status, 200);
  assert.equal((await statusOf(43)).is_pro, false, 'montant insuffisant pour la formule : aucun accès');

  assert.equal((await pay(44, 'pro_monthly', 2000, 'ch-legacy')).status, 200);
  st = await statusOf(44);
  assert.equal(st.is_pro, true);
  assert.equal(st.subscription_plan, 'monthly', 'alias legacy normalisé');
  const legacyDays = (Date.parse(st.subscription_expires_at) - Date.now()) / DAY;
  assert.ok(legacyDays > 29.9 && legacyDays < 30.1, 'legacy : ~30 jours');

  assert.equal((await pay(45, 'lifetime', 999999, 'ch-unknown')).status, 200);
  assert.equal((await statusOf(45)).is_pro, false, 'formule inconnue dans le payload : aucun accès');

  // F2 : rejeux alternés — C1 (annuel) puis C2 (hebdo) crédités, puis
  // rejeu de C1 et de C2 : aucune extension supplémentaire.
  assert.equal((await pay(42, 'weekly', 500, 'ch-week-2')).status, 200);
  const afterWeekly = expiry10d + 372 * DAY;
  st = await statusOf(42);
  assert.ok(Math.abs(Date.parse(st.subscription_expires_at) - afterWeekly) < 5000, 'hebdo cumulé après annuel');
  assert.equal((await pay(42, 'annual', 15000, 'ch-annual-1')).status, 200);
  assert.equal((await pay(42, 'weekly', 500, 'ch-week-2')).status, 200);
  st = await statusOf(42);
  assert.ok(Math.abs(Date.parse(st.subscription_expires_at) - afterWeekly) < 5000, 'rejeux alternés sans effet');

  // F2 : webhook sans telegram_payment_charge_id => fail closed, aucun crédit.
  const noCharge = (amount) => wCall(app, '/api/billing/telegram-webhook', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': W_ENV.TELEGRAM_WEBHOOK_SECRET },
    body: {
      message: {
        from: { id: 47 }, chat: { id: 1 },
        successful_payment: {
          currency: 'XTR', total_amount: amount,
          invoice_payload: JSON.stringify({ telegramUserId: '47', plan: 'monthly' }),
        },
      },
    },
  });
  assert.equal((await noCharge(2000)).status, 200);
  assert.equal((await noCharge(2000)).status, 200);
  assert.equal((await statusOf(47)).is_pro, false, 'sans charge_id : aucun crédit, rejeu ou non');
});

test('worker F3 : dernier charge_id pré-listing traité, pas d\'éviction après 50 paiements', async () => {
  const expiry48 = Date.now() + 10 * DAY;
  const { app } = makeWorker({
    subscriptions: {
      48: { telegram_user_id: '48', status: 'active', plan: 'weekly', expires_at: new Date(expiry48).toISOString(), charge_id: 'C-PREFIX' },
    },
  });
  const pay = (userId, plan, amount, chargeId) => wCall(app, '/api/billing/telegram-webhook', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': W_ENV.TELEGRAM_WEBHOOK_SECRET },
    body: {
      message: {
        from: { id: userId }, chat: { id: 1 },
        successful_payment: {
          currency: 'XTR', total_amount: amount,
          invoice_payload: JSON.stringify({ telegramUserId: String(userId), plan }),
          telegram_payment_charge_id: chargeId,
        },
      },
    },
  });
  const statusOf = async (id) => (await wCall(app, '/api/auth/status', { token: userToken(id) })).json;

  // Rejeu du dernier paiement d'avant la liste appliquée : aucun crédit.
  assert.equal((await pay(48, 'weekly', 500, 'C-PREFIX')).status, 200);
  let st = await statusOf(48);
  assert.equal(Date.parse(st.subscription_expires_at), expiry48, 'C-PREFIX déjà traité via charge_id courant');
  // Nouveau paiement : crédité normalement (+7 j en cumul).
  assert.equal((await pay(48, 'weekly', 500, 'C-NEW')).status, 200);
  st = await statusOf(48);
  assert.ok(Math.abs(Date.parse(st.subscription_expires_at) - (expiry48 + 7 * DAY)) < 5000);
  // F4 : rejeu de C-PREFIX après C-NEW (charge_id courant remplacé) toujours bloqué.
  assert.equal((await pay(48, 'weekly', 500, 'C-PREFIX')).status, 200);
  st = await statusOf(48);
  assert.ok(Math.abs(Date.parse(st.subscription_expires_at) - (expiry48 + 7 * DAY)) < 5000, 'C-PREFIX toujours bloqué après C-NEW');

  // 55 paiements puis rejeu du premier : liste non bornée, toujours bloqué.
  for (let i = 1; i <= 55; i += 1) {
    assert.equal((await pay(49, 'weekly', 500, `C49-${i}`)).status, 200);
  }
  const before = (await statusOf(49)).subscription_expires_at;
  assert.equal((await pay(49, 'weekly', 500, 'C49-1')).status, 200);
  assert.equal((await statusOf(49)).subscription_expires_at, before, 'premier charge_id toujours dans la liste après 55 paiements');
});

test('worker : paiements éteints => données ouvertes aux invités (comportement historique)', async () => {
  const { app } = makeWorker({ env: { PAYMENTS_ENABLED: '0' } });
  assert.equal((await wCall(app, '/api/observatoire/overview')).status, 200);
});

test('refreshCore : recharge les fichiers cœur modifiés à distance, jamais les dirty locaux', async () => {
  const rows = {
    'lab-meta.json': JSON.stringify({ collectedAt: new Date().toISOString(), workerTick: 0 }),
    'store-meta.json': JSON.stringify({ settings: {}, subscriptions: { 42: { status: 'active', plan: 'annual', expires_at: inDays(30) } }, source_heartbeats: {} }),
    'lab-observations.json': JSON.stringify([]),
  };
  const fetchRows = async (url) => {
    const m = String(url).match(/key=in\.\(([^)]*)\)/);
    const keys = m ? m[1].split(',').map((k) => decodeURIComponent(k)) : [];
    return { ok: true, status: 200, json: async () => keys.filter((k) => rows[k] !== undefined).map((k) => ({ key: k, raw: rows[k] })) };
  };
  const store = new SupabaseBlobStore({ SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'eyJtest' }, fetchRows);
  await store.load();
  assert.equal(store.getJson('store-meta.json').subscriptions['42'].status, 'active');

  // Changement externe (autre isolat / seed manuel) : refreshCore l'importe.
  rows['store-meta.json'] = JSON.stringify({ settings: {}, subscriptions: { 42: { status: 'inactive', plan: 'annual', expires_at: inDays(30) } }, source_heartbeats: {} });
  const res1 = await store.refreshCore();
  assert.deepEqual(res1.refreshed, ['store-meta.json']);
  assert.equal(store.getJson('store-meta.json').subscriptions['42'].status, 'inactive', 'copie mémoire rechargée (parse invalidé)');

  // Dirty local : refreshCore ne doit pas l'écraser.
  store.setJson('store-meta.json', { settings: { x: 1 }, subscriptions: {}, source_heartbeats: {} });
  rows['store-meta.json'] = JSON.stringify({ settings: {}, subscriptions: { 42: { status: 'active' } }, source_heartbeats: {} });
  const res2 = await store.refreshCore();
  assert.deepEqual(res2.refreshed, []);
  assert.equal(store.getJson('store-meta.json').settings.x, 1, 'dirty local conservé');
});

test('worker : un changement externe d\'abonnement est vu à la requête suivante (refresh par requête)', async () => {
  const rows = {
    'lab-meta.json': JSON.stringify({ collectedAt: new Date().toISOString(), collectedDays: [dayStr(-1)], workerTick: 0 }),
    'store-meta.json': JSON.stringify({
      settings: {}, source_heartbeats: {},
      subscriptions: { 42: { telegram_user_id: '42', status: 'active', plan: 'owner', expires_at: inDays(365), charge_id: 'seed' } },
    }),
    'lab-observations.json': JSON.stringify([wObs(0, true), wObs(1, false)]),
  };
  const fetchRows = async (url) => {
    const m = String(url).match(/key=in\.\(([^)]*)\)/);
    const keys = m ? m[1].split(',').map((k) => decodeURIComponent(k)) : [];
    return { ok: true, status: 200, json: async () => keys.filter((k) => rows[k] !== undefined).map((k) => ({ key: k, raw: rows[k] })) };
  };
  const store = new SupabaseBlobStore({ SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'eyJtest' }, fetchRows);
  const app = createWorkerApp({
    env: { ...W_ENV, PAYMENTS_ENABLED: '1' },
    store,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: 'https://t.me/invoice/test' }) }),
    createFlashscoreClientImpl: () => ({
      enabled: true,
      status: () => ({ nom: 'flashscore', active: true, blocked: false }),
      blocked: () => false,
      collectDaily: async () => { throw new Error('collecte interdite en test'); },
      collectResults: async () => { throw new Error('collecte interdite en test'); },
    }),
  });

  assert.equal((await wCall(app, '/api/observatoire/overview', { token: userToken(42) })).status, 200, 'abonné seedé lu');

  // Révocation externe (comme le seed/désactivation manuel en Supabase).
  rows['store-meta.json'] = JSON.stringify({
    settings: {}, source_heartbeats: {},
    subscriptions: { 42: { telegram_user_id: '42', status: 'inactive', plan: 'owner', expires_at: inDays(365), charge_id: 'seed' } },
  });
  const after = await wCall(app, '/api/observatoire/overview', { token: userToken(42) });
  assert.equal(after.status, 200, 'révocation externe : accès public maintenu (retardé)');
  assert.equal(after.json.retard?.actif, true, 'révocation externe visible dès la requête suivante (vue retardée)');
  assert.equal(after.json.observations, 0, 'révocation externe : plus de temps réel');
});

/* ---------------- Express (server.js) ---------------- */

function sObs() {
  const side = (label, probPct, odds) => ({ label, probPct, odds: [odds], consensusOdds: odds, bookmaker: 'Book' });
  return {
    fixtureId: 101, date: dayStr(-1), league: 'Ligue A', home: 'Home', away: 'Away',
    results: { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0 },
    markets: {
      '1x2': [side('1', 60, 1.7), side('X', 25, 4), side('2', 15, 6)],
      btts: [side('Oui', 65, 1.9), side('Non', 35, 2.2)],
      'half-time': [side('1', 50, 2), side('X', 30, 3.2), side('2', 20, 5)],
      'over-under-1-5': [side('Over', 70, 1.4), side('Under', 30, 3)],
      'over-under-2-5': [side('Under', 55, 1.9), side('Over', 25, 3.8)],
      'over-under-3-5': [side('Under', 75, 1.3), side('Over', 25, 3)],
    },
    signature: { code: '1 | Oui | 1 | G2', complet: true, flags: { ft: true, btts: true, ht: true, goals: false }, version: 'lab-v2:test' },
    intensity: 'forte',
    concordance: { convergences: 2, neutrals: 1, contradictions: 0, unavailable: 0 },
    source: 'flashscore',
    capturedAt: new Date().toISOString(),
    firstCapturedAt: new Date().toISOString(),
  };
}

async function makeServerApp({ paymentsEnabled = 1 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-proplans-'));
  const calibration = new CalibrationStore(path.join(dir, 'observations.json'));
  const cfg = {
    port: 0,
    adminPasscode: 'test-admin-secret-123',
    paymentsEnabled,
    telegramWebhookSecret: 'wh-secret-test',
    telegramBotToken: 'token-test',
  };
  const alerts = new TelegramAlerts({ cfg, calibration, sendMessage: async () => {} });
  const labStore = {
    observationsPath: path.join(dir, 'lab-observations.json'),
    metaPath: path.join(dir, 'lab-meta.json'),
    observations: [sObs()],
    meta: {},
  };
  const app = createApp({ cfg, calibration, alerts, labStore });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, calibration, base, close };
}

async function sGet(base, pathName, token) {
  const res = await fetch(`${base}${pathName}`, token ? { headers: { Authorization: `Bearer ${token}` } } : {});
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('express : statut pro_plans, gating 403/200, checkout hebdo, webhook annuel cumulatif', async () => {
  const { calibration, base, close } = await makeServerApp({ paymentsEnabled: 1 });
  const originalFetch = globalThis.fetch;
  const telegramCalls = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).includes('api.telegram.org')) {
      telegramCalls.push({ url: String(url), body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: 'https://t.me/invoice/test' }) };
    }
    return originalFetch(url, opts);
  };
  try {
    const guestStatus = await sGet(base, '/api/auth/status');
    assert.deepEqual(guestStatus.json.pro_plans, EXPECTED_PLANS);
    assert.equal(guestStatus.json.pro_price_stars, 2000);

    const guestOv = await sGet(base, '/api/observatoire/overview');
    assert.equal(guestOv.status, 200, 'invité : données publiques accessibles');
    assert.equal(guestOv.json.retard?.actif, true, 'invité : vue retardée de 48 h');
    assert.equal(guestOv.json.observations, 0, 'invité : les matchs récents (<48 h) sont masqués');
    const upperOv = await sGet(base, '/API/LAB/V2/OVERVIEW');
    assert.equal(upperOv.status, 200, 'F1 : chemin en majuscules sert la même vue publique');
    assert.equal(upperOv.json.retard?.actif, true, 'F1 : vue publique retardée');
    const noSubOv = await sGet(base, '/api/observatoire/overview', userToken(43));
    assert.equal(noSubOv.status, 200, 'sans abonnement : données publiques accessibles');
    assert.equal(noSubOv.json.retard?.actif, true, 'sans abonnement : vue retardée');

    // Abonné 42 : hebdo actif encore 10 jours, puis achat annuel par webhook.
    const expiry10d = Date.now() + 10 * DAY;
    calibration.upsertSubscription({
      telegramUserId: '42', status: 'active', plan: 'weekly',
      expiresAt: new Date(expiry10d).toISOString(), chargeId: 'old-charge',
    });
    const subOv = await sGet(base, '/api/observatoire/overview', userToken(42));
    assert.equal(subOv.status, 200, 'abonné actif');
    assert.equal(subOv.json.retard, undefined, 'abonné : temps réel');
    assert.equal(subOv.json.observations, 1, 'abonné : toutes les observations');

    // Checkout hebdomadaire : facture simulée côté Telegram.
    const checkoutRes = await fetch(`${base}/api/billing/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken(42)}` },
      body: JSON.stringify({ plan: 'weekly' }),
    });
    const checkoutJson = await checkoutRes.json();
    assert.equal(checkoutRes.status, 200);
    assert.equal(checkoutJson.amount_stars, 500);
    assert.equal(checkoutJson.plan, 'weekly');
    assert.equal(telegramCalls.at(-1).body.prices[0].amount, 500);
    assert.equal(JSON.parse(telegramCalls.at(-1).body.payload).plan, 'weekly');

    // Webhook annuel : cumul sur les 10 jours restants.
    const whBody = {
      message: {
        from: { id: 42 }, chat: { id: 1 },
        successful_payment: {
          currency: 'XTR', total_amount: 15000,
          invoice_payload: JSON.stringify({ telegramUserId: '42', plan: 'annual' }),
          telegram_payment_charge_id: 'ch-express-1',
        },
      },
    };
    const postWebhook = () => fetch(`${base}/api/billing/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'wh-secret-test' },
      body: JSON.stringify(whBody),
    });
    assert.equal((await postWebhook()).status, 200);
    let sub = calibration.getSubscription('42');
    assert.equal(sub.plan, 'annual');
    assert.ok(Math.abs(Date.parse(sub.expires_at) - (expiry10d + 365 * DAY)) < 5000, 'cumul express');

    assert.equal((await postWebhook()).status, 200);
    sub = calibration.getSubscription('42');
    assert.ok(Math.abs(Date.parse(sub.expires_at) - (expiry10d + 365 * DAY)) < 5000, 'anti-doublon express');

    // F2 express : rejeux alternés (annuel C1 déjà crédité, hebdo C2, rejeu C1/C2).
    const postPayment = (userId, plan, amount, chargeId) => fetch(`${base}/api/billing/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'wh-secret-test' },
      body: JSON.stringify({
        message: {
          from: { id: userId }, chat: { id: 1 },
          successful_payment: {
            currency: 'XTR', total_amount: amount,
            invoice_payload: JSON.stringify({ telegramUserId: String(userId), plan }),
            ...(chargeId ? { telegram_payment_charge_id: chargeId } : {}),
          },
        },
      }),
    });
    assert.equal((await postPayment(42, 'weekly', 500, 'ch-express-2')).status, 200);
    sub = calibration.getSubscription('42');
    assert.ok(Math.abs(Date.parse(sub.expires_at) - (expiry10d + 372 * DAY)) < 5000, 'hebdo cumulé express');
    assert.equal((await postPayment(42, 'annual', 15000, 'ch-express-1')).status, 200);
    assert.equal((await postPayment(42, 'weekly', 500, 'ch-express-2')).status, 200);
    sub = calibration.getSubscription('42');
    assert.ok(Math.abs(Date.parse(sub.expires_at) - (expiry10d + 372 * DAY)) < 5000, 'rejeux alternés express sans effet');

    // F2 express : sans charge_id, aucun crédit.
    assert.equal((await postPayment(46, 'monthly', 2000, null)).status, 200);
    assert.equal(calibration.getSubscription('46'), null, 'sans charge_id express : aucun abonnement');

    // F3 express : rejeu du dernier charge_id d'avant la liste = aucun crédit.
    const expiry48 = Date.now() + 10 * DAY;
    calibration.upsertSubscription({
      telegramUserId: '48', status: 'active', plan: 'weekly',
      expiresAt: new Date(expiry48).toISOString(), chargeId: 'C-PREFIX',
    });
    assert.equal((await postPayment(48, 'weekly', 500, 'C-PREFIX')).status, 200);
    assert.equal(Date.parse(calibration.getSubscription('48').expires_at), expiry48, 'C-PREFIX express déjà traité');
    // F4 express : C-NEW crédité (+7 j), puis rejeu de C-PREFIX toujours bloqué.
    assert.equal((await postPayment(48, 'weekly', 500, 'C-NEW')).status, 200);
    assert.equal((await postPayment(48, 'weekly', 500, 'C-PREFIX')).status, 200);
    assert.ok(Math.abs(Date.parse(calibration.getSubscription('48').expires_at) - (expiry48 + 7 * DAY)) < 5000, 'C-PREFIX express bloqué après C-NEW');
  } finally {
    globalThis.fetch = originalFetch;
    await close();
  }
});

test('express : paiements éteints => invité lit les données (historique)', async () => {
  const { base, close } = await makeServerApp({ paymentsEnabled: 0 });
  try {
    assert.equal((await sGet(base, '/api/observatoire/overview')).status, 200);
    const st = await sGet(base, '/api/auth/status');
    assert.equal(st.json.payments_enabled, false);
    assert.equal(st.json.is_pro, true);
  } finally {
    await close();
  }
});
