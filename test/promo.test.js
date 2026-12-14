// Codes promo + affiliation : montants remisés, jours gratuits,
// attribution premier-gagne, commission 20 % / 180 j (une seule fois par
// paiement crédité), administration. Parité Express/Worker, aucun réseau
// réel (fournisseurs simulés, IPN auto-signés).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  AFFILIATE_WINDOW_MS,
  affiliateCodeForUserId,
  affiliateIdFromCode,
  affiliateIdFromStartParam,
  affiliateStartParam,
  commissionAmount,
  createPromoService,
  discountedStars,
  discountedUsd,
  isWithinAffiliateWindow,
  normalizePromoCode,
  validatePromoInput,
} from '../src/promo.js';
import { computeIpnSignature, parseOrderId } from '../src/nowpayments.js';
import { CalibrationStore } from '../src/calibration.js';
import { TelegramAlerts } from '../src/telegramAlerts.js';
import { signSessionToken } from '../src/auth.js';
import { createApp } from '../server.js';
import { createWorkerApp } from '../worker/index.js';
import { MemoryBlobStore } from '../worker/store.js';

process.env.SESSION_SECRET = 'test-session-secret-promo-0123456789abcdef';

const DAY = 86_400_000;
const IPN_SECRET = 'ipn-secret-test-promo';
const userToken = (id) => signSessionToken({ role: 'user', telegramUserId: String(id), isPro: false });

/* ---------------- Seam A : pur ---------------- */

test('codes affiliés auto-dérivés : aller-retour, formats acceptés, invalides rejetés', () => {
  const code = affiliateCodeForUserId('123456789');
  assert.ok(code.startsWith('AFF-'));
  assert.equal(affiliateIdFromCode(code), '123456789');
  assert.equal(affiliateIdFromCode(code.toLowerCase()), '123456789');
  assert.equal(affiliateIdFromCode(`aff_${code.slice(4).toLowerCase()}`), '123456789');
  assert.equal(affiliateIdFromCode(code.slice(4)), '123456789');
  const sp = affiliateStartParam('123456789');
  assert.equal(affiliateIdFromStartParam(sp), '123456789');
  assert.equal(affiliateIdFromStartParam('autre_chose'), null);
  assert.equal(affiliateIdFromCode('AFF-!!!'), null);
  assert.equal(affiliateIdFromCode(''), null);
  assert.equal(affiliateCodeForUserId('abc'), null);
});

test('validation promo : formats, bornes, expiration, préfixe réservé', () => {
  assert.equal(normalizePromoCode(' bienvenue20 '), 'BIENVENUE20');
  assert.equal(normalizePromoCode('ab'), null);
  assert.equal(validatePromoInput({ code: 'PROMO20', type: 'percent', value: 20 }).ok, true);
  assert.equal(validatePromoInput({ code: 'PROMO91', type: 'percent', value: 91 }).ok, false, '% > 90 refusé');
  assert.equal(validatePromoInput({ code: 'PROMO0', type: 'percent', value: 0 }).ok, false);
  assert.equal(validatePromoInput({ code: 'JOURS7', type: 'free_days', value: 7 }).ok, true);
  assert.equal(validatePromoInput({ code: 'JOURS3651', type: 'free_days', value: 3651 }).ok, false);
  assert.equal(validatePromoInput({ code: 'AFF-XXX', type: 'percent', value: 10 }).ok, false, 'préfixe affilié réservé');
  assert.equal(validatePromoInput({ code: 'X'.repeat(40), type: 'percent', value: 10 }).ok, false);
  assert.equal(validatePromoInput({ code: 'PROMO20', type: 'percent', value: 20, maxUses: -1 }).ok, false);
  assert.equal(validatePromoInput({ code: 'PROMO20', type: 'percent', value: 20, expiresAt: '2000-01-01' }).ok, false, 'expiration passée');
  const future = validatePromoInput({ code: 'PROMO20', type: 'percent', value: 20, expiresAt: new Date(Date.now() + DAY).toISOString().slice(0, 10) });
  assert.equal(future.ok, true);
  assert.ok(future.record.expiresAt.endsWith('T23:59:59.999Z'), 'date seule = fin de journée');
});

