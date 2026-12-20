// NOWPayments — module pur du paiement crypto Pro (factures à la volée,
// vérification IPN, décision de crédit). Aucun accès au stockage ici :
// les routes Express et Worker appliquent la décision (abonnement +
// anti-rejeu + flush), comme pour Telegram Stars.
//
// IPN : le header `x-nowpayments-sig` est le HMAC-SHA512 hex du corps JSON
// sérialisé avec ses clés triées récursivement, clé = IPN secret du compte
// (sandbox ou production selon la configuration). Le statut `finished`
// est le seul qui crédite ; `partially_paid` seul ne crédite jamais
// (fail-closed, cohérent avec « Do not process wrong-asset deposits »
// activé côté dashboard pendant les tests).

import crypto from 'node:crypto';

export const DAY_MS = 86_400_000;

// Période de grâce Pro : 3 jours après la date payée (voir GLOSSARY.md).
// Définie ici (module pur, partageable Express/Worker) plutôt que dans
// subscriptions.js (qui importe node:fs, absent du bundle Worker).
export const PRO_GRACE_MS = 3 * DAY_MS;

const PLAN_DAYS = [
  { id: 'weekly', days: 7, envKey: 'nowPaymentsPriceWeekUsd', fallbackUsd: 6.5 },
  { id: 'monthly', days: 30, envKey: 'nowPaymentsPriceMonthlyUsd', fallbackUsd: 26 },
  { id: 'annual', days: 365, envKey: 'nowPaymentsPriceYearUsd', fallbackUsd: 190 },
];

function priceUsd(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : fallback;
}

// Formules crypto : mêmes durées que les formules Stars, prix en USD
// (défauts = équivalent valeur Stars au taux de retrait ~0,013 $/Star :
// 500 -> 6,50 $, 2000 -> 26 $, 15000 -> 190 $), surchargeables par
// NOWPAYMENTS_PRICE_WEEK_USD / _MONTH_USD / _YEAR_USD.
export function buildCryptoPlans(cfg = {}) {
  return PLAN_DAYS.map((p) => ({
    id: p.id,
    days: p.days,
    priceUsd: priceUsd(cfg[p.envKey], p.fallbackUsd),
    priceCurrency: 'usd',
  }));
}

export function cryptoPlanById(cfg, id) {
  const key = id === 'pro_monthly' ? 'monthly' : String(id || '');
  return buildCryptoPlans(cfg).find((p) => p.id === key) || null;
}

export function nowPaymentsBaseUrl(cfg = {}) {
  return cfg.nowPaymentsSandbox
    ? 'https://api-sandbox.nowpayments.io'
    : 'https://api.nowpayments.io';
}

// order_id porté par la facture et rappelé dans chaque IPN :
// tv-<telegramUserId>-<planId>-<nonce>[-<codePromo>]. L'IPN est
// authentifié par signature : l'order_id n'est pas une preuve en soi,
// juste le lien (le montant attendu remisé est revérifié côté serveur).
export function buildOrderId(telegramUserId, planId, nonce, promoCode = null) {
  const base = `tv-${String(telegramUserId)}-${planId}-${String(nonce || '').replace(/-/g, '')}`;
  return promoCode ? `${base}-${promoCode}` : base;
}

export function parseOrderId(orderId) {
  const m = /^tv-(\d+)-(weekly|monthly|annual)-([A-Za-z0-9]+)(?:-([A-Z0-9_-]+))?$/.exec(String(orderId || ''));
  if (!m) return null;
  return { telegramUserId: m[1], planId: m[2], nonce: m[3], promoCode: m[4] || null };
}

// Tri récursif des clés (objets uniquement ; les tableaux conservent
// leur ordre, leurs éléments objets sont triés).
export function sortObjectDeep(value) {
  if (Array.isArray(value)) return value.map(sortObjectDeep);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((acc, key) => {
      acc[key] = sortObjectDeep(value[key]);
      return acc;
    }, {});
  }
  return value;
}

export function computeIpnSignature(payload, secret) {
  return crypto
    .createHmac('sha512', String(secret || ''))
    .update(JSON.stringify(sortObjectDeep(payload)))
    .digest('hex');
}

