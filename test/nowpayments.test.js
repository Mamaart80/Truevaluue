// Paiement crypto NOWPayments : signature IPN ( épinglée sur le JSON
// trié récursivement), décision de crédit (finished seul, anti-rejeu),
// grâce de 3 jours dans les stores, rappels d'échéance, checkout et IPN
// en parité Express/Worker. Aucun réseau : IPN auto-signés en local,
// fournisseurs simulés (fetchImpl Worker / fetch global Express).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  PRO_GRACE_MS,
  buildCryptoPlans,
  buildOrderId,
  computeIpnSignature,
  cryptoPlanById,
  evaluateIpnPayload,
  nextExpiryAfterCredit,
  nowPaymentsBaseUrl,
  parseOrderId,
  sortObjectDeep,
  verifyIpnSignature,
} from '../src/nowpayments.js';
import { dueExpiryWindow, expiryReminderText, sendDueExpiryReminders } from '../src/expiryReminders.js';
import { CalibrationStore } from '../src/calibration.js';
import { TelegramAlerts } from '../src/telegramAlerts.js';
import { signSessionToken } from '../src/auth.js';
import { createApp } from '../server.js';
import { cfgFromEnv, createWorkerApp } from '../worker/index.js';
import { MemoryBlobStore, MiniSettings } from '../worker/store.js';

process.env.SESSION_SECRET = 'test-session-secret-nowpayments-0123456789';

const DAY = 86_400_000;
const IPN_SECRET = 'ipn-secret-test-nowpayments';
const userToken = (id) => signSessionToken({ role: 'user', telegramUserId: String(id), isPro: false });

/* ---------------- Seam A : signature + décision pure ---------------- */

test('signature IPN : HMAC-SHA512 du JSON trié récursivement (épinglé)', () => {
  const payload = { b: 2, a: { d: 4, c: 3 }, arr: [{ z: 1, y: 2 }] };
  const sorted = '{"a":{"c":3,"d":4},"arr":[{"y":2,"z":1}],"b":2}';
  const expected = crypto.createHmac('sha512', 'secret-epingle').update(sorted).digest('hex');
  assert.equal(computeIpnSignature(payload, 'secret-epingle'), expected);
  assert.deepEqual(sortObjectDeep(payload), JSON.parse(sorted));
  assert.equal(verifyIpnSignature(payload, expected, 'secret-epingle'), true);
  assert.equal(verifyIpnSignature(payload, expected.toUpperCase(), 'secret-epingle'), true, 'hex majuscules accepté');
  assert.equal(verifyIpnSignature({ ...payload, b: 3 }, expected, 'secret-epingle'), false, 'payload altéré refusé');
  assert.equal(verifyIpnSignature(payload, expected, 'autre-secret'), false, 'mauvais secret refusé');
  assert.equal(verifyIpnSignature(payload, '', 'secret-epingle'), false);
  assert.equal(verifyIpnSignature(payload, expected, ''), false);
  assert.equal(verifyIpnSignature(null, expected, 'secret-epingle'), false);
});

test('formules crypto : défauts USD 6.5/26/190, surcharges env, repli si invalide', () => {
  assert.deepEqual(buildCryptoPlans({}), [
    { id: 'weekly', days: 7, priceUsd: 6.5, priceCurrency: 'usd' },
    { id: 'monthly', days: 30, priceUsd: 26, priceCurrency: 'usd' },
    { id: 'annual', days: 365, priceUsd: 190, priceCurrency: 'usd' },
  ]);
  assert.equal(buildCryptoPlans({ nowPaymentsPriceMonthlyUsd: 30 })[1].priceUsd, 30);
  assert.equal(buildCryptoPlans({ nowPaymentsPriceMonthlyUsd: 0 })[1].priceUsd, 26, 'zéro -> défaut (fail-safe)');
  assert.equal(buildCryptoPlans({ nowPaymentsPriceMonthlyUsd: 'abc' })[1].priceUsd, 26, 'non numérique -> défaut');
  assert.equal(cryptoPlanById({}, 'pro_monthly').id, 'monthly');
  assert.equal(cryptoPlanById({}, 'lifetime'), null);
  assert.equal(nowPaymentsBaseUrl({ nowPaymentsSandbox: true }), 'https://api-sandbox.nowpayments.io');
  assert.equal(nowPaymentsBaseUrl({}), 'https://api.nowpayments.io');
  assert.deepEqual(parseOrderId(buildOrderId('42', 'annual', 'abc-def')), {
    telegramUserId: '42', planId: 'annual', nonce: 'abcdef', promoCode: null,
  });
  assert.equal(parseOrderId('commande-42'), null);
});