test('remises et commissions : arrondis Stars/USD, fenêtre 180 j', () => {
  assert.equal(discountedStars(2000, 20), 1600);
  assert.equal(discountedStars(500, 15), 425);
  assert.equal(discountedStars(1, 90), 1, 'minimum 1 Star');
  assert.equal(discountedUsd(26, 20), 20.8);
  assert.equal(discountedUsd(260, 10), 234);
  assert.equal(commissionAmount('stars', 1600), 320);
  assert.equal(commissionAmount('stars', 1), 0, 'fraction de Star tronquée');
  assert.equal(commissionAmount('usd', 20.8), 4.16);
  const t0 = Date.parse('2026-01-01T00:00:00.000Z');
  const iso = new Date(t0).toISOString();
  assert.equal(isWithinAffiliateWindow(iso, t0 + AFFILIATE_WINDOW_MS), true, 'borne incluse');
  assert.equal(isWithinAffiliateWindow(iso, t0 + AFFILIATE_WINDOW_MS + 1), false);
  assert.equal(isWithinAffiliateWindow(iso, t0 - 1), false);
});

/* ---------------- Seam B : service sur réglages ---------------- */

function fakeStore() {
  const m = new Map();
  return {
    getSetting: (k) => (m.has(k) ? m.get(k) : null),
    setSetting: (k, v) => { m.set(k, String(v)); return true; },
    claimSettingOnce: (k, v) => { if (m.has(k)) return false; m.set(k, String(v)); return true; },
  };
}

test('service : création/doublon/désactivation, plafond et unicité par utilisateur', () => {
  const svc = createPromoService(fakeStore());
  const now = Date.parse('2026-06-01T00:00:00.000Z');
  assert.equal(svc.createCode({ code: 'PROMO20', type: 'percent', value: 20, maxUses: 1 }, now).ok, true);
  assert.equal(svc.createCode({ code: 'promo20', type: 'percent', value: 10 }, now).reason, 'code_existant', 'doublon insensible à la casse');
  assert.equal(svc.validateForUser('PROMO20', '42', now).ok, true);
  svc.recordRedemption('PROMO20', '42', { kind: 'payment', ref: 'ch1', at: now });
  assert.equal(svc.validateForUser('PROMO20', '42', now).reason, 'code_deja_utilise');
  assert.equal(svc.validateForUser('PROMO20', '43', now).reason, 'code_epuise', 'plafond global atteint');
  assert.equal(svc.disableCode('PROMO20').ok, true);
  assert.equal(svc.validateForUser('PROMO20', '44', now).reason, 'code_desactive');
  assert.equal(svc.listCodes()[0].uses, 1);
});

test('service : jours gratuits cumulés, une seule fois par personne', () => {
  const svc = createPromoService(fakeStore());
  const now = Date.parse('2026-06-01T00:00:00.000Z');
  svc.createCode({ code: 'JOURS7', type: 'free_days', value: 7 }, now);
  const credit = svc.freeDaysCredit({
    code: 'jours7', userId: '42', now,
    subscription: { expires_at: new Date(now + 10 * DAY).toISOString() },
  });
  assert.equal(credit.ok, true);
  assert.equal(credit.expiresAt, new Date(now + 17 * DAY).toISOString(), 'cumul sur les 10 j restants');
  svc.recordRedemption('JOURS7', '42', { kind: 'free_days', ref: 'JOURS7', at: now });
  assert.equal(svc.freeDaysCredit({ code: 'JOURS7', userId: '42', subscription: null, now }).reason, 'code_deja_utilise');
  assert.equal(svc.freeDaysCredit({ code: 'JOURS7', userId: '43', subscription: null, now }).ok, true, 'autre personne OK');
  assert.equal(svc.freeDaysCredit({ code: 'INCONNU', userId: '43', subscription: null, now }).ok, false);
});

