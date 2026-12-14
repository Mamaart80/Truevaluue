// Codes promo et affiliation — module pur + service sur réglages.
//
// Stockage (sans migration, pattern processed_charges / état des alertes) :
//   promo_codes                 { CODE: {code,type,value,maxUses,expiresAt,status,createdAt} }
//   promo_redemptions           { CODE: [{userId, at, kind, ref}] }
//   affiliate_attributions      { userId: {affiliateId, at} }
//   commission_ledger           { affiliateId: [{buyerId,paymentRef,currency,
//                                  amountPaid,commission,at,paidAt}] }
// Le service reçoit un magasin {getSetting,setSetting} (CalibrationStore
// côté Express, MiniSettings côté Worker) : mêmes comportements partout.
//
// Codes promo créés par l'admin : type 'percent' (valeur 1..90, en %,
// une fois par personne) ou 'free_days' (valeur en jours, 1..3650,
// échange immédiat, une fois par personne). Plafond global maxUses
// (0 = illimité) et expiration optionnelle, désactivation possible.
// Les codes affiliés sont auto-dérivés de l'ID Telegram (base36) :
// AFF-<BASE36> saisi dans l'app, aff_<base36> en start_param du lien bot
// (donnée signée dans l'initData Telegram). Premier rattachement gagne,
// immuable, auto-parrainage interdit. Commission : 20 % du montant
// réellement payé pendant 180 jours suivant le rattachement, versée
// manuellement (soldée par l'admin, voir GLOSSARY.md).

import { DAY_MS, nextExpiryAfterCredit } from './nowpayments.js';

export const AFFILIATE_COMMISSION_RATE = 0.2;
export const AFFILIATE_WINDOW_MS = 180 * DAY_MS;
export const PROMO_PERCENT_MAX = 90;

const CODES_KEY = 'promo_codes';
const REDEMPTIONS_KEY = 'promo_redemptions';
const ATTRIBUTIONS_KEY = 'affiliate_attributions';
const LEDGER_KEY = 'commission_ledger';

// ---------------- Codes affiliés (auto-dérivés) ----------------

function toBase36(userId) {
  if (!/^\d+$/.test(String(userId || ''))) return null;
  try {
    return BigInt(String(userId)).toString(36);
  } catch {
    return null;
  }
}

function fromBase36(text) {
  const t = String(text || '').toUpperCase();
  if (!/^[0-9A-Z]{1,12}$/.test(t)) return null;
  let n = 0n;
  for (const ch of t) {
    const digit = ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 48 : ch.charCodeAt(0) - 55;
    n = n * 36n + BigInt(digit);
  }
  return n > 0n ? n.toString() : null;
}

export function affiliateCodeForUserId(userId) {
  const b36 = toBase36(userId);
  return b36 ? `AFF-${b36.toUpperCase()}` : null;
}

export function affiliateStartParam(userId) {
  const b36 = toBase36(userId);
  return b36 ? `aff_${b36}` : null;
}

// Accepte AFF-XXXX, AFF_XXXX, aff_xxxx (start_param) ou le base36 brut.
export function affiliateIdFromCode(input) {
  const cleaned = String(input || '').trim().replace(/^aff[-_]/i, '');
  return fromBase36(cleaned);
}

export function affiliateIdFromStartParam(startParam) {
  const s = String(startParam || '').trim();
  if (!/^aff_/i.test(s)) return null;
  return affiliateIdFromCode(s.slice(4));
}

// ---------------- Codes promo : validation pure ----------------

export function normalizePromoCode(input) {
  const code = String(input || '').trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code) ? code : null;
}

function normalizeExpiresAt(value, now) {
  if (value === null || value === undefined || value === '') return { ok: true, expiresAt: null };
  let text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) text = `${text}T23:59:59.999Z`;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return { ok: false, reason: 'expiration_invalide' };
  if (ms <= now) return { ok: false, reason: 'expiration_passee' };
  return { ok: true, expiresAt: new Date(ms).toISOString() };
}