export function verifyIpnSignature(payload, signature, secret) {
  if (!payload || typeof payload !== 'object' || !signature || !secret) return false;
  const expected = computeIpnSignature(payload, secret);
  const a = Buffer.from(String(signature).toLowerCase());
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Création de facture à la volée. fetchImpl injectable (Worker : doFetch ;
// Express : le fetch global, substituable en test). Lève en cas d'échec
// provider ; l'appelant répond 502 sans exposer le détail.
export async function createNowPaymentsInvoice({
  cfg = {},
  fetchImpl,
  plan,
  telegramUserId,
  nonce,
  promoCode = null,
  expectedUsd = null,
  ipnCallbackUrl,
  successUrl,
  cancelUrl,
}) {
  const doFetch = fetchImpl ?? ((...args) => fetch(...args));
  const body = {
    price_amount: expectedUsd ?? plan.priceUsd,
    price_currency: 'usd',
    order_id: buildOrderId(telegramUserId, plan.id, nonce, promoCode),
    order_description: `Truevalue Pro · ${plan.days} jours`,
    ipn_callback_url: ipnCallbackUrl,
    success_url: successUrl,
    cancel_url: cancelUrl,
    is_fixed_rate: false,
    is_fee_paid_by_user: false,
  };
  const resp = await doFetch(`${nowPaymentsBaseUrl(cfg)}/v1/invoice`, {
    method: 'POST',
    headers: {
      'x-api-key': String(cfg.nowPaymentsApiKey || ''),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !json?.invoice_url) {
    const err = new Error('Création de facture NOWPayments refusée.');
    err.status = resp.status;
    throw err;
  }
  return {
    invoiceUrl: json.invoice_url,
    invoiceId: json.id != null ? String(json.id) : null,
    orderId: body.order_id,
    sandbox: Boolean(cfg.nowPaymentsSandbox),
  };
}

// Décision pure à partir d'un payload IPN déjà authentifié par signature.
// Seul `finished` crédite. `partially_paid` ne crédite jamais seul : si
// le total dû finit par être couvert, NOWPayments émet un IPN `finished`
// qui créditera à ce moment-là.
export function evaluateIpnPayload(payload, cfg = {}, expectedUsdOverride = null) {
  const status = String(payload?.payment_status || '').toLowerCase();
  if (status !== 'finished') {
    return { action: 'ignore', reason: status ? `status_${status}` : 'missing_status' };
  }
  const parsed = parseOrderId(payload.order_id);
  if (!parsed) return { action: 'ignore', reason: 'order_id_illisible' };
  const plan = cryptoPlanById(cfg, parsed.planId);
  if (!plan) return { action: 'ignore', reason: 'unknown_plan' };
  const paymentId = payload.payment_id != null && payload.payment_id !== '' ? String(payload.payment_id) : '';
  if (!paymentId) return { action: 'ignore', reason: 'missing_payment_id' };
  const currency = String(payload.price_currency || 'usd').toLowerCase();
  if (currency !== 'usd') return { action: 'ignore', reason: 'currency_mismatch' };
  const expectedUsd = Number(expectedUsdOverride) > 0 ? Number(expectedUsdOverride) : plan.priceUsd;
  const amount = Number(payload.price_amount);
  if (!Number.isFinite(amount) || amount < expectedUsd - 0.001) {
    return { action: 'ignore', reason: 'amount_mismatch' };
  }
  return {
    action: 'credit',
    reason: 'finished',
    telegramUserId: parsed.telegramUserId,
    plan,
    paymentId,
    chargeId: `np:${paymentId}`,
    promoCode: parsed.promoCode || null,
  };
}

// Cumul identique à Telegram Stars : la nouvelle période s'ajoute au
// temps restant éventuel ; pendant la grâce (date payée dépassée), la
// base redevient maintenant — la grâce déjà consommée n'est pas recréditée.
export function nextExpiryAfterCredit(existing, plan, now = Date.now()) {
  const expiry = Date.parse(existing?.expires_at || '');
  const base = Number.isFinite(expiry) && expiry > now ? expiry : now;
  return new Date(base + plan.days * DAY_MS).toISOString();
}