test('service : attribution premier-gagne, auto-parrainage, commission et solde', () => {
  const svc = createPromoService(fakeStore());
  const t0 = Date.parse('2026-06-01T00:00:00.000Z');
  assert.equal(svc.claimAffiliateCode('42', affiliateCodeForUserId('99'), t0).attributed, true);
  const again = svc.claimAffiliateCode('42', affiliateCodeForUserId('100'), t0);
  assert.equal(again.attributed, false);
  assert.equal(again.affiliateId, '99', 'premier rattachement immuable');
  assert.equal(svc.claimAffiliateCode('99', affiliateCodeForUserId('99'), t0).reason, 'auto_parrainage');
  assert.equal(svc.recordAttribution('42', '100', t0).attributed, false);

  const e1 = svc.recordCommission({ buyerId: '42', paymentRef: 'ch1', currency: 'stars', amountPaid: 1600, at: t0 + DAY });
  assert.equal(e1.commission, 320);
  const replay = svc.recordCommission({ buyerId: '42', paymentRef: 'ch1', currency: 'stars', amountPaid: 1600, at: t0 + DAY });
  assert.deepEqual(replay, e1, 'même paymentRef : pas de doublon');
  const late = svc.recordCommission({ buyerId: '42', paymentRef: 'ch2', currency: 'stars', amountPaid: 2000, at: t0 + 181 * DAY });
  assert.equal(late, null, 'hors fenêtre 180 j');

  let sum = svc.summaries().find((s) => s.affiliateId === '99');
  assert.equal(sum.filleuls, 1);
  assert.equal(sum.pendingStars, 320);
  const settled = svc.settleAffiliate('99', t0 + 2 * DAY);
  assert.equal(settled.settledCount, 1);
  assert.equal(settled.stars, 320);
  sum = svc.summaries().find((s) => s.affiliateId === '99');
  assert.equal(sum.pendingStars, 0);
  assert.equal(sum.paidStars, 320);
  assert.equal(svc.settleAffiliate('99', t0 + 3 * DAY).settledCount, 0, 'second solde : rien à verser');
  const mine = svc.myAffiliate('99');
  assert.equal(mine.code, affiliateCodeForUserId('99'));
  assert.equal(mine.paidStars, 320);
});

/* ---------------- Seam C : Worker HTTP ---------------- */

const W_ENV = {
  ADMIN_PASSCODE: 'admin-pass-test',
  SESSION_SECRET: 'test-session-secret-promo-0123456789abcdef',
  TELEGRAM_BOT_TOKEN: 'token-test',
  TELEGRAM_WEBHOOK_SECRET: 'wh-secret-test',
  TELEGRAM_BOT_USERNAME: 'truevaluetestbot',
  PUBLIC_BASE_URL: 'https://worker.example.test',
  PAYMENTS_ENABLED: '1',
  NOWPAYMENTS_ENABLED: '1',
  NOWPAYMENTS_API_KEY: 'sandbox-key',
  NOWPAYMENTS_IPN_SECRET: IPN_SECRET,
  NOWPAYMENTS_SANDBOX: '1',
};