export function validatePromoInput(input = {}, now = Date.now()) {
  const code = normalizePromoCode(input.code);
  if (!code) return { ok: false, reason: 'format_code_invalide' };
  if (code.startsWith('AFF-') || code.startsWith('AFF_')) return { ok: false, reason: 'prefixe_reserve_affilie' };
  const type = String(input.type || '');
  if (type !== 'percent' && type !== 'free_days') return { ok: false, reason: 'type_inconnu' };
  const value = Number(input.value);
  if (!Number.isInteger(value)) return { ok: false, reason: 'valeur_invalide' };
  if (type === 'percent' && (value < 1 || value > PROMO_PERCENT_MAX)) return { ok: false, reason: 'valeur_invalide' };
  if (type === 'free_days' && (value < 1 || value > 3650)) return { ok: false, reason: 'valeur_invalide' };
  const maxUsesRaw = input.maxUses === undefined || input.maxUses === null || input.maxUses === '' ? 0 : Number(input.maxUses);
  if (!Number.isInteger(maxUsesRaw) || maxUsesRaw < 0) return { ok: false, reason: 'plafond_invalide' };
  const exp = normalizeExpiresAt(input.expiresAt, now);
  if (!exp.ok) return { ok: false, reason: exp.reason };
  return {
    ok: true,
    record: {
      code,
      type,
      value,
      maxUses: maxUsesRaw,
      expiresAt: exp.expiresAt,
      status: 'active',
      createdAt: new Date(now).toISOString(),
    },
  };
}

// ---------------- Montants ----------------

const roundCents = (x) => Math.round(x * 100) / 100;

export function discountedStars(priceStars, percent) {
  return Math.max(1, Math.round(Number(priceStars) * (100 - Number(percent)) / 100));
}

export function discountedUsd(priceUsd, percent) {
  return Math.max(0.01, roundCents(Number(priceUsd) * (100 - Number(percent)) / 100));
}

export function commissionAmount(currency, amountPaid) {
  const amount = Number(amountPaid);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (currency === 'stars') return Math.floor(amount * AFFILIATE_COMMISSION_RATE);
  if (currency === 'usd') return roundCents(amount * AFFILIATE_COMMISSION_RATE);
  return 0;
}

export function isWithinAffiliateWindow(attributedAtIso, atMs = Date.now()) {
  const start = Date.parse(attributedAtIso || '');
  return Number.isFinite(start) && atMs >= start && atMs <= start + AFFILIATE_WINDOW_MS;
}

// ---------------- Service (magasin de réglages) ----------------

