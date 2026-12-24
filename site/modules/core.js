// Helpers purs et chargement des données de l'Observatoire.
// Aucune valeur absente n'est inventée : elle reste null et s'affiche « — ».

import { api, getToken } from './api.js';
import { state, saveFollows, followKey, isDelayedAccess } from './state.js';
import { locale, t } from './i18n.js';

export const esc = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

// `Number.isFinite(+null)` vaut true : null/vide doivent rester « aucune donnée ».
export const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(+v);
export const num = (v) => (isNum(v) ? +v : null);
export const txt = (v) => (v == null ? '' : String(v));

export const fmtPct = (v) => (isNum(v) ? `${Math.round(+v)}\u00a0%` : '—');
export const fmt1 = (v) => (isNum(v) ? new Intl.NumberFormat(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(+v) : '—');
export const fmtInt = (v) => (isNum(v) ? new Intl.NumberFormat(locale()).format(+v) : '—');
// Accord du singulier : « 1 match », « 2 matchs », « 0 match » au pluriel en français d’usage courant des listes.
export const plur = (n, sing, plurForm) => `${fmtInt(n) ?? n} ${n === 1 ? sing : plurForm}`;
// Favori affiche : sur les marchés de buts, l’anglais du payload (« Over »)
// devient la direction française (« Plus » / « Moins »).
export function favoriteLabel(key, fav) {
  if (!fav) return null;
  if (String(key || '').startsWith('over-under-')) {
    if (fav === 'Over') return 'Plus';
    if (fav === 'Under') return 'Moins';
  }
  return String(fav);
}
export const fmtBrier = (v) => (isNum(v) ? new Intl.NumberFormat(locale(), { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(+v) : '—');
export const fmtRoi = (v) => (isNum(v) ? `${+v > 0 ? '+' : ''}${fmt1(v)}\u00a0%` : '—');

// Borne basse de confiance (Wilson, 95 %) quand l'intervalle n'est pas servi :
// sert au classement par fiabilité plutôt que par taux brut.
export function wilsonLow(taux, n, z = 1.96) {
  if (!isNum(taux) || !isNum(n) || +n <= 0) return null;
  const p = Math.min(1, Math.max(0, +taux / 100));
  const N = +n;
  const denom = 1 + (z * z) / N;
  const center = p + (z * z) / (2 * N);
  const margin = z * Math.sqrt((p * (1 - p)) / N + (z * z) / (4 * N * N));
  return Math.round(((center - margin) / denom) * 1000) / 10;
}

// Plus de limite de paris cotés pour l'affichage (décision produit du
// 2026-12-13) : un ROI est montré dès qu'il est calculable (au moins un
// pari coté et un roiPct fini), partout de la même façon. La taille de
// l'échantillon reste lisible via le nombre de matchs joués et les
// badges d'échantillon — un ROI à 1 pari est spectaculaire mais fragile.
export const MIN_ROI_STAKED = 0;
// En dessous de ce nombre de paris cotés, un ROI n'est qu'indicatif : il
// reste affiché mais neutralisé (jamais coloré comme un résultat solide).
export const ROI_SOLID_STAKED = 50;
export function roiFrom(o, min = MIN_ROI_STAKED, signals = null) {
  if (!o) return null;
  if (!isNum(o.staked) || +o.staked <= 0) return null;
  const count = signals ?? o.staked ?? o.n;
  if (count == null || +count < min) return null;
  return isNum(o.roiPct) ? +o.roiPct : null;
}

// Meilleur marché : entrée au ROI le plus élevé parmi les marchés au ROI
// calculable (même règle que roiFrom). Le ROI global
// (tous marchés confondus) n'est plus mis en avant ; c'est ce meilleur
// marché du périmètre qui l'est. `entries` associe chaque clé de marché
// à un objet portant `roi_indicatif` (et `favorite` quand il est connu).
export function bestMarketRoi(entries) {
  let best = null;
  for (const [key, m] of Object.entries(entries || {})) {
    const roiPct = roiFrom(m?.roi_indicatif);
    if (roiPct == null) continue;
    if (!best || roiPct > best.roiPct) {
      best = { key, label: goalMarketLabel(key, txt(m.favorite) || null), roiPct, staked: num(m.roi_indicatif?.staked) };
    }
  }
  return best;
}

// Même sélection, mais sur les cellules marché×ligue (performance) filtrées
// par le prédicat du périmètre (ligue, zone…).
export function bestMarketRoiFromCells(cells, predicate) {
  let best = null;
  for (const cell of cells || []) {
    if (!predicate(cell)) continue;
    const roiPct = roiFrom(cell.roi_indicatif);
    if (roiPct == null) continue;
    if (!best || roiPct > best.roiPct) {
      best = { key: cell.market, label: goalMarketLabel(cell.market, txt(cell.favorite) || null), roiPct, staked: num(cell.roi_indicatif?.staked) };
    }
  }
  return best;
}

// ROI d'une ligue dans une configuration : meilleur marché du périmètre
// (par_ligue_marche) ; à défaut, ROI du périmètre
// configuration×ligue déjà servi (roi_par_ligue),
// distingué par `pooled: true` (ROI simple, jamais un « meilleur marché »).
// Indispensable pour les marges, dont le payload ne porte pas
// par_ligue_marche (allègement Worker) : sans ce repli, leur ROI est
// toujours absent alors que roi_par_ligue le calcule déjà.
export function configLeagueRoi(c, lg) {
  const best = bestMarketRoi(c?.par_ligue_marche?.[lg]);
  if (best) return { ...best, pooled: false };
  const r = c?.roi_par_ligue?.[lg];
  const roiPct = roiFrom(r);
  if (roiPct == null) return null;
  return { key: null, label: null, roiPct, staked: num(r.staked), pooled: true };
}

// ROI poolé d'entrées portant staked/profitUnits (cellules zone×marché,
// roi_par_ligue d'une zone...) : calculable dès le premier pari coté,
// jamais inventé sans pari.
export function pooledRoi(entries) {
  let staked = 0;
  let profit = 0;
  for (const e of entries || []) {
    const s = num(e?.staked);
    const p = num(e?.profitUnits);
    if (s == null || p == null || s <= 0) continue;
    staked += s;
    profit += p;
  }
  if (staked <= 0) return null;
  return { roiPct: Math.round((profit / staked) * 1000) / 10, staked };
}

// Préfixe de zone d'une ligue (« ENGLAND: … » -> « ENGLAND »).
export function zoneOfLeagueName(lg) {
  const n = txt(lg);
  const idx = n.indexOf(':');
  return idx > 0 ? n.slice(0, idx).trim() : n;
}

// Précision d'une probabilité (Brier) : plus bas = plus précis.
export const precisionLabel = (br) => (!isNum(br) ? '—' : br <= 0.2 ? 'Haute' : br <= 0.23 ? 'Moyenne' : 'Faible');
export const precisionColor = (br) => (!isNum(br) ? 'var(--muted)' : br <= 0.2 ? 'var(--good)' : br <= 0.23 ? 'var(--warn-ink)' : 'var(--bad)');
export const precisionBar = (br) => (isNum(br) ? Math.max(5, Math.min(100, Math.round(((0.3 - br) / 0.13) * 100))) : 0);

// Score réel → issue 1X2 (« N » pour le nul, unifié avec le « X » des favoris).
export function outcomeOf(score) {
  if (!score) return null;
  const [h, a] = String(score).split(/[-–]/).map((v) => Number(v));
  if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
  return h > a ? '1' : a > h ? '2' : 'N';
}

const normDraw = (x) => (x === 'N' || x === 'X' ? 'X' : x);

// Score réel → issue d'un marché (« N » unifié avec « X » pour 1X2).
// Miroir client de labOutcomeFor (worker/collect.js) : null si non calculable.
export function outcomeForMarket(market, score, ht) {
  if (!score || !market) return null;
  const parts = String(score).split(/[-–]/).map((v) => Number(v));
  if (parts.length !== 2 || !parts.every(Number.isFinite)) return null;
  const [h, a] = parts;
  if (market === 'half-time') {
    if (!ht) return null;
    const htParts = String(ht).split(/[-–]/).map((v) => Number(v));
    if (htParts.length !== 2 || !htParts.every(Number.isFinite)) return null;
    const [hh, ha] = htParts;
    return normDraw(hh > ha ? '1' : ha > hh ? '2' : 'N');
  }
  if (market === 'half-full-time') {
    if (!ht) return null;
    const htParts = String(ht).split(/[-–]/).map((v) => Number(v));
    if (htParts.length !== 2 || !htParts.every(Number.isFinite)) return null;
    const [hh, ha] = htParts;
    const htOut = hh > ha ? '1' : ha > hh ? '2' : 'X';
    const ftOut = h > a ? '1' : a > h ? '2' : 'X';
    return `${htOut}/${ftOut}`;
  }
  if (market === 'correct-score') return `${h}:${a}`;
  if (market === '1x2') return normDraw(h > a ? '1' : a > h ? '2' : 'N');
  if (market === 'btts') return h > 0 && a > 0 ? 'Oui' : 'Non';
  const line = { 'over-under-1-5': 1.5, 'over-under-2-5': 2.5, 'over-under-3-5': 3.5 }[market];
  if (line === undefined) return null;
  return h + a > line ? 'Over' : 'Under';
}

// Un match est « confirmé » seulement si le favori 1X2 est évaluable et juste.
export function matchHit(favorite, score) {
  if (!score || !favorite) return null;
  const outcome = outcomeOf(score);
  if (!outcome) return null;
  const fav = normDraw(String(favorite).toUpperCase());
  if (!['1', 'X', '2'].includes(fav)) return null;
  return normDraw(outcome) === fav;
}

/* ---------- Libellés des marchés et des signatures ---------- */

export const MARKET_LABELS = Object.freeze({
  '1x2': 'Résultat',
  btts: 'BTTS',
  'half-time': 'Mi-temps',
  'over-under-1-5': 'Buts 1,5',
  'over-under-2-5': 'Buts 2,5',
  'over-under-3-5': 'Buts 3,5',
  'half-full-time': 'Mi-temps / fin',
  'correct-score': 'Score exact',
});
export const marketLabel = (key) => MARKET_LABELS[String(key || '').toLowerCase()] || txt(key) || 'Marché';

// Sens du favori explicite pour les marchés de buts (« Plus de 2,5 buts »).
export function goalMarketLabel(key, favorite = null) {
  const parts = /^over-under-(\d)-(\d)$/.exec(String(key || ''));
  if (!parts || (favorite !== 'Over' && favorite !== 'Under')) return marketLabel(key);
  return `${favorite === 'Over' ? 'Plus de' : 'Moins de'} ${fmt1(Number(`${parts[1]}.${parts[2]}`))} buts`;
}

export const GOALS_PROFILE_LABELS = Object.freeze({
  G1: 'Moins de 1,5 · Moins de 2,5 · Moins de 3,5 buts',
  G2: 'Plus de 1,5 · Moins de 2,5 · Moins de 3,5 buts',
  G3: 'Plus de 1,5 · Plus de 2,5 · Moins de 3,5 buts',
  G4: 'Plus de 1,5 · Plus de 2,5 · Plus de 3,5 buts',
});
export const goalsProfileLabel = (code) => GOALS_PROFILE_LABELS[String(code || '').trim()] || txt(code);

export const BLOCK_LABELS = Object.freeze(['Résultat', 'BTTS', 'Mi-temps', 'Buts']);

// « 1 | Oui | ? | G2 » → parties lisibles (« ? » = bloc non observé, jamais inventé).
export function decodeSignature(code) {
  const parts = String(code || '')
    .split(/\s*[·|]\s*/)
    .map((p) => String(p).trim());
  return [0, 1, 2, 3].map((i) => {
    const part = parts[i] || '?';
    if (i === 3) return part === '?' ? 'Buts : non observé' : part === '*' ? 'Buts : tous' : goalsProfileLabel(part);
    return `${BLOCK_LABELS[i]} : ${part === '?' ? 'non observé' : part === '*' ? 'tous' : part}`;
  });
}
export const signatureLabel = (code) => decodeSignature(code).join(' · ');

/* ---------- Ligues ---------- */

const KNOWN_LEAGUES = Object.freeze({
  ligue1: ['#2f6bd6', 'L1'],
  ligue2: ['#4473c5', 'L2'],
  premierleague: ['#8e44ad', 'PL'],
  seriea: ['#1c8555', 'SA'],
  laliga: ['#e0912a', 'LL'],
  bundesliga: ['#d24139', 'BL'],
});

const AVATAR_INK = '#2b2118';
const AVATAR_WHITE = '#ffffff';

function colorToRgb(color) {
  const hex = /^#([0-9a-f]{6})$/i.exec(color || '');
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const hsl = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(color || '');
  if (!hsl) return [255, 255, 255];
  const h = Number(hsl[1]) / 360;
  const s = Number(hsl[2]) / 100;
  const l = Number(hsl[3]) / 100;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const chan = (t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [Math.round(chan(h + 1 / 3) * 255), Math.round(chan(h) * 255), Math.round(chan(h - 1 / 3) * 255)];
}

function luminance([r, g, b]) {
  const f = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(colorA, colorB) {
  const relA = luminance(colorToRgb(colorA));
  const relB = luminance(colorToRgb(colorB));
  const [hi, lo] = relA >= relB ? [relA, relB] : [relB, relA];
  return (hi + 0.05) / (lo + 0.05);
}

function inkForColor(color) {
  const rel = luminance(colorToRgb(color));
  const inkRel = luminance(colorToRgb(AVATAR_INK));
  const onWhite = 1.05 / (rel + 0.05);
  const onInk = (rel + 0.05) / (inkRel + 0.05);
  return onWhite >= onInk ? AVATAR_WHITE : AVATAR_INK;
}

function shadeForInk(color, ink) {
  const darken = ink === AVATAR_WHITE;
  const hsl = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(color || '');
  if (hsl) {
    const l = Math.max(12, Math.min(88, Number(hsl[3]) + (darken ? -3 : 3)));
    return `hsl(${hsl[1]} ${hsl[2]}% ${l}%)`;
  }
  const [r, g, b] = colorToRgb(color);
  const mix = (c) => Math.round(darken ? c * 0.94 : c + (255 - c) * 0.06);
  return `#${[mix(r), mix(g), mix(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

// Palette d'avatar lisible : encre au meilleur contraste, fond ajusté
// par paliers jusqu'à ≥4,5:1 si la couleur d'origine n'y arrive pas.
function avatarPalette(color) {
  let current = color;
  for (let i = 0; i < 24; i += 1) {
    const ink = inkForColor(current);
    if (contrastRatio(current, ink) >= 4.5) return { color: current, ink };
    current = shadeForInk(current, ink);
  }
  return { color: current, ink: inkForColor(current) };
}

export function leagueStyle(name) {
  const key = txt(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (KNOWN_LEAGUES[key]) {
    const { color, ink } = avatarPalette(KNOWN_LEAGUES[key][0]);
    return { color, short: KNOWN_LEAGUES[key][1], ink };
  }
  let h = 0;
  for (const ch of key) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  const { color, ink } = avatarPalette(`hsl(${Math.abs(h) % 360} 52% 42%)`);
  return {
    color,
    ink,
    short: (txt(name).match(/[A-Za-zÀ-ÿ]/g) || []).slice(0, 2).join('').toUpperCase() || 'LG',
  };
}

/* ---------- Dates ---------- */

export function fmtDate(ms, opts = {}) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  return new Intl.DateTimeFormat(locale(), opts).format(new Date(ms));
}
export const dayLabel = (ms) => fmtDate(ms, { weekday: 'long', day: 'numeric', month: 'long' });
export const timeLabel = (ms) => fmtDate(ms, { hour: '2-digit', minute: '2-digit' });

/* ---------- Statistiques calculées sur les matchs affichés ---------- */

// Seuls les matchs évaluables (favori présent, résultat connu) pèsent dans
// le taux et le Brier ; les autres restent comptés dans `played`.
export function evaluableStats(list) {
  const played = list.filter((m) => !m.up);
  const evaluable = played.filter((m) => m.res === 'c' || m.res === 'i');
  const ok = evaluable.filter((m) => m.res === 'c').length;
  const scored = evaluable.filter((m) => m.favProb != null);
  const brier = scored.length
    ? Math.round((scored.reduce((s, m) => s + (m.favProb / 100 - (m.res === 'c' ? 1 : 0)) ** 2, 0) / scored.length) * 1000) / 1000
    : null;
  return {
    played: played.length,
    evaluable: evaluable.length,
    hits: ok,
    taux: evaluable.length ? Math.round((ok / evaluable.length) * 1000) / 10 : null,
    brier,
  };
}

/* ---------- Chargement et normalisation ---------- */

function normalizeMatch(m) {
  const at = Date.parse(txt(m.kickoff || m.date));
  const played = Boolean(m.score);
  const hit = played ? matchHit(m.favori?.label, m.score) : null;
  const market = txt(m.marche) || null;
  const htScore = txt(m.miTemps) || null;
  const mOutcome = market && played ? outcomeForMarket(market, txt(m.score), htScore) : null;
  const mFavLabel = txt(m.favoriMarche?.label) || null;
  return {
    id: txt(m.fixtureId),
    at: Number.isFinite(at) ? at : 0,
    day: txt(m.date).slice(0, 10),
    league: txt(m.league) || '?',
    home: txt(m.home) || '—',
    away: txt(m.away) || '—',
    score: txt(m.score) || null,
    ht: txt(m.miTemps) || null,
    verified: m.verified ?? null,
    capturedAt: txt(m.capturedAt) || null,
    complet: Boolean(m.complet),
    marketsCount: num(m.marches),
    favLabel: txt(m.favori?.label) || null,
    favProb: num(m.favori?.probPct),
    marketFavLabel: mFavLabel,
    marketFavProb: num(m.favoriMarche?.probPct),
    marketKey: market,
    marketRes: !played ? null : mOutcome === null || !mFavLabel ? null : normDraw(mFavLabel) === mOutcome ? 'c' : 'i',
    signature: txt(m.signature) || null,
    coherent: m.coherent !== false,
    concordance: m.concordance && typeof m.concordance === 'object' ? m.concordance : null,
    // Parité matchPhase (src/observatoire.js) : passé de plus de 3 h
    // sans score = plus « à venir », même si le résultat n'est pas
    // encore vérifié côté serveur. Date seule : fin de jour.
    up: !played && !(Number.isFinite(at) && (at + (/^\d{4}-\d{2}-\d{2}$/.test(txt(m.kickoff || m.date)) ? 86_399_999 : 0)) < Date.now() - 3 * 3600_000),
    res: hit === null ? null : hit ? 'c' : 'i',
  };
}

/* ---------- Pages de matchs pilotées par le serveur ----------
 * La fenêtre récente (500) reste le chargement d'accueil, mais les fiches
 * et les suivis lisent leurs matchs via ces pages filtrées + compteurs. */
const matchesPageCache = new Map();

export function clearMatchesPages() {
  matchesPageCache.clear();
}

export async function loadMatchesPage(params = {}, fetcher = api.matches) {
  const q = {
    limit: params.limit ?? 20,
    offset: params.offset ?? 0,
    tri: params.tri || 'date-desc',
    source: params.source || 'observatoire',
  };
  if (params.when && params.when !== 'all') q.when = params.when;
  if (params.signature) q.signature = params.signature;
  if (params.fixtureId) q.fixtureId = params.fixtureId;
  if (params.market) q.market = params.market;
  if (params.league && params.league !== 'all') q.league = params.league;
  if (params.zone) q.zone = params.zone;
  if (params.date && params.date !== 'all') q.date = params.date;
  const key = JSON.stringify(q);
  if (matchesPageCache.has(key)) return matchesPageCache.get(key);
  const payload = await fetcher(q);
  const result = {
    matchs: (Array.isArray(payload?.matchs) ? payload.matchs : []).map(normalizeMatch),
    total: num(payload?.total) ?? 0,
    counts: payload?.counts || null,
    leagues: Array.isArray(payload?.leagues) ? [...payload.leagues].sort((a, b) => a.localeCompare(b, locale())) : [],
    dates: Array.isArray(payload?.dates) ? payload.dates : [],
    params: q,
  };
  matchesPageCache.set(key, result);
  return result;
}

// Marges (groupes de 1 à 3 blocs connus) : projection identique aux
// configurations, sans matchs locaux. Le tableau arrive vide au démarrage
// et n'est rempli qu'au premier écran qui en a besoin.
function mapMarges(raw) {
  return (Array.isArray(raw) ? raw : []).map((m) => ({
    ...m,
    code: txt(m.code),
    label: signatureLabel(txt(m.code)),
    parts: decodeSignature(txt(m.code)),
    n: num(m.n),
    taux: num(m.taux),
    // Le payload ne porte pas de brier au niveau marge : celui du marché
    // Résultat (même repli que les configurations complètes).
    brier: num(m.marches?.['1x2']?.brier) ?? num(m.brier),
    brierMulticlasse: num(m.marches?.['1x2']?.brier_multiclasse) ?? num(m.brier_multiclasse),
    roi: roiFrom(m.roi_indicatif),
    bestRoi: bestMarketRoi(m.marches),
    joues: num(m.joues),
    own: [],
  }));
}

// Chargement à la demande des marges (55 Ko gzip côté serveur) : Explorer
// cfg1/cfg2/cfg3, dialogue « Suivre », fiche d'une configuration marginale
// ou suivi existant sur un code marginal. Les autres écrans ne les paient
// jamais. La promesse est partagée pour éviter deux téléchargements
// concurrents.
export function loadMarges() {
  if (!state.data || state.data.margesLoaded) return Promise.resolve(state.data);
  if (state._margesLoading) return state._margesLoading;
  state._margesLoading = api
    .configurations({ minN: 1, parts: 'marges', view: 'app' })
    .then((payload) => {
      if (!state.data) return null;
      state.data.marges = mapMarges(payload?.marges);
      state.data.margesLoaded = true;
      return state.data;
    })
    .finally(() => { state._margesLoading = null; });
  return state._margesLoading;
}

// Cotes et calibration : chargées à la demande par l'écran Cotes.
// `full = false` demande la version légère (sans mouvement × ligue),
// suffisante pour l'écran Cotes ; les fiches marché / ligue demandent
// la version complète.
export async function loadOdds(full = true) {
  const payload = await api.odds(!full);
  if (!payload || payload.ok === false) throw new Error(payload?.error || 'Cotes indisponibles.');
  state.odds = payload;
  state.oddsFull = full;
  state.oddsLoadedAt = Date.now();
  return payload;
}

// Détecteur de schémas : chargé à la demande par l'écran Détecteur.
export async function loadDetector() {
  const payload = await api.detector();
  if (!payload || payload.ok === false) throw new Error(payload?.error || 'Détecteur indisponible.');
  state.detector = payload;
  state.detectorLoadedAt = Date.now();
  return payload;
}

// Fraîcheur des données d'écran : au-delà de ce délai, un chargement
// non forcé (navigation, retour au premier plan, intervalle) refetch
// réellement au lieu de resservir le premier instantané de session.
export const DATA_TTL_MS = 60_000;

export async function loadObservatoire(force = false) {
  const stale = !state.data || !state.loadedAt || Date.now() - state.loadedAt >= DATA_TTL_MS;
  if (!force && state.data && !stale) return state.data;
  clearMatchesPages();
  // Chaque source est independante : une defaillance transitoire (isolate
  // froid, 5xx) degrade son bloc au lieu de vider tout l'ecran.
  const emptyPage = { matchs: [], total: 0, counts: null, leagues: [], dates: [], params: {} };
  // Vue `app` : le serveur ne sérialise que les champs réellement lus
  // (pas de calibration, IC, avertissement ROI répété par cellule…).
  // `parts=configurations` : les marges (97 groupes) ne partent qu'aux
  // écrans qui les affichent, via loadMarges().
  const [cfgRes, perfRes, matchRes, overview, patterns, upPage, pastPage] = await Promise.all([
    api.configurations({ minN: 1, parts: 'configurations', view: 'app' }).catch(() => null),
    api.performance({ view: 'app' }).catch(() => null),
    api.matches({ limit: 500, source: 'observatoire' }).catch(() => null),
    api.overview().catch(() => null),
    api.patterns().catch(() => null),
    loadMatchesPage({ when: 'up', tri: 'date-asc', limit: 5 }).catch(() => emptyPage),
    loadMatchesPage({ when: 'past', tri: 'date-desc', limit: 5 }).catch(() => emptyPage),
  ]);

  // Échec total des sources cœur : ne pas maquiller une panne réseau en
  // Observatoire vide. ensureData transforme cette erreur en écran
  // « Données indisponibles » avec réessai ; les échecs partiels restent
  // dégradés par bloc et signalés via loadIssues.
  const loadIssues = [];
  if (!cfgRes) loadIssues.push('configurations');
  if (!perfRes) loadIssues.push('performance');
  if (!matchRes) loadIssues.push('matches');
  if (!overview) loadIssues.push('overview');
  if (!patterns) loadIssues.push('patterns');
  if (!cfgRes && !perfRes && !matchRes) {
    throw new Error('Données indisponibles : vérifiez votre connexion puis réessayez.');
  }

  const matches = (Array.isArray(matchRes?.matchs) ? matchRes.matchs : []).map(normalizeMatch);
  const byCode = new Map();
  const byLeague = new Map();
  for (const m of matches) {
    if (m.signature) {
      if (!byCode.has(m.signature)) byCode.set(m.signature, []);
      byCode.get(m.signature).push(m);
    }
    if (!byLeague.has(m.league)) byLeague.set(m.league, []);
    byLeague.get(m.league).push(m);
  }

  const configurations = (Array.isArray(cfgRes?.configurations) ? cfgRes.configurations : []).map((c) => {
    const own = byCode.get(txt(c.code)) || [];
    const s = evaluableStats(own);
    // Taux et matchs joués viennent du serveur (historique complet) : la
    // page de matchs est plafonnée, un recalcul local sous-estimerait les
    // longues périodes. Le serveur exclut déjà les matchs sans favori 1X2.
    const taux = num(c.taux);
    const joues = num(c.joues) ?? s.evaluable;
    return {
      ...c,
      code: txt(c.code),
      label: signatureLabel(c.code),
      parts: decodeSignature(c.code),
      n: num(c.n) ?? own.length,
      taux,
      // Brier du marché Résultat (1X2) servi par le serveur (historique
      // complet), pour rester identique à la carte du marché 1X2. Repli
      // local seulement si le serveur ne le fournit pas.
      brier: num(c.marches?.['1x2']?.brier) ?? s.brier,
      brierMulticlasse: num(c.marches?.['1x2']?.brier_multiclasse),
      roi: roiFrom(c.roi_indicatif),
      bestRoi: bestMarketRoi(c.marches),
      joues,
      own,
    };
  });

  // Marges serveur (1/2/3 blocs) : même forme que les configurations,
  // sans `own` (leurs matchs se lisent via les pages filtrées par motif).
  // Demandées à la demande ; le tableau reste vide au démarrage.
  const marges = mapMarges(cfgRes?.marges);

  const cells = Array.isArray(perfRes?.par_ligue_et_marche?.cells) ? perfRes.par_ligue_et_marche.cells : [];
  const zones = Object.entries(perfRes?.par_zone || {})
    .map(([name, m]) => ({
      name,
      taux: num(m.taux),
      brier: num(m.brier),
      brierMulticlasse: num(m.brier_multiclasse),
      ic95: Array.isArray(m.ic95) ? m.ic95 : null,
      roi: roiFrom(m.roi_indicatif),
      roiStaked: num(m.roi_indicatif?.staked),
      serie: Array.isArray(m.serie) ? m.serie : null,
      bestRoi: bestMarketRoiFromCells(cells, (cell) => zoneOfLeagueName(cell.league) === name),
      recent: m.recent || null,
      n: num(m.n) ?? 0,
    }))
    .filter((z) => z.n > 0)
    .sort((a, b) => b.n - a.n);

  const perMarket = perfRes?.par_marche || {};
  const markets = Object.entries(perMarket)
    .map(([key, m]) => ({
        key,
        label: goalMarketLabel(key, txt(m.favorite) || null),
        short: marketLabel(key),
        n: num(m.n) ?? 0,
        taux: num(m.taux),
        brier: num(m.brier),
        brierMulticlasse: num(m.brier_multiclasse),
        ic95: Array.isArray(m.ic95) ? m.ic95 : null,
        roi: roiFrom(m.roi_indicatif),
        roiStaked: num(m.roi_indicatif?.staked),
        recent: m.recent || null,
        serie: Array.isArray(m.serie) ? m.serie : null,
        favorite: txt(m.favorite) || null,
      }))
    .filter((m) => m.n > 0)
    .sort((a, b) => (b.taux ?? -1) - (a.taux ?? -1));

  const leagueNames = [
    ...new Set([
      ...(Array.isArray(matchRes?.leagues) ? matchRes.leagues : []),
      ...matches.map((m) => m.league),
    ].map(txt).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b, locale()));
  const perLeague = perfRes?.par_ligue || {};
  const leagues = leagueNames.map((name) => {
    const own = byLeague.get(name) || [];
    const local = evaluableStats(own);
    const compte = perLeague[name]?.compte1x2;
    return {
      name,
      ...leagueStyle(name),
      // Vérité serveur (compte 1X2 complet) plutôt que la fenêtre locale de 500.
      stats: compte
        ? { evaluable: compte.evaluable, hits: compte.hits, taux: compte.taux, brier: compte.brier, brierMulticlasse: num(compte.brier_multiclasse), serie: Array.isArray(compte.serie) ? compte.serie : null, ic95: compte.ic95 || null, played: local.played }
        : local,
      upcoming: own.filter((m) => m.up).length,
      roi: roiFrom(perLeague[name]?.roi_indicatif),
      roiStaked: num(perLeague[name]?.roi_indicatif?.staked),
      bestRoi: bestMarketRoiFromCells(cells, (cell) => cell.league === name),
      recent: compte?.recent || perLeague[name]?.recent || null,
      matches: own,
    };
  });

  const data = {
    overview,
    configurations,
    markets,
    leagues,
    matches,
    cells,
    tauxGlobal1x2: num(perMarket['1x2']?.taux),
    roiGlobal: roiFrom(perfRes?.roi_indicatif),
    roiWarning: txt(perfRes?.roi_indicatif?.avertissement) || txt(cfgRes?.avertissement) || '',
    marges,
    // Vrai si le serveur a déjà renvoyé les marges (ancien serveur sans
    // `parts`, ou réponse complète) : inutile de les redemander.
    margesLoaded: marges.length > 0,
    zones,
    patterns,
    loadIssues,
    upcomingMatches: upPage.matchs,
    latestMatches: pastPage.matchs,
    totalEvaluable: upPage.counts
      ? {
          played: upPage.counts.past,
          evaluable: upPage.counts.evaluable,
          hits: upPage.counts.hits,
          taux: upPage.counts.evaluable ? Math.round((upPage.counts.hits / upPage.counts.evaluable) * 1000) / 10 : null,
          brier: null,
        }
      : evaluableStats(matches),
  };
  migrateFollows(data);
  // Seul un vrai fetch avance l'horodatage de fraîcheur : l'assigner
  // aussi sur un retour cache (ancien ensureData) repoussait le TTL à
  // chaque tick et verrouillait l'écran sur son premier instantané.
  state.loadedAt = Date.now();
  return data;
}

/* ---------- Suivis (config / marché / ligue) ---------- */

// Ancien format : ligue = index numérique, marché = libellé (« Buts 2,5 »).
// Migration vers clé API du marché et nom de ligue, stables entre sessions.
const LABEL_TO_MARKET_KEY = Object.freeze({
  Résultat: '1x2',
  BTTS: 'btts',
  'Mi-temps': 'half-time',
  'Buts 1,5': 'over-under-1-5',
  'Buts 2,5': 'over-under-2-5',
  'Buts 3,5': 'over-under-3-5',
  'Mi-temps / fin': 'half-full-time',
  'Score exact': 'correct-score',
});

function migrateFollows(data) {
  let changed = false;
  for (const f of state.follows) {
    if (typeof f.lg === 'number') {
      f.lg = data.leagues[f.lg]?.name ?? null;
      changed = true;
    }
    if (f.mk && LABEL_TO_MARKET_KEY[f.mk]) {
      f.mk = LABEL_TO_MARKET_KEY[f.mk];
      changed = true;
    }
    const k = followKey(f.cfg ?? null, f.mk ?? null, f.lg ?? null, f.zone ?? null);
    if (f.k !== k) {
      f.k = k;
      changed = true;
    }
  }
  if (changed) saveFollows();
}

// Le serveur filtre les alertes Observatoire sur ce périmètre.
// Sans session Telegram (jeton), le serveur refuse de toute façon :
// inutile d'émettre le POST au boot d'un visiteur anonyme.
//
// Synchronisation sérialisée, dernier état gagnant : les appels rapides
// (enregistrer/retirer/boot) ne peuvent plus se croiser et écraser un
// périmètre récent par un ancien. Si le local est vide, on hydrate
// d'abord depuis le serveur (autre appareil) au lieu d'écraser son
// périmètre par une liste vide ; un GET en échec avorte le POST vide
// et sera retenté à la prochaine synchronisation.
let followsSyncChain = Promise.resolve();
let serverFollowsChecked = false;

export function importServerFollows(list) {
  if (state.follows.length || !Array.isArray(list) || !list.length) return false;
  const mapped = list
    .filter((f) => f && (f.cfg || f.mk || f.lg || f.zone))
    .map((f) => ({
      k: followKey(f.cfg || null, f.mk || null, f.lg || null, f.zone || null),
      cfg: f.cfg || null, mk: f.mk || null, lg: f.lg || null, zone: f.zone || null,
      mode: 'all',
      min: ['all', 'mid', 'low', 'high'].includes(f.min) ? f.min : 'all',
      ev: { up: true, res: true, rem: false },
    }));
  if (!mapped.length) return false;
  state.follows = mapped;
  saveFollows();
  return true;
}

export function syncFollows() {
  if (!getToken()) return Promise.resolve(null);
  // Vue publique retardée : les alertes et suivis serveur sont réservés Pro.
  if (isDelayedAccess()) return Promise.resolve(null);
  followsSyncChain = followsSyncChain.then(async () => {
    try {
      if (!state.follows.length && !serverFollowsChecked) {
        const info = await api.alertes().catch(() => null);
        if (!info) return null; // ne pas écraser le serveur sur un doute transitoire
        serverFollowsChecked = true;
        importServerFollows(info?.regles?.followedObservatoire);
      }
      const followedObservatoire = state.follows
        .filter((f) => f.mode !== 'none')
        .map((f) => ({ cfg: f.cfg || null, mk: f.mk || null, lg: f.lg || null, zone: f.zone || null, min: f.min || 'all' }));
      const res = await api.setAlertRules({ onlyFollowedObservatoire: true, followedObservatoire });
      return res?.regles ? res : null;
    } catch {
      return null;
    }
  });
  return followsSyncChain;
}

export function toggleFollow({ cfg = null, mk = null, lg = null, zone = null }) {
  const k = followKey(cfg, mk, lg, zone);
  const existing = state.follows.find((f) => f.k === k);
  if (existing) {
    state.follows = state.follows.filter((f) => f.k !== k);
  } else {
    state.follows.push({ k, cfg, mk, lg, zone, mode: 'all', ev: { up: true, res: true, rem: false }, min: 'all' });
  }
  saveFollows();
  syncFollows();
  return !existing;
}

// Enregistre (ou remplace) un suivi librement combiné depuis le dialogue
// « Personnaliser ». `oldKey` désigne le suivi édité (null pour un ajout).
// Un périmètre sans aucun critère est rejeté : il alerterait sur tout.
// Retourne le suivi enregistré, ou null si le périmètre est vide.
export function saveFollowDraft(draft) {
  const d = draft || {};
  const cfg = d.cfg || null;
  const mk = d.mk || null;
  const lg = d.lg || null;
  const zone = d.zone || null;
  if (!cfg && !mk && !lg && !zone) return null;
  const k = followKey(cfg, mk, lg, zone);
  const min = ['all', 'mid', 'low', 'high'].includes(d.min) ? d.min : 'all';
  const previous = state.follows.find((f) => f.k === d.oldKey) || state.follows.find((f) => f.k === k);
  const next = {
    ...(previous || {}),
    k, cfg, mk, lg, zone,
    mode: d.mode === 'none' ? 'none' : 'all',
    min,
    ev: previous?.ev || { up: true, res: true, rem: false },
  };
  state.follows = state.follows.filter((f) => f.k !== d.oldKey && f.k !== k);
  state.follows.push(next);
  saveFollows();
  syncFollows();
  return next;
}

// Même motif que le serveur (src/telegramAlerts.js) : « * » joker de
// marge, « ? » exact. Dupliqué ici : le client ne peut pas importer src/.
export function signatureMatchesPattern(pattern, code) {
  const want = String(pattern || '').split('|').map((part) => part.trim());
  const have = String(code || '').split('|').map((part) => part.trim());
  if (!want.length || want.length !== have.length) return false;
  return want.every((part, idx) => part === '*' || part === have[idx]);
}

export function followMatches(f) {
  const data = state.data;
  if (!data) return [];
  return data.matches.filter(
    (m) =>
      (!f.cfg || (m.signature && signatureMatchesPattern(f.cfg, m.signature))) &&
      (!f.mk || m.signature && configurationHasMarket(m.signature, f.mk, data)) &&
      (!f.lg || m.league === f.lg) &&
      (!f.zone || zoneOfLeagueName(m.league) === f.zone)
  );
}

export async function loadFollowPage(f, fetcher) {
  const page = await loadMatchesPage(
    {
      signature: f.cfg || undefined,
      market: f.mk || undefined,
      zone: f.zone || undefined,
      league: f.lg || 'all',
      when: 'up',
      tri: 'date-asc',
      limit: 10,
    },
    fetcher
  );
  return { counts: page.counts, upcoming: page.matchs };
}

function configurationHasMarket(code, mk, data) {
  const c = data.configurations.find((x) => x.code === code);
  if (c) return Boolean(c.marches?.[mk]);
  // Match d'une marge (ou motif marginal) : le marché existe si un groupe
  // conforme au motif l'a évalué.
  return (data.marges || []).some((m) => signatureMatchesPattern(m.code, code) && m.marches?.[mk]);
}

// ROI d'un suivi : poolé sur le périmètre suivi (tous marchés, ou le seul
// marché suivi), jamais le maximum a posteriori d'un seul marché.
export function followBestRoi(f) {
  const data = state.data;
  if (!data) return null;
  const pooledObj = (roiPct, staked) => (roiPct == null ? null : { pooled: true, roiPct, staked: staked ?? null });
  if (f.cfg) {
    const c = data.configurations.find((x) => x.code === f.cfg) || (data.marges || []).find((x) => x.code === f.cfg);
    if (!c) return null;
    if (f.mk) {
      const entry = c.marches?.[f.mk];
      return pooledObj(roiFrom(entry?.roi_indicatif), num(entry?.roi_indicatif?.staked));
    }
    if (f.lg) {
      const r = c.roi_par_ligue?.[f.lg];
      if (r) return pooledObj(roiFrom(r), num(r.staked));
      const b = configLeagueRoi(c, f.lg);
      return b ? pooledObj(b.roiPct, b.staked) : null;
    }
    return pooledObj(roiFrom(c.roi_indicatif), num(c.roi_indicatif?.staked));
  }
  if (f.mk) {
    const m = data.markets.find((x) => x.key === f.mk);
    return m ? pooledObj(m.roi, m.roiStaked) : null;
  }
  if (f.lg) {
    const pooled = pooledRoi((data.cells || []).filter((cell) => cell.league === f.lg).map((cell) => cell.roi_indicatif));
    return pooled ? pooledObj(pooled.roiPct, pooled.staked) : null;
  }
  if (f.zone) {
    const pooled = pooledRoi((data.cells || []).filter((cell) => zoneOfLeagueName(cell.league) === f.zone).map((cell) => cell.roi_indicatif));
    if (pooled) return pooledObj(pooled.roiPct, pooled.staked);
    const z = (data.zones || []).find((x) => x.name === f.zone);
    return z ? pooledObj(z.roi, z.roiStaked) : null;
  }
  return null;
}

export function followRoi(f) {
  return followBestRoi(f)?.roiPct ?? null;
}

export function followTitle(f) {
  const parts = [];
  if (f.cfg) parts.push(`${t('Configuration')} ${f.cfg}`);
  if (f.mk) parts.push(marketLabel(f.mk));
  if (f.lg) parts.push(f.lg);
  if (f.zone) parts.push(`${t('Zone')} ${f.zone}`);
  return parts.join(' · ') || t('Suivi');
}

/* ---------- Explorateur dynamique (regroupements croisés) ---------- */

// Lignes homogènes pour explorer les données selon la dimension choisie :
// configuration, marché, ligue, marché × ligue, configuration × marché,
// configuration × ligue. Chaque ligne porte toujours son échantillon (n),
// son taux, sa précision et son ROI quand il est calculable — jamais un
// chiffre sans le nombre de matchs qui le soutient.
// `href` est construit par la vue selon la dimension la plus précise.
export function buildExplorerRows(data, group = 'cfg') {
  if (!data) return [];
  if (group === 'mk') {
    return data.markets.map((m) => ({
        label: m.label,
        detail: `${m.favorite ? `Favori le plus fréquent : ${favoriteLabel(m.key, m.favorite)} · ` : ''}${m.n} matchs évaluables`,
        taux: m.taux, brier: m.brier, ic95: m.ic95 ?? null, roi: m.roi ?? null, roiStaked: m.roiStaked ?? null, n: m.n, mk: m.key, favorite: m.favorite ?? null, lg: null, cfg: null,
      }));
  }
  if (group === 'lg') {
    return data.leagues.map((l) => {
      const pooled = pooledRoi((data.cells || []).filter((cell) => cell.league === l.name).map((cell) => cell.roi_indicatif));
      return {
        label: l.name,
        detail: `${l.stats.evaluable} joués évaluables · ${l.upcoming} à venir`,
        taux: l.stats.taux, brier: l.stats.brier, brier_multiclasse: l.stats.brierMulticlasse ?? null, ic95: l.stats.ic95 ?? null, roi: pooled?.roiPct ?? null, roiStaked: pooled?.staked ?? null, n: l.stats.evaluable, mk: null, lg: l.name, cfg: null,
      };
    });
  }
  if (group === 'mk-lg') {
    return (data.cells || []).map((cell) => ({
      label: `${goalMarketLabel(cell.market, txt(cell.favorite) || null)} · ${cell.league}`,
      detail: `${cell.n} matchs évaluables`,
      taux: num(cell.taux), brier: num(cell.brier), brier_multiclasse: num(cell.brier_multiclasse), qValue: num(cell.qValue), significant: cell.significant === true, ic95: cell.ic95 ?? null, roi: roiFrom(cell.roi_indicatif), roiStaked: num(cell.roi_indicatif?.staked), n: num(cell.n) ?? 0,
      mk: cell.market, favorite: txt(cell.favorite) || null, lg: cell.league, cfg: null,
    }));
  }
  if (group === 'cfg-mk') {
    const rows = [];
    for (const c of data.configurations) {
      for (const [key, m] of Object.entries(c.marches || {})) {
        rows.push({
          label: `${c.label} · ${goalMarketLabel(key, txt(m.favorite) || null)}`,
          detail: c.code,
          taux: num(m.taux), brier: num(m.brier), brier_multiclasse: num(m.brier_multiclasse) ?? null, ic95: m.ic95 ?? null, roi: roiFrom(m.roi_indicatif), roiStaked: num(m.roi_indicatif?.staked), n: num(m.n) ?? 0,
          mk: key, favorite: txt(m.favorite) || null, lg: null, cfg: c.code,
        });
      }
    }
    return rows;
  }
  if (group === 'cfg-lg') {
    const rows = [];
    for (const c of data.configurations) {
      for (const [name, r] of Object.entries(c.roi_par_ligue || {})) {
        const s = evaluableStats(c.own.filter((m) => m.league === name));
        if (!r.n && !s.evaluable && !r.evaluable) continue;
        rows.push({
          label: `${c.label} · ${name}`,
          detail: c.code,
          taux: num(r.taux) ?? s.taux, brier: num(r.brier) ?? s.brier, brier_multiclasse: num(r.brier_multiclasse) ?? null, ic95: r.ic95 ?? null, roi: roiFrom(r.roi_indicatif) ?? num(r.roiPct), roiStaked: num(r.roi_indicatif?.staked) ?? num(r.staked), n: num(r.evaluable) ?? s.evaluable,
          mk: null, lg: name, cfg: c.code,
        });
      }
    }
    return rows;
  }
  if (group === 'zone-mk') {
    const zoneOf = (lg) => { const n = txt(lg); const i = n.indexOf(':'); return i > 0 ? n.slice(0, i).trim() : n; };
    const agg = new Map();
    for (const cell of data.cells || []) {
      const zone = zoneOf(cell.league);
      const key = `${zone}||${cell.market}`;
      const cur = agg.get(key) || { zone, market: cell.market, n: 0, hits: 0, brierSum: 0, brierMultiSum: 0, brierMultiN: 0, staked: 0, profit: 0, favCounts: new Map() };
      cur.n += num(cell.n) ?? 0;
      if (cell.favorite) cur.favCounts.set(cell.favorite, (cur.favCounts.get(cell.favorite) || 0) + (num(cell.n) ?? 0));
      cur.hits += num(cell.hits) ?? 0;
      if (Number.isFinite(cell.brier)) cur.brierSum += cell.brier * (num(cell.n) ?? 0);
      if (Number.isFinite(cell.brier_multiclasse)) { cur.brierMultiSum += cell.brier_multiclasse * (num(cell.n) ?? 0); cur.brierMultiN += num(cell.n) ?? 0; }
      const s = num(cell.roi_indicatif?.staked);
      const p = num(cell.roi_indicatif?.profitUnits);
      if (s != null && p != null && s > 0) { cur.staked += s; cur.profit += p; }
      agg.set(key, cur);
    }
    return [...agg.values()].map((a) => {
      let favorite = null; let bestCount = 0;
      for (const [label, count] of a.favCounts) if (count > bestCount) { favorite = label; bestCount = count; }
      return {
        label: `${a.zone} · ${goalMarketLabel(a.market, favorite)}`,
        detail: `${a.n} évaluations (tous marchés)`,
        taux: a.n ? Math.round((a.hits / a.n) * 1000) / 10 : null,
        brier: a.n ? Math.round((a.brierSum / a.n) * 1000) / 1000 : null,
        brier_multiclasse: a.brierMultiN ? Math.round((a.brierMultiSum / a.brierMultiN) * 1000) / 1000 : null,
        roi: pooledRoi([{ staked: a.staked, profitUnits: a.profit }])?.roiPct ?? null, roiStaked: a.staked || null, n: a.n, mk: a.market, favorite, lg: null, cfg: null, zone: a.zone, zoneMk: true,
      };
    });
  }
  if (group === 'zone') {
    return (data.zones || []).map((z) => {
      const pooled = pooledRoi((data.cells || []).filter((cell) => zoneOfLeagueName(cell.league) === z.name).map((cell) => cell.roi_indicatif));
      return {
        label: z.name,
        detail: `${z.n} évaluations (tous marchés)`,
        taux: z.taux, brier: z.brier, brier_multiclasse: z.brierMulticlasse ?? null, ic95: z.ic95 ?? null, roi: pooled?.roiPct ?? z.roi ?? null, roiStaked: pooled?.staked ?? z.roiStaked ?? null, n: z.n, mk: null, lg: null, cfg: null, zone: z.name,
      };
    });
  }
  if (group === 'cfg3' || group === 'cfg2' || group === 'cfg1') {
    const pop = group === 'cfg3' ? 3 : group === 'cfg2' ? 2 : 1;
    return (data.marges || [])
      .filter((m) => m.blocsConnus === pop)
      .map((m) => ({
        label: m.label, detail: m.code, taux: m.taux, brier: m.brier, brier_multiclasse: m.brierMulticlasse ?? null, ic95: m.ic95 ?? null, roi: roiFrom(m.roi_indicatif), roiStaked: num(m.roi_indicatif?.staked), n: m.joues, recent: m.recent || null,
        mk: null, lg: null, cfg: m.code,
      }));
  }
  // group === 'cfg' (défaut) — ROI poolé de la configuration (tous marchés),
  // pas le maximum a posteriori d'un seul marché.
  return data.configurations.map((c) => ({
    label: c.label,
    detail: `${c.code} · ${c.n} matchs observés`,
    taux: c.taux, brier: c.brier, brier_multiclasse: c.brierMulticlasse ?? null, ic95: c.ic95 ?? null, roi: roiFrom(c.roi_indicatif), roiStaked: num(c.roi_indicatif?.staked), n: c.joues, mk: null, lg: null, cfg: c.code,
    recent: c.recent || null,
  }));
}

/* ---------- Pages dédiées : marges et croisements ----------
 * Les lignes Explorer ont des pages propres (routes /marge/... et
 * /config-ligue|config-marche|marche-ligue|zone-marche/...) : ces helpers
 * retrouvent la ligne exacte affichée dans l'Explorer, pour que la fiche
 * dédiée montre les mêmes chiffres que la ligne cliquée — jamais ceux de
 * l'entité principale seule.
 */

export const CROSS_TYPES = Object.freeze({
  'config-ligue': 'cfg-lg',
  'config-marche': 'cfg-mk',
  'marche-ligue': 'mk-lg',
  'zone-marche': 'zone-mk',
});

export function marginalByCode(data, code) {
  return (data?.marges || []).find((m) => m.code === code) || null;
}

// « 1 | * | 1 | G4 » → 3 blocs connus, 1 bloc libre. Le `*` d'une marge
// est un choix de regroupement (tous les matchs, quel que soit ce bloc),
// pas un bloc non observé (`?`) : d'où un vocabulaire dédié.
export function marginalBlocks(code) {
  const parts = String(code || '').split('|').map((part) => part.trim());
  const libres = parts.filter((part) => part === '*').length;
  return { parts, known: parts.length - libres, libres };
}

export function crossRow(data, type, a, b) {
  const group = CROSS_TYPES[type];
  if (!group || !data) return null;
  const rows = buildExplorerRows(data, group);
  if (type === 'config-ligue') return rows.find((r) => r.cfg === a && r.lg === b) || null;
  if (type === 'config-marche') return rows.find((r) => r.cfg === a && r.mk === b) || null;
  if (type === 'marche-ligue') return rows.find((r) => r.mk === a && r.lg === b) || null;
  return rows.find((r) => r.zone === a && r.mk === b) || null;
}

export const crossPageKey = (type, a, b) => `cross:${type}:${a}|${b}`;

// Paramètres /matches (serveur) du périmètre croisé : mêmes filtres que
// les suivis combinés, côté « joués » pour rester aligné sur le `n` de la ligne.
export function crossMatchesParams(type, a, b) {
  if (type === 'config-ligue') return { signature: a, league: b, when: 'past' };
  if (type === 'config-marche') return { signature: a, market: b, when: 'past' };
  if (type === 'marche-ligue') return { market: a, league: b, when: 'past' };
  if (type === 'zone-marche') return { zone: a, market: b, when: 'past' };
  return {};
}