function makeWorker({ providerCalls = [] } = {}) {
  const store = new MemoryBlobStore({
    'lab-observations.json': [],
    'lab-meta.json': {},
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
  });
  const app = createWorkerApp({
    env: { ...W_ENV },
    store,
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('nowpayments.io')) {
        providerCalls.push({ kind: 'nowpayments', url: u, body: JSON.parse(opts.body) });
        return { ok: true, status: 200, json: async () => ({ id: 'inv-w', invoice_url: 'https://sandbox.nowpayments.io/payment/?iid=w' }) };
      }
      providerCalls.push({ kind: 'telegram', url: u, body: opts.body ? JSON.parse(opts.body) : null });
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

let wIpCounter = 0;
async function wCall(app, pathName, { method = 'GET', token, body, headers = {} } = {}) {
  const req = new Request(`https://worker.example.test${pathName}`, {
    method,
    headers: {
      // IP unique par appel : le limiteur sensible (20/min/IP) ne doit
      // pas interférer avec ce scénario (couvert par rateLimit.test.js).
      'cf-connecting-ip': `10.0.${(wIpCounter++) % 250}.1`,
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

test('worker : admin promo/affiliés, remise Stars+crypto, commission 20 %, solde', async () => {
  const providerCalls = [];
  const { app, store } = makeWorker({ providerCalls });
  const adminLogin = await wCall(app, '/api/auth/admin/login', { method: 'POST', body: { passcode: W_ENV.ADMIN_PASSCODE } });
  assert.equal(adminLogin.status, 200);
  const adminTk = adminLogin.json.token;
  const statusOf = async (id) => (await wCall(app, '/api/auth/status', { token: userToken(id) })).json;

  assert.equal((await wCall(app, '/api/auth/admin/promo-codes')).status, 401, 'admin requis');
  const created = await wCall(app, '/api/auth/admin/promo-codes', { method: 'POST', token: adminTk, body: { code: 'PROMO20', type: 'percent', value: 20 } });
  assert.equal(created.status, 201);
  assert.equal(store.dirty.size, 0, 'création flushée vers le magasin persistant (sinon perdue au recyclage de l’isolat)');
  assert.equal((await wCall(app, '/api/auth/admin/promo-codes', { method: 'POST', token: adminTk, body: { code: 'PROMO20', type: 'percent', value: 10 } })).status, 409, 'doublon');
  assert.equal((await wCall(app, '/api/auth/admin/promo-codes', { method: 'POST', token: adminTk, body: { code: 'TROP', type: 'percent', value: 91 } })).status, 400, 'valeur invalide');
  assert.equal((await wCall(app, '/api/auth/admin/promo-codes', { method: 'POST', token: adminTk, body: { code: 'JOURS7', type: 'free_days', value: 7 } })).status, 201);

  // Attribution : 42 filleul de 99, auto-parrainage refusé pour 99.
  const claim = await wCall(app, '/api/billing/affiliate/claim', { method: 'POST', token: userToken(42), body: { code: affiliateCodeForUserId('99') } });
  assert.equal(claim.json.attributed, true);
  assert.equal((await wCall(app, '/api/billing/affiliate/claim', { method: 'POST', token: userToken(99), body: { code: affiliateCodeForUserId('99') } })).status, 400);
  const me = await wCall(app, '/api/billing/affiliate/me', { token: userToken(99) });
  assert.equal(me.json.affiliate_code, affiliateCodeForUserId('99'));
  assert.ok(me.json.affiliate_link.includes('start=aff_'));

  // Validation sans consommation.
  assert.equal((await wCall(app, '/api/billing/promo/validate', { method: 'POST', token: userToken(42), body: { code: 'PROMO20' } })).json.percent, 20);
  assert.equal((await wCall(app, '/api/billing/promo/validate', { method: 'POST', token: userToken(42), body: { code: 'PROMO20' } })).status, 200, 'validate ne consomme pas');

  // Checkout Stars remisé : 2000 -> 1600, payload porte le code.
  const co = await wCall(app, '/api/billing/checkout', { method: 'POST', token: userToken(42), body: { plan: 'monthly', promoCode: 'PROMO20' } });
  assert.equal(co.status, 200);
  assert.equal(co.json.amount_stars, 1600);
  assert.equal(co.json.discount_percent, 20);
  const tgCall = providerCalls.filter((c) => c.kind === 'telegram').at(-1);
  assert.equal(tgCall.body.prices[0].amount, 1600);
  assert.equal(JSON.parse(tgCall.body.payload).promoCode, 'PROMO20');

  const payStars = (chargeId) => wCall(app, '/api/billing/telegram-webhook', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': W_ENV.TELEGRAM_WEBHOOK_SECRET },
    body: {
      message: {
        from: { id: 42 }, chat: { id: 1 },
        successful_payment: {
          currency: 'XTR', total_amount: 1600,
          invoice_payload: JSON.stringify({ telegramUserId: '42', plan: 'monthly', promoCode: 'PROMO20' }),
          telegram_payment_charge_id: chargeId,
        },
      },
    },
  });
  assert.equal((await payStars('ch-promo-1')).status, 200);
  assert.equal((await statusOf(42)).is_pro, true, 'payé remisé : accès crédité');
  assert.equal((await payStars('ch-promo-1')).status, 200, 'rejeu acquitté');
  let affs = (await wCall(app, '/api/auth/admin/affiliates', { token: adminTk })).json.affiliates;
  let a99 = affs.find((a) => a.affiliateId === '99');
  assert.equal(a99.pendingStars, 320, '20 % de 1600, une seule fois malgré le rejeu');
  assert.equal((await wCall(app, '/api/billing/promo/validate', { method: 'POST', token: userToken(42), body: { code: 'PROMO20' } })).status, 400, 'code déjà utilisé par 42');

  // Jours gratuits : échange immédiat, une fois.
  const redeem = await wCall(app, '/api/billing/promo/redeem', { method: 'POST', token: userToken(43), body: { code: 'JOURS7' } });
  assert.equal(redeem.status, 200);
  assert.equal(redeem.json.days, 7);
  assert.equal((await statusOf(43)).is_pro, true);
  assert.equal((await wCall(app, '/api/billing/promo/redeem', { method: 'POST', token: userToken(43), body: { code: 'JOURS7' } })).status, 400, 'second échange refusé');

  // Crypto remisé : 44 filleul de 99 (?), facture 20.8 $, IPN finished crédite + commission USD.
  await wCall(app, '/api/billing/affiliate/claim', { method: 'POST', token: userToken(44), body: { code: affiliateCodeForUserId('99') } });
  const coCrypto = await wCall(app, '/api/billing/crypto/checkout', { method: 'POST', token: userToken(44), body: { plan: 'monthly', promoCode: 'PROMO20' } });
  assert.equal(coCrypto.status, 200);
  assert.equal(coCrypto.json.price_usd, 20.8);
  const npCall = providerCalls.filter((c) => c.kind === 'nowpayments').at(-1);
  assert.equal(npCall.body.price_amount, 20.8);
  assert.equal(parseOrderId(npCall.body.order_id).promoCode, 'PROMO20');
  const ipnPayload = {
    payment_status: 'finished', payment_id: 8001,
    order_id: npCall.body.order_id,
    price_amount: 20.8, price_currency: 'usd',
  };
  const ipn = await wCall(app, '/api/billing/nowpayments-ipn', {
    method: 'POST',
    headers: { 'x-nowpayments-sig': computeIpnSignature(ipnPayload, IPN_SECRET) },
    body: ipnPayload,
  });
  assert.equal(ipn.json.credited, true);
  affs = (await wCall(app, '/api/auth/admin/affiliates', { token: adminTk })).json.affiliates;
  a99 = affs.find((a) => a.affiliateId === '99');
  assert.equal(a99.pendingUsd, 4.16, '20 % de 20,80 $');
  assert.equal(a99.filleuls, 2);

  // Solde admin : tout l'en attente passe payé, une seule fois comptée.
  const settle = await wCall(app, '/api/auth/admin/affiliates/settle', { method: 'POST', token: adminTk, body: { affiliateId: '99' } });
  assert.equal(settle.json.settled.settledCount, 2);
  assert.equal(store.dirty.size, 0, 'solde flushé vers le magasin persistant');
  assert.equal(settle.json.settled.stars, 320);
  assert.equal(settle.json.settled.usd, 4.16);
  affs = (await wCall(app, '/api/auth/admin/affiliates', { token: adminTk })).json.affiliates;
  a99 = affs.find((a) => a.affiliateId === '99');
  assert.equal(a99.pendingStars, 0);
  assert.equal(a99.paidUsd, 4.16);

  // Désactivation admin.
  assert.equal((await wCall(app, '/api/auth/admin/promo-codes/disable', { method: 'POST', token: adminTk, body: { code: 'JOURS7' } })).status, 200);
  assert.equal((await wCall(app, '/api/billing/promo/validate', { method: 'POST', token: userToken(45), body: { code: 'JOURS7' } })).status, 400);
});

/* ---------------- Seam C : Express HTTP ---------------- */

async function makeServerApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-promo-'));
  const calibration = new CalibrationStore(path.join(dir, 'observations.json'));
  const cfg = {
    port: 0,
    adminPasscode: 'test-admin-secret-123',
    paymentsEnabled: 1,
    telegramWebhookSecret: 'wh-secret-test',
    telegramBotToken: 'token-test',
    telegramBotUsername: 'truevaluetestbot',
    publicBaseUrl: 'https://express.example.test',
    nowPaymentsEnabled: true,
    nowPaymentsApiKey: 'sandbox-key',
    nowPaymentsIpnSecret: IPN_SECRET,
    nowPaymentsSandbox: true,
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
  return { calibration, base, close };
}

const jpost = (pathName, body, token, headers = {}) => fetch(pathName, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  body: JSON.stringify(body),
});

test('express : admin crée les codes, remise Stars crédite + commission, crypto remisé crédite', async () => {
  const { calibration, base, close } = await makeServerApp();
  const originalFetch = globalThis.fetch;
  const providerCalls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('nowpayments.io')) {
      providerCalls.push({ kind: 'nowpayments', url: u, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ id: 'inv-e', invoice_url: 'https://sandbox.nowpayments.io/payment/?iid=e' }) };
    }
    if (u.includes('api.telegram.org')) {
      providerCalls.push({ kind: 'telegram', url: u, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: 'https://t.me/invoice/test' }) };
    }
    return originalFetch(url, opts);
  };
  try {
    const login = await (await jpost(`${base}/api/auth/admin/login`, { passcode: 'test-admin-secret-123' })).json();
    const adminTk = login.token;
    assert.ok(adminTk);
    assert.equal((await jpost(`${base}/api/auth/admin/promo-codes`, { code: 'EXPRESS10', type: 'percent', value: 10 }, adminTk)).status, 201);
    assert.equal((await jpost(`${base}/api/auth/admin/promo-codes`, { code: 'EXPRESS10', type: 'percent', value: 10 })).status, 401, 'admin requis');

    // 42 filleul de 77 ; checkout Stars -10 % (2000 -> 1800) puis webhook.
    const claim = await (await jpost(`${base}/api/billing/affiliate/claim`, { code: affiliateCodeForUserId('77') }, userToken(42))).json();
    assert.equal(claim.attributed, true);
    const co = await (await jpost(`${base}/api/billing/checkout`, { plan: 'monthly', promoCode: 'EXPRESS10' }, userToken(42))).json();
    assert.equal(co.amount_stars, 1800);
    const wh = await jpost(`${base}/api/billing/telegram-webhook`, {
      message: {
        from: { id: 42 }, chat: { id: 1 },
        successful_payment: {
          currency: 'XTR', total_amount: 1800,
          invoice_payload: JSON.stringify({ telegramUserId: '42', plan: 'monthly', promoCode: 'EXPRESS10' }),
          telegram_payment_charge_id: 'ch-e1',
        },
      },
    }, null, { 'X-Telegram-Bot-Api-Secret-Token': 'wh-secret-test' });
    assert.equal(wh.status, 200);
    assert.equal(calibration.getSubscription('42').active, true);
    const affs = await (await fetch(`${base}/api/auth/admin/affiliates`, { headers: { Authorization: `Bearer ${adminTk}` } })).json();
    const a77 = affs.affiliates.find((a) => a.affiliateId === '77');
    assert.equal(a77.pendingStars, 360, '20 % de 1800');

    // Crypto remisé pour 43 (filleul de 77) : 26 -> 23,40 $, IPN finished.
    await jpost(`${base}/api/billing/affiliate/claim`, { code: affiliateCodeForUserId('77') }, userToken(43));
    const coC = await (await jpost(`${base}/api/billing/crypto/checkout`, { plan: 'monthly', promoCode: 'EXPRESS10' }, userToken(43))).json();
    assert.equal(coC.price_usd, 23.4);
    const npCall = providerCalls.filter((c) => c.kind === 'nowpayments').at(-1);
    const payload = {
      payment_status: 'finished', payment_id: 9100,
      order_id: npCall.body.order_id, price_amount: 23.4, price_currency: 'usd',
    };
    const ipnRes = await fetch(`${base}/api/billing/nowpayments-ipn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-nowpayments-sig': computeIpnSignature(payload, IPN_SECRET) },
      body: JSON.stringify(payload),
    });
    assert.equal((await ipnRes.json()).credited, true);
    assert.equal(calibration.getSubscription('43').active, true);
    const affs2 = await (await fetch(`${base}/api/auth/admin/affiliates`, { headers: { Authorization: `Bearer ${adminTk}` } })).json();
    assert.equal(affs2.affiliates.find((a) => a.affiliateId === '77').pendingUsd, 4.68, '20 % de 23,40 $');

    // Solde admin express.
    const settle = await (await jpost(`${base}/api/auth/admin/affiliates/settle`, { affiliateId: '77' }, adminTk)).json();
    assert.equal(settle.settled.stars, 360);
    assert.equal(settle.settled.usd, 4.68);
  } finally {
    globalThis.fetch = originalFetch;
    await close();
  }
});