export function createPromoService(store) {
  const load = (key, fallback) => {
    try {
      const raw = store.getSetting(key);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  };
  const save = (key, value) => store.setSetting(key, JSON.stringify(value));

  const loadCodes = () => load(CODES_KEY, {});
  const loadRedemptions = () => load(REDEMPTIONS_KEY, {});
  const loadAttributions = () => load(ATTRIBUTIONS_KEY, {});
  const loadLedger = () => load(LEDGER_KEY, {});

  function usesOf(code) {
    return (loadRedemptions()[code] || []).length;
  }

  function getCode(codeInput) {
    const code = normalizePromoCode(codeInput);
    if (!code) return null;
    return loadCodes()[code] || null;
  }

  function createCode(input, now = Date.now()) {
    const v = validatePromoInput(input, now);
    if (!v.ok) return v;
    const codes = loadCodes();
    if (codes[v.record.code]) return { ok: false, reason: 'code_existant' };
    codes[v.record.code] = v.record;
    save(CODES_KEY, codes);
    return { ok: true, code: v.record };
  }

  function disableCode(codeInput) {
    const code = normalizePromoCode(codeInput);
    if (!code) return { ok: false, reason: 'code_invalide' };
    const codes = loadCodes();
    if (!codes[code]) return { ok: false, reason: 'code_inconnu' };
    codes[code] = { ...codes[code], status: 'disabled' };
    save(CODES_KEY, codes);
    return { ok: true, code: codes[code] };
  }

  function listCodes() {
    const redemptions = loadRedemptions();
    return Object.values(loadCodes())
      .map((record) => ({ ...record, uses: (redemptions[record.code] || []).length }))
      .sort((a, b) => String(a.code).localeCompare(String(b.code)));
  }

  // Disponibilité pour une personne : format, existence, actif,
  // expiration, plafond global, déjà utilisé par cette personne.
  function validateForUser(codeInput, userId, now = Date.now()) {
    const code = normalizePromoCode(codeInput);
    if (!code) return { ok: false, reason: 'code_invalide' };
    const record = loadCodes()[code];
    if (!record) return { ok: false, reason: 'code_inconnu' };
    if (record.status !== 'active') return { ok: false, reason: 'code_desactive' };
    if (record.expiresAt && Date.parse(record.expiresAt) <= now) return { ok: false, reason: 'code_expire' };
    const entries = loadRedemptions()[code] || [];
    if (userId && entries.some((e) => String(e.userId) === String(userId))) return { ok: false, reason: 'code_deja_utilise' };
    if (record.maxUses > 0 && entries.length >= record.maxUses) return { ok: false, reason: 'code_epuise' };
    return { ok: true, code: record };
  }

  function recordRedemption(codeInput, userId, { kind = 'payment', ref = null, at = Date.now() } = {}) {
    const code = normalizePromoCode(codeInput);
    if (!code || !userId) return null;
    const all = loadRedemptions();
    const entry = { userId: String(userId), at: new Date(at).toISOString(), kind, ref: ref != null ? String(ref) : null };
    all[code] = [...(all[code] || []), entry];
    save(REDEMPTIONS_KEY, all);
    return entry;
  }

  // Jours gratuits : valide puis calcule la nouvelle échéance (cumul
  // comme un paiement). L'appelant persiste l'abonnement puis consigne
  // l'utilisation (recordRedemption), pattern identique à Stars.
  function freeDaysCredit({ code: codeInput, userId, subscription, now = Date.now() }) {
    const v = validateForUser(codeInput, userId, now);
    if (!v.ok) return v;
    if (v.code.type !== 'free_days') return { ok: false, reason: 'code_non_jours_gratuits' };
    return {
      ok: true,
      code: v.code,
      days: v.code.value,
      expiresAt: nextExpiryAfterCredit(subscription, { days: v.code.value }, now),
    };
  }

  // ---------------- Affiliation ----------------

  function recordAttribution(userId, affiliateId, now = Date.now()) {
    const uid = String(userId || '');
    const aid = String(affiliateId || '');
    if (!uid || !aid) return { attributed: false, reason: 'invalide' };
    if (uid === aid) return { attributed: false, reason: 'auto_parrainage' };
    const all = loadAttributions();
    if (all[uid]) return { attributed: false, reason: 'deja_attribue', affiliateId: all[uid].affiliateId, at: all[uid].at };
    all[uid] = { affiliateId: aid, at: new Date(now).toISOString() };
    save(ATTRIBUTIONS_KEY, all);
    return { attributed: true, affiliateId: aid, at: all[uid].at };
  }

  function claimAffiliateCode(userId, codeInput, now = Date.now()) {
    const affiliateId = affiliateIdFromCode(codeInput);
    if (!affiliateId) return { attributed: false, reason: 'code_affilie_invalide' };
    return recordAttribution(userId, affiliateId, now);
  }

  function attributionOf(userId) {
    return loadAttributions()[String(userId || '')] || null;
  }

  // Commission d'un paiement crédité (l'appelant ne l'appelle que dans
  // la branche créditée anti-rejeu). Idempotente par paymentRef.
  function recordCommission({ buyerId, paymentRef, currency, amountPaid, at = Date.now() }) {
    const buyer = String(buyerId || '');
    const ref = paymentRef != null ? String(paymentRef) : '';
    if (!buyer || !ref) return null;
    const attribution = attributionOf(buyer);
    if (!attribution || attribution.affiliateId === buyer) return null;
    if (!isWithinAffiliateWindow(attribution.at, at)) return null;
    const amount = Number(amountPaid);
    const commission = commissionAmount(currency, amount);
    if (!(commission > 0)) return null;
    const ledger = loadLedger();
    const entries = ledger[attribution.affiliateId] || [];
    const existing = entries.find((e) => e.paymentRef === ref && e.currency === currency);
    if (existing) return existing;
    const entry = {
      buyerId: buyer,
      paymentRef: ref,
      currency,
      amountPaid: currency === 'usd' ? roundCents(amount) : Math.trunc(amount),
      commission,
      at: new Date(at).toISOString(),
      paidAt: null,
    };
    entries.push(entry);
    ledger[attribution.affiliateId] = entries;
    save(LEDGER_KEY, ledger);
    return entry;
  }

  function totalsOf(entries) {
    const t = { pendingStars: 0, pendingUsd: 0, paidStars: 0, paidUsd: 0 };
    for (const e of entries || []) {
      if (e.currency === 'stars') { if (e.paidAt) t.paidStars += e.commission; else t.pendingStars += e.commission; }
      if (e.currency === 'usd') { if (e.paidAt) t.paidUsd += e.commission; else t.pendingUsd += e.commission; }
    }
    t.pendingUsd = roundCents(t.pendingUsd);
    t.paidUsd = roundCents(t.paidUsd);
    return t;
  }

  function summaries() {
    const attributions = loadAttributions();
    const ledger = loadLedger();
    const filleulsOf = {};
    for (const a of Object.values(attributions)) {
      filleulsOf[a.affiliateId] = (filleulsOf[a.affiliateId] || 0) + 1;
    }
    const ids = new Set([...Object.keys(filleulsOf), ...Object.keys(ledger)]);
    return [...ids].map((affiliateId) => {
      const entries = ledger[affiliateId] || [];
      return {
        affiliateId,
        code: affiliateCodeForUserId(affiliateId),
        filleuls: filleulsOf[affiliateId] || 0,
        ...totalsOf(entries),
        entriesCount: entries.length,
      };
    }).sort((a, b) =>
      (b.pendingStars + b.pendingUsd * 100) - (a.pendingStars + a.pendingUsd * 100)
      || String(a.affiliateId).localeCompare(String(b.affiliateId)));
  }

  function settleAffiliate(affiliateId, at = Date.now()) {
    const aid = String(affiliateId || '');
    const ledger = loadLedger();
    const entries = ledger[aid] || [];
    const paidAt = new Date(at).toISOString();
    let settledCount = 0;
    let stars = 0;
    let usd = 0;
    for (const e of entries) {
      if (e.paidAt) continue;
      e.paidAt = paidAt;
      settledCount++;
      if (e.currency === 'stars') stars += e.commission;
      if (e.currency === 'usd') usd += e.commission;
    }
    if (settledCount) {
      ledger[aid] = entries;
      save(LEDGER_KEY, ledger);
    }
    return { affiliateId: aid, settledCount, stars, usd: roundCents(usd), paidAt };
  }

  function myAffiliate(userId) {
    const uid = String(userId || '');
    const entries = (loadLedger()[uid] || []);
    const filleuls = Object.values(loadAttributions()).filter((a) => a.affiliateId === uid).length;
    const attribution = attributionOf(uid);
    return {
      code: affiliateCodeForUserId(uid),
      startParam: affiliateStartParam(uid),
      attributedTo: attribution ? attribution.affiliateId : null,
      attributedAt: attribution ? attribution.at : null,
      filleuls,
      ...totalsOf(entries),
      entries,
    };
  }

  return {
    // codes promo
    createCode, disableCode, listCodes, getCode, validateForUser,
    recordRedemption, usesOf, freeDaysCredit,
    // affiliation
    recordAttribution, claimAffiliateCode, attributionOf,
    recordCommission, summaries, settleAffiliate, myAffiliate,
  };
}

export function promoReasonMessage(reason) {
  switch (reason) {
    case 'code_invalide': return 'Code promo invalide.';
    case 'code_inconnu': return 'Code promo inconnu.';
    case 'code_desactive': return 'Ce code promo n’est plus actif.';
    case 'code_expire': return 'Ce code promo est expiré.';
    case 'code_epuise': return 'Ce code promo est épuisé.';
    case 'code_deja_utilise': return 'Vous avez déjà utilisé ce code promo.';
    case 'code_non_jours_gratuits': return 'Ce code n’offre pas de jours gratuits : il s’applique au moment du paiement.';
    case 'code_non_reduction': return 'Ce code n’est pas une réduction : échangez-le dans la section code promo.';
    case 'format_code_invalide': return 'Format de code invalide (3 à 32 caractères : lettres, chiffres, tirets, underscores).';
    case 'prefixe_reserve_affilie': return 'Ce préfixe est réservé aux codes affiliés.';
    case 'type_inconnu': return 'Type de code inconnu.';
    case 'valeur_invalide': return 'Valeur invalide (pourcentage entier de 1 à 90, ou jours entiers de 1 à 3650).';
    case 'plafond_invalide': return 'Plafond d’utilisations invalide (entier positif, 0 = illimité).';
    case 'expiration_invalide': return 'Date d’expiration invalide.';
    case 'expiration_passee': return 'La date d’expiration est déjà passée.';
    case 'code_existant': return 'Un code promo porte déjà ce nom.';
    default: return 'Code promo refusé.';
  }
}

// À appeler uniquement dans la branche « paiement crédité » (anti-rejeu
// déjà passé) : consigne l'utilisation promo éventuelle et la commission.
export function recordCreditedPaymentPromo(promoService, { userId, promoCode, paymentRef, currency, amountPaid }) {
  if (promoCode) {
    promoService.recordRedemption(promoCode, userId, { kind: 'payment', ref: paymentRef });
  }
  return promoService.recordCommission({ buyerId: userId, paymentRef, currency, amountPaid });
}