test('evaluateIpnPayload : finished crédite, tout le reste ignore', () => {
  const finished = {
    payment_status: 'finished',
    order_id: buildOrderId('42', 'monthly', 'nonce1'),
    payment_id: 12345,
    price_amount: 26,
    price_currency: 'usd',
  };
  const credit = evaluateIpnPayload(finished, {});
  assert.equal(credit.action, 'credit');
  assert.equal(credit.telegramUserId, '42');
  assert.equal(credit.plan.id, 'monthly');
  assert.equal(credit.chargeId, 'np:12345');

  assert.equal(evaluateIpnPayload({ ...finished, price_amount: '26' }, {}).action, 'credit', 'montant texte accepté');
  assert.equal(evaluateIpnPayload({ ...finished, payment_status: 'FINISHED' }, {}).action, 'credit', 'statut insensible à la casse');
  assert.deepEqual(
    evaluateIpnPayload({ ...finished, payment_status: 'partially_paid' }, {}),
    { action: 'ignore', reason: 'status_partially_paid' },
    'partiel seul : jamais de crédit'
  );
  assert.equal(evaluateIpnPayload({ ...finished, payment_status: 'confirmed' }, {}).action, 'ignore');
  assert.equal(evaluateIpnPayload({ ...finished, payment_status: 'confirming' }, {}).action, 'ignore');
  assert.equal(evaluateIpnPayload({ ...finished, price_amount: 25 }, {}).reason, 'amount_mismatch');
  assert.equal(evaluateIpnPayload({ ...finished, price_currency: 'eur' }, {}).reason, 'currency_mismatch');
  assert.equal(evaluateIpnPayload({ ...finished, order_id: 'inconnu' }, {}).reason, 'order_id_illisible');
  assert.equal(evaluateIpnPayload({ ...finished, payment_id: undefined }, {}).reason, 'missing_payment_id');
  assert.equal(evaluateIpnPayload({}, {}).reason, 'missing_status');
});

test('nextExpiryAfterCredit : cumul sur le temps restant, base maintenant sinon', () => {
  const now = Date.parse('2026-01-01T00:00:00.000Z');
  const monthly = cryptoPlanById({}, 'monthly');
  const future = { expires_at: new Date(now + 10 * DAY).toISOString() };
  assert.equal(nextExpiryAfterCredit(future, monthly, now), new Date(now + 40 * DAY).toISOString());
  const past = { expires_at: new Date(now - DAY).toISOString() };
  assert.equal(nextExpiryAfterCredit(past, monthly, now), new Date(now + 30 * DAY).toISOString(), 'grâce consommée non recréditée');
  assert.equal(nextExpiryAfterCredit(null, monthly, now), new Date(now + 30 * DAY).toISOString());
});

/* ---------------- Seam D : grâce dans les stores ---------------- */

test('grâce 3 j : Express (CalibrationStore) + Worker (MiniSettings)', () => {
  const check = (get, label) => {
    assert.equal(get('g-future').active, true, `${label} futur actif`);
    assert.equal(get('g-grace').active, true, `${label} expiré hier : grâce active`);
    assert.equal(get('g-expired').active, false, `${label} expiré depuis 4 j : inactif`);
    assert.equal(get('g-inactive').active, false, `${label} statut inactif`);
  };
  const at = (deltaDays) => new Date(Date.now() + deltaDays * DAY).toISOString();
  const seeds = {
    'g-future': { telegram_user_id: 'g-future', status: 'active', plan: 'monthly', expires_at: at(5) },
    'g-grace': { telegram_user_id: 'g-grace', status: 'active', plan: 'monthly', expires_at: at(-1) },
    'g-expired': { telegram_user_id: 'g-expired', status: 'active', plan: 'monthly', expires_at: at(-4) },
    'g-inactive': { telegram_user_id: 'g-inactive', status: 'inactive', plan: 'monthly', expires_at: at(5) },
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-grace-'));
  try {
    const store = new CalibrationStore(path.join(dir, 'observations.json'));
    for (const row of Object.values(seeds)) {
      store.upsertSubscription({
        telegramUserId: row.telegram_user_id, status: row.status, plan: row.plan,
        expiresAt: row.expires_at, chargeId: 'seed',
      });
    }
    check((id) => store.getSubscription(id), 'express');
    assert.equal(store.listSubscriptions().length, 4);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const mini = new MiniSettings(new MemoryBlobStore({
    'store-meta.json': { settings: {}, subscriptions: seeds, source_heartbeats: {} },
  }));
  check((id) => mini.getSubscription(id), 'worker');
  assert.equal(mini.listSubscriptions().length, 4);
  assert.ok(PRO_GRACE_MS === 3 * DAY);
});

/* ---------------- Rappels d'échéance (pur) ---------------- */

test('rappels : fenêtres J-3/J-1/grâce, déduplication, chat inconnu, heures calmes', async () => {
  const now = Date.now();
  const sub = (id, expiresMs, status = 'active') => ({
    telegram_user_id: id, status, plan: 'monthly', expires_at: new Date(expiresMs).toISOString(),
  });
  assert.equal(dueExpiryWindow(sub('1', now + 2 * DAY), now), 'j3');
  assert.equal(dueExpiryWindow(sub('1', now + 12 * 3_600_000), now), 'j1');
  assert.equal(dueExpiryWindow(sub('1', now - 2.5 * DAY), now), 'grace-j1');
  assert.equal(dueExpiryWindow(sub('1', now - 4 * DAY), now), null, 'au-delà de la grâce');
  assert.equal(dueExpiryWindow(sub('1', now + DAY, 'inactive'), now), null);
  assert.equal(dueExpiryWindow(sub('1', now + 10 * DAY), now), null, 'trop tôt');
  assert.ok(expiryReminderText('j3', sub('1', now + 2 * DAY)).includes('expire le'));

  const markers = new Map();
  const sent = [];
  const deps = {
    getMarker: (k) => markers.get(k) || null,
    claimMarker: (k, v) => { markers.set(k, v); return true; },
    sendToUser: async (uid, text) => { sent.push({ uid, text }); return { ok: true }; },
  };
  const subs = [sub('1', now + 2 * DAY), sub('2', now - 2.5 * DAY)];
  const r1 = await sendDueExpiryReminders({ subscriptions: subs, now, ...deps });
  assert.deepEqual(r1.map((r) => r.action), ['telegram', 'telegram']);
  assert.equal(sent.length, 2);
  const r2 = await sendDueExpiryReminders({ subscriptions: subs, now, ...deps });
  assert.deepEqual(r2.map((r) => r.action), ['deja_envoye', 'deja_envoye'], 'déduplication par échéance');
  assert.equal(sent.length, 2, 'aucun renvoi');

  // Renouvellement repousse l'échéance : nouvelles fenêtres, nouvel envoi.
  const renewed = [sub('1', now + 40 * DAY), sub('3', now + 12 * 3_600_000)];
  const r3 = await sendDueExpiryReminders({
    subscriptions: renewed, now, ...deps,
    sendToUser: async (uid) => (uid === '3' ? { ok: false, reason: 'chat inconnu' } : { ok: true }),
  });
  assert.deepEqual(r3.map((r) => [r.userId, r.action]), [['3', 'in_app']], 'chat inconnu = in-app, pas de marque');
  const r4 = await sendDueExpiryReminders({
    subscriptions: renewed, now, ...deps,
    sendToUser: async () => ({ ok: false, reason: 'heures calmes' }),
  });
  assert.deepEqual(r4.map((r) => r.action), ['reporte'], 'heures calmes : reporté sans marque');
});

/* ---------------- Seam C : Worker HTTP ---------------- */

const W_ENV = {
  ADMIN_PASSCODE: 'admin-pass-test',
  SESSION_SECRET: 'test-session-secret-nowpayments-0123456789',
  TELEGRAM_BOT_TOKEN: 'token-test',
  TELEGRAM_WEBHOOK_SECRET: 'wh-secret-test',
  PUBLIC_BASE_URL: 'https://worker.example.test',
  PAYMENTS_ENABLED: '1',
  NOWPAYMENTS_ENABLED: '1',
  NOWPAYMENTS_API_KEY: 'sandbox-key',
  NOWPAYMENTS_IPN_SECRET: IPN_SECRET,
  NOWPAYMENTS_SANDBOX: '1',
};

function makeWorker({ env = {}, subscriptions = {}, providerCalls = [] } = {}) {
  const store = new MemoryBlobStore({
    'lab-observations.json': [],
    'lab-meta.json': {},
    'store-meta.json': { settings: {}, subscriptions, source_heartbeats: {} },
  });
  const app = createWorkerApp({
    env: { ...W_ENV, ...env },
    store,
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('nowpayments.io')) {
        providerCalls.push({ url: u, headers: opts.headers || {}, body: JSON.parse(opts.body) });
        return { ok: true, status: 200, json: async () => ({ id: 'inv-1', invoice_url: 'https://sandbox.nowpayments.io/payment/?iid=1' }) };
      }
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

test('worker : cfg NOWPayments par défaut (éteint, sandbox off, prix USD)', () => {
  const cfg = cfgFromEnv({});
  assert.equal(cfg.nowPaymentsEnabled, false);
  assert.equal(cfg.nowPaymentsSandbox, false);
  assert.equal(cfg.nowPaymentsApiKey, null);
  assert.equal(cfg.nowPaymentsPriceWeekUsd, 6.5);
  assert.equal(cfg.nowPaymentsPriceMonthlyUsd, 26);
      assert.equal(cfg.nowPaymentsPriceYearUsd, 190);
});

test('worker : checkout crypto sandbox (401/410/200) et IPN finished cumulatif anti-rejeu', async () => {
  const providerCalls = [];
  const expiry10d = Date.now() + 10 * DAY;
  const { app } = makeWorker({
    providerCalls,
    subscriptions: {
      42: { telegram_user_id: '42', status: 'active', plan: 'weekly', expires_at: new Date(expiry10d).toISOString(), charge_id: 'np:old' },
    },
  });
  const statusOf = async (id) => (await wCall(app, '/api/auth/status', { token: userToken(id) })).json;

  assert.equal((await wCall(app, '/api/billing/crypto/checkout', { method: 'POST', body: {} })).status, 401, 'non authentifié');
  const co = await wCall(app, '/api/billing/crypto/checkout', { method: 'POST', token: userToken(42), body: { plan: 'monthly' } });
  assert.equal(co.status, 200);
  assert.equal(co.json.plan, 'monthly');
  assert.equal(co.json.price_usd, 26);
  assert.equal(co.json.sandbox, true);
  assert.ok(co.json.invoice_url.includes('sandbox.nowpayments.io'));
  const sent = providerCalls.at(-1);
  assert.ok(sent.url.startsWith('https://api-sandbox.nowpayments.io/v1/invoice'));
  assert.equal(sent.headers['x-api-key'], 'sandbox-key');
  assert.equal(sent.body.price_amount, 26);
  assert.equal(sent.body.price_currency, 'usd');
  assert.equal(sent.body.ipn_callback_url, 'https://worker.example.test/api/billing/nowpayments-ipn');
  assert.equal(parseOrderId(sent.body.order_id).telegramUserId, '42');

  const ipn = (payload, secret = IPN_SECRET) => wCall(app, '/api/billing/nowpayments-ipn', {
    method: 'POST',
    headers: { 'x-nowpayments-sig': computeIpnSignature(payload, secret) },
    body: payload,
  });
  const finished = {
    payment_status: 'finished', payment_id: 9001,
    order_id: buildOrderId('42', 'monthly', 'noncew1'),
    price_amount: 26, price_currency: 'usd', pay_currency: 'btc',
  };
  assert.equal((await ipn(finished, 'mauvais-secret')).status, 401, 'signature invalide');
  assert.equal((await ipn({ ...finished, payment_status: 'partially_paid', payment_id: 9002 })).json.ignored, true, 'partiel ignoré');
  assert.equal((await ipn(finished)).json.credited, true);
  let st = await statusOf(42);
  assert.equal(st.is_pro, true);
  assert.equal(st.subscription_plan, 'monthly');
  assert.ok(Math.abs(Date.parse(st.subscription_expires_at) - (expiry10d + 30 * DAY)) < 5000, 'cumul +30 j sur 10 j restants');

  const again = await ipn(finished);
  assert.equal(again.json.credited, false, 'rejeu même payment_id');
  st = await statusOf(42);
  assert.ok(Math.abs(Date.parse(st.subscription_expires_at) - (expiry10d + 30 * DAY)) < 5000, 'pas de double extension');

  const cheap = await ipn({
    payment_status: 'finished', payment_id: 9003,
    order_id: buildOrderId('43', 'monthly', 'noncew2'),
    price_amount: 1, price_currency: 'usd',
  });
  assert.equal(cheap.json.reason, 'amount_mismatch');
  assert.equal((await statusOf(43)).is_pro, false, 'montant insuffisant malgré signature valide');

  const disabled = makeWorker({ env: { NOWPAYMENTS_ENABLED: '0' } });
  assert.equal((await wCall(disabled.app, '/api/billing/crypto/checkout', { method: 'POST', token: userToken(42), body: {} })).status, 410, 'crypto éteint');
  assert.equal((await wCall(disabled.app, '/api/billing/nowpayments-ipn', { method: 'POST', body: finished })).status, 503, 'IPN dormant si éteint');
});

/* ---------------- Seam B : Express HTTP ---------------- */

async function makeServerApp({ cfgOverrides = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-nowpay-'));
  const calibration = new CalibrationStore(path.join(dir, 'observations.json'));
  const cfg = {
    port: 0,
    adminPasscode: 'test-admin-secret-123',
    paymentsEnabled: 1,
    telegramWebhookSecret: 'wh-secret-test',
    telegramBotToken: 'token-test',
    publicBaseUrl: 'https://express.example.test',
    nowPaymentsEnabled: true,
    nowPaymentsApiKey: 'sandbox-key',
    nowPaymentsIpnSecret: IPN_SECRET,
    nowPaymentsSandbox: true,
    ...cfgOverrides,
  };
  const alerts = new TelegramAlerts({ cfg, calibration, sendMessage: async () => {} });
  const labStore = {
    observationsPath: path.join(dir, 'lab-observations.json'),
    metaPath: path.join(dir, 'lab-meta.json'),
    observations: [],
    meta: {},
  };
  const app = createApp({ cfg, calibration, alerts, labStore });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    await new Promise((resolve) => server.close(resolve));
    try { calibration.close(); } catch { /* déjà fermé */ }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, calibration, base, close };
}

test('express : checkout crypto sandbox et IPN finished anti-rejeu', async () => {
  const { calibration, base, close } = await makeServerApp();
  const originalFetch = globalThis.fetch;
  const providerCalls = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).includes('nowpayments.io')) {
      providerCalls.push({ url: String(url), headers: opts.headers || {}, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ id: 'inv-9', invoice_url: 'https://sandbox.nowpayments.io/payment/?iid=9' }) };
    }
    return originalFetch(url, opts);
  };
  try {
    const noAuth = await fetch(`${base}/api/billing/crypto/checkout`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    });
    assert.equal(noAuth.status, 401);
    const co = await fetch(`${base}/api/billing/crypto/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken(42)}` },
      body: JSON.stringify({ plan: 'weekly' }),
    });
    const coJson = await co.json();
    assert.equal(co.status, 200);
    assert.equal(coJson.price_usd, 6.5);
    assert.equal(coJson.sandbox, true);
    const sent = providerCalls.at(-1);
    assert.ok(sent.url.startsWith('https://api-sandbox.nowpayments.io/v1/invoice'));
    assert.equal(sent.body.price_amount, 6.5);
    assert.equal(parseOrderId(sent.body.order_id).telegramUserId, '42');

    const ipn = (payload, secret = IPN_SECRET) => fetch(`${base}/api/billing/nowpayments-ipn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nowpayments-sig': computeIpnSignature(payload, secret) },
      body: JSON.stringify(payload),
    });
    const finished = {
      payment_status: 'finished', payment_id: 7001,
      order_id: buildOrderId('42', 'weekly', 'nonces1'),
      price_amount: 6.5, price_currency: 'usd',
    };
    assert.equal((await ipn(finished, 'mauvais')).status, 401, 'signature invalide');
    const partial = await ipn({ ...finished, payment_status: 'partially_paid', payment_id: 7002 });
    assert.equal(partial.status, 200);
    assert.equal(calibration.getSubscription('42'), null, 'partiel : aucun abonnement');
    const ok1 = await ipn(finished);
    assert.equal((await ok1.json()).credited, true);
    const sub1 = calibration.getSubscription('42');
    assert.equal(sub1.plan, 'weekly');
    assert.equal(sub1.active, true);
    assert.ok(Math.abs(Date.parse(sub1.expires_at) - (Date.now() + 7 * DAY)) < 5000);
    const ok2 = await ipn(finished);
    assert.equal((await ok2.json()).credited, false, 'rejeu refusé');
    assert.equal(calibration.getSubscription('42').expires_at, sub1.expires_at);

    const stRes = await fetch(`${base}/api/auth/status`, { headers: { Authorization: `Bearer ${userToken(42)}` } });
    const st = await stRes.json();
    assert.equal(st.nowpayments_enabled, true);
    assert.deepEqual(st.crypto_plans.map((p) => p.priceUsd), [6.5, 26, 190]);
    assert.ok(st.subscription_grace_until > st.subscription_expires_at, 'grâce exposée au statut');
  } finally {
    globalThis.fetch = originalFetch;
    await close();
  }
});

test('express : crypto éteint (410 checkout, 503 IPN), clés absentes (503)', async () => {
  const off = await makeServerApp({ cfgOverrides: { nowPaymentsEnabled: false } });
  try {
    const co = await fetch(`${off.base}/api/billing/crypto/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken(1)}` },
      body: JSON.stringify({}),
    });
    assert.equal(co.status, 410);
    const ipnRes = await fetch(`${off.base}/api/billing/nowpayments-ipn`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payment_status: 'finished' }),
    });
    assert.equal(ipnRes.status, 503);
  } finally {
    await off.close();
  }
  const noKeys = await makeServerApp({ cfgOverrides: { nowPaymentsApiKey: null, nowPaymentsIpnSecret: null } });
  try {
    const co = await fetch(`${noKeys.base}/api/billing/crypto/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken(1)}` },
      body: JSON.stringify({}),
    });
    assert.equal(co.status, 503);
  } finally {
    await noKeys.close();
  }
});
