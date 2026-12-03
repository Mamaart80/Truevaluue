// Adaptateur entre les réponses API réelles (snake_case) et les formes courtes
// utilisées par l'interface (changelog, entrées 002/008/010/011). Aucune donnée
// n'est inventée : les champs absents restent null et s'affichent « — ».

import { api } from './api.js';
import { state } from './state.js';
import { dateFmt } from './i18n.js';
import { roiFrom, MIN_ROI_STAKED } from './ui/metrics.js';

function kickoffLabel(raw) {
  if (!raw) return '—';
  const at = new Date(raw);
  if (Number.isNaN(at.getTime())) return String(raw).slice(11, 16) || '—';
  const days = Math.round((at.getTime() - Date.now()) / 86_400_000);
  const day = days === 0 ? 'Auj.' : days === 1 ? 'Dem.' : days === -1 ? 'Hier' : dateFmt(at, { day: 'numeric', month: 'short' });
  const hour = at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return `${day} ${hour}`;
}

// `Number.isFinite(+null)` est vrai : il faut explicitement rejeter null/vide.
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const txt = (v) => (v == null ? '' : String(v));
const norm = (v) =>
  txt(v)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
const round = (v, n = 1) => {
  const x = num(v);
  return x === null ? null : Math.round(x * 10 ** n) / 10 ** n;
};

export const MARKET_LABELS = Object.freeze({
  '1x2': 'Résultat',
  btts: 'BTTS',
  'half-time': 'Mi-temps',
  'over-under-1-5': 'Buts 1,5',
  'over-under-2-5': 'Buts 2,5',
  'over-under-3-5': 'Buts 3,5',
});
export const marketLabel = (key) =>
  MARKET_LABELS[String(key || '').toLowerCase()] || txt(key) || 'Marché';

// Un marché de buts couvre les deux sens : le libellé doit dire lequel est
// favorisé. La clé (`k`) reste stable pour les filtres et les suivis, seul le
// libellé affiché (`dl`) devient précis.
export function goalMarketLabel(key, favorite = null) {
  const parts = /^over-under-(\d)-(\d)$/.exec(String(key || ''));
  if (!parts || (favorite !== 'Over' && favorite !== 'Under')) return marketLabel(key);
  const direction = favorite === 'Over' ? 'Plus de' : 'Moins de';
  return `${direction} ${parts[1]},${parts[2]} buts`;
}

export const GOALS_PROFILE_LABELS = Object.freeze({
  G1: 'Moins de 1,5 · Moins de 2,5 · Moins de 3,5 buts',
  G2: 'Plus de 1,5 · Moins de 2,5 · Moins de 3,5 buts',
  G3: 'Plus de 1,5 · Plus de 2,5 · Moins de 3,5 buts',
  G4: 'Plus de 1,5 · Plus de 2,5 · Plus de 3,5 buts',
});
export const goalsProfileLabel = (code) => GOALS_PROFILE_LABELS[String(code || '').trim()] || txt(code);

export const BLOCK_LABELS = Object.freeze(['Résultat', 'BTTS', 'Mi-temps', 'Profil de buts']);

const KNOWN_LEAGUES = Object.freeze({
  ligue1: ['#2f6bd6', 'L1'],
  premierleague: ['#8e44ad', 'PL'],
  seriea: ['#1e8e5a', 'SA'],
  laliga: ['#e0912a', 'LL'],
  bundesliga: ['#d6423a', 'BL'],
});

export function lgInfo(name) {
  const key = norm(name).replace(/[^a-z0-9]/g, '');
  if (KNOWN_LEAGUES[key]) return { col: KNOWN_LEAGUES[key][0], short: KNOWN_LEAGUES[key][1] };
  let h = 0;
  for (const ch of key) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  const hue = Math.abs(h) % 360;
  return { col: `hsl(${hue} 52% 42%)`, short: (txt(name).match(/[A-Za-zÀ-ÿ]/g) || []).slice(0, 2).join('').toUpperCase() || 'LG' };
}

function mkMarket(raw) {
  const b = num(raw.betfair_pct ?? raw.b);
  const p = num(raw.polymarket_pct ?? raw.p);
  const sp = num(raw.spread_pts ?? raw.sp);
  const e = num(raw.ecart_pts ?? raw.e ?? (b !== null && p !== null ? round(b - p) : null));
  const n = num(raw.valeur_nette_pts ?? raw.n ?? (e !== null && sp !== null ? round(e - sp) : e));
  return {
    k: txt(raw.marche ?? raw.k) || 'Marché',
    b,
    p,
    sp,
    e,
    n,
    issue: txt(raw.issue ?? raw.ld) || null,
  };
}

function finalize(id, h, a, lg, t, liq, mk) {
  const markets = (mk || []).filter((m) => m.b !== null || m.p !== null || m.n !== null);
  const pm = markets.filter((m) => m.p !== null);
  const ranked = [...(pm.length ? pm : markets)].sort((x, y) => (y.n ?? -99) - (x.n ?? -99));
  const best = ranked[0] || mkMarket({});
  return {
    id,
    h: txt(h) || '—',
    a: txt(a) || '—',
    lg: txt(lg),
    t: kickoffLabel(t),
    liq: num(liq) ?? 0,
    mk: markets,
    pm: pm.length > 0,
    tier: pm.length && markets.length > 1 ? 1 : markets.length > 1 ? 2 : 3,
    i: best.k,
    b: best.b,
    p: best.p,
    sp: best.sp,
    e: best.e,
    n: best.n,
  };
}

export async function loadSources() {
  try {
    return await api.sources();
  } catch {
    return null;
  }
}

export async function loadEcarts(force = false) {
  if (!force && state.cache.ec) return state.cache.ec;
  const data = await api.ecarts('all');
  const byKey = new Map();
  state.ecartIds = {};
  for (const card of data?.ecarts || []) {
    const key = txt(card.fixture_key || card.id);
    if (!key) continue;
    if (!byKey.has(key)) {
      byKey.set(key, {
        key,
        h: card.match?.home,
        a: card.match?.away,
        lg: card.match?.league,
        t: card.match?.kickoff,
        liq: 0,
        mk: [],
      });
      state.ecartIds[key] = card.id;
    }
    const entry = byKey.get(key);
    const liquidity = num(card.liquidite_polymarket_usd);
    if (liquidity !== null) entry.liq = Math.max(entry.liq, liquidity);
    const market = mkMarket(card);
    if (!entry.mk.some((m) => m.k === market.k && m.b === market.b && m.p === market.p)) entry.mk.push(market);
  }
  const matches = [...byKey.values()]
    .map((e) => finalize(e.key, e.h, e.a, e.lg, e.t, e.liq, e.mk))
    .sort((x, y) => (y.n ?? -99) - (x.n ?? -99) || y.liq - x.liq);
  state.cache.ec = { matches, total: num(data?.total) ?? matches.length };
  return state.cache.ec;
}

export async function loadEcartDetail(id) {
  const wanted = state.ecartIds[id] || id;
  const d = await api.ecart(wanted);
  const row = d?.toutes_issues || [];
  const markets = (row.length ? row.map(mkMarket) : [mkMarket(d)]).map((m) => ({ ...m, k: marketLabel(m.k) }));
  return finalize(
    txt(d?.fixture_key || id),
    d?.match?.home,
    d?.match?.away,
    d?.match?.league,
    d?.match?.kickoff,
    d?.liquidite_polymarket_usd,
    markets
  );
}

const RESULT_LABEL = { Confirmé: 'c', Infirmé: 'i', Remboursé: 'r' };

export async function loadBilan(periode = '30', force = false) {
  if (!force && state.cache.bi[periode]) return state.cache.bi[periode];
  const d = await api.bilan(periode);
  const F = (d?.derniers_resultats || []).map((r, i) => {
    const [h, a] = txt(r.match).split(/\s+[–-]\s+/);
    const at = Date.parse(r.date || '');
    return {
      id: `bi:${i}`,
      h: txt(h),
      a: txt(a),
      lg: '',
      d: Number.isFinite(at) ? at : 0,
      t: r.date ? new Date(r.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '—',
      i: txt(r.issue) || '—',
      b: null,
      p: null,
      sp: null,
      e: null,
      n: null,
      sc: txt(r.score) || '—',
      res: RESULT_LABEL[r.resultat] || null,
      src: 'Observatoire',
    };
  });
  const ok = F.filter((m) => m.res === 'c').length;
  const bad = F.filter((m) => m.res === 'i').length;
  const rf = F.filter((m) => m.res === 'r').length;
  const dOk = ok + bad;
  const st = {
    n: F.length,
    d: dOk,
    ok,
    bad,
    rf,
    // Sans données décidées, le taux reste inconnu : jamais un 0 inventé.
    t: num(d?.precision?.taux_confirmation) ?? (dOk ? Math.round((ok / dOk) * 100) : null),
    bb: num(d?.precision?.betfair_brier),
    bp: num(d?.precision?.polymarket_brier),
    roi: num(d?.rendement_theorique?.unites),
    roi_n: num(d?.rendement_theorique?.roi_n),
    precision_warning: txt(d?.precision?.sample_warning),
    roi_warning: txt(d?.rendement_theorique?.sample_warning),
  };
  state.cache.bi[periode] = {
    st,
    F,
    periode: d?.periode || periode,
    avertissement: txt(d?.rendement_theorique?.avertissement),
  };
  return state.cache.bi[periode];
}

export async function loadResultats(force = false) {
  if (!force && state.cache.rs) return state.cache.rs;
  const d = await api.resultats();
  // Jonction avec les écarts chargés : probabilités et écart si le match est suivi.
  const ecarts = state.cache.ec?.matches || [];
  const byNames = new Map(
    ecarts.map((m) => [`${norm(m.h)}|${norm(m.a)}`, m])
  );
  const items = (d?.resultats || []).map((r) => {
    const ec = byNames.get(`${norm(r.h)}|${norm(r.a)}`);
    const at = num(r.d) ?? Date.parse(r.date || '');
    return {
      id: txt(r.id),
      h: txt(r.h) || '—',
      a: txt(r.a) || '—',
      lg: txt(r.lg),
      st: r.st === 'live' ? 'live' : 'ft',
      sc: txt(r.sc) || '—',
      res: ['c', 'i', 'r'].includes(r.res) ? r.res : null,
      src: txt(r.src) || 'Observatoire',
      min: txt(r.min) || null,
      d: Number.isFinite(at) ? at : 0,
      t: r.date ? new Date(r.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : '—',
      k: ec?.i || '',
      b: ec?.b ?? null,
      p: ec?.p ?? null,
      sp: ec?.sp ?? null,
      e: ec?.e ?? null,
      n: ec?.n ?? null,
      i: ec?.i || `${txt(r.h)} gagne`,
      liq: ec?.liq ?? 0,
    };
  });
  state.cache.rs = { items, avertissement: txt(d?.avertissement), sources: d?.sources || null };
  return state.cache.rs;
}

export function outcomeOf(score) {
  if (!score) return null;
  const [h, a] = String(score).split(/[-–]/).map((v) => Number(v));
  if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
  return h > a ? '1' : a > h ? '2' : 'N';
}

// Le nul est « X » côté favori Lab et « N » côté score : on unifie les deux.
const normDraw = (x) => (x === 'N' || x === 'X' ? 'X' : x);

/**
 * Un match « confirmé » si le favori 1X2 correspond à l'issue réelle.
 * Renvoie `null` si le score ou le favori manque, ou si le favori n'est pas 1/X/2.
 */
export function matchHit(favorite, score) {
  if (!score || !favorite) return null;
  const outcome = outcomeOf(score);
  if (!outcome) return null;
  const fav = normDraw(String(favorite).toUpperCase());
  if (!['1', 'X', '2'].includes(fav)) return null;
  return normDraw(outcome) === fav;
}

export async function loadLab(force = false) {
  if (!force && state.cache.lab) return state.cache.lab;
  const [cfgRes, perfRes, matchRes] = await Promise.all([
    api.labConfigurations({ minN: 1 }),
    api.labPerformance({}),
    api.labMatches({ limit: 500, source: 'flashscore' }),
  ]);
  const matchesRaw = Array.isArray(matchRes?.matchs) ? matchRes.matchs : [];
  // La liste de ligues vient de l'API : une ligue sans match dans la page
  // courante ne doit pas disparaître de la navigation.
  const names = [...new Set([...(Array.isArray(matchRes?.leagues) ? matchRes.leagues : []), ...matchesRaw.map((m) => m.league)].map(txt).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'fr'));
  const LG = names.map((name) => {
    const info = lgInfo(name);
    return [name, info.col, [], info.short];
  });
  const lgIndex = new Map(LG.map((l, i) => [l[0], i]));
  const perMarket = perfRes?.par_marche || {};
  const perLeague = perfRes?.par_ligue || {};
  // Le seuil s'applique au nombre de paris cotés (`staked`), pas au nombre de
  // matchs : un match couvre jusqu'à six marchés.
  const roiGlobal = roiFrom(perfRes?.roi_indicatif, MIN_ROI_STAKED);
  const mkKeys = Object.keys(perMarket);
  const MK = (mkKeys.length ? mkKeys : ['1x2', 'btts', 'half-time', 'over-under-2-5']).map(marketLabel);
  const MKA = [...mkKeys]
    .map((k) => {
      const m = perMarket[k] || {};
      return {
        k: marketLabel(k),
        key: k,
        n: num(m.n) ?? 0,
        t: num(m.taux),
        br: num(m.brier),
        // ROI du marché, pas le ROI global recopié partout.
        roi: roiFrom(m.roi_indicatif, MIN_ROI_STAKED),
        dl: goalMarketLabel(k, m.favorite),
        favorite: txt(m.favorite) || null,
      };
    })
    .filter((m) => m.n > 0)
    .sort((a, b) => (b.t ?? -1) - (a.t ?? -1));

  const matchList = matchesRaw.map((m) => {
    // Source unique Flashscore : le score affiché fait foi, sans condition de
    // recoupement externe.
    const played = Boolean(m.score);
    const favorite = txt(m.favori?.label);
    const prob = num(m.favori?.probPct);
    const hit = played ? matchHit(favorite, m.score) : null;
    return {
      d: Date.parse(`${txt(m.date)}T00:00:00Z`) || 0,
      tm: txt(m.date).slice(5),
      li: lgIndex.get(txt(m.league)) ?? 0,
      h: txt(m.home) || '—',
      a: txt(m.away) || '—',
      lg: txt(m.league),
      b: prob,
      p: null,
      up: !played,
      res: played && hit != null ? (hit ? 'c' : 'i') : null,
      sc: txt(m.score) || null,
      ht: txt(m.miTemps) || null,
      ver: m.verified ?? null,
      complet: Boolean(m.complet),
      intensity: txt(m.intensity) || null,
      marches: num(m.marches),
      fav: txt(m.favori?.label) || null,
      src: txt(m.source) || 'flashscore',
      k: 'Résultat',
      cc: txt(m.signature) || '—',
      fixtureId: txt(m.fixtureId),
    };
  });

  const statsFor = (list) => {
    const played = list.filter((m) => !m.up);
    // Un match au score connu mais sans résultat de signal évaluable (favori
    // absent) ne doit pas peser dans le taux ni le Brier.
    const v = played.filter((m) => m.res === 'c' || m.res === 'i');
    const ok = v.filter((m) => m.res === 'c').length;
    const scored = v.filter((m) => m.b !== null);
    const brier = scored.length
      ? round(scored.reduce((s, m) => s + (m.b / 100 - (m.res === 'c' ? 1 : 0)) ** 2, 0) / scored.length, 3)
      : null;
    return {
      n: played.length,
      t: v.length ? Math.round((ok / v.length) * 100) : null,
      br: brier,
    };
  };

  const byCode = new Map();
  for (const m of matchList) {
    if (!byCode.has(m.cc)) byCode.set(m.cc, []);
    byCode.get(m.cc).push(m);
  }
  const CF = (Array.isArray(cfgRes?.configurations) ? cfgRes.configurations : [])
    .map((c) => {
      const own = byCode.get(txt(c.code)) || [];
      const s = statsFor(own);
      return {
        code: txt(c.code),
        n: num(c.n) ?? own.length,
        t: s.t ?? num(c.taux),
        br: s.br,
        roi: roiFrom(c.roi_indicatif, MIN_ROI_STAKED),
        roiLigue: c.roi_par_ligue || {},
        // Statistiques de CE marché dans CETTE configuration, pas les
        // métriques globales du marché.
        mk: MKA.map((m) => {
          const d = c.marches?.[m.key];
          if (!d || !(num(d.n) > 0)) return null;
          return {
            k: m.k,
            key: m.key,
            n: num(d.n) ?? 0,
            t: num(d.taux),
            br: num(d.brier),
            roi: roiFrom(d.roi_indicatif, MIN_ROI_STAKED),
            dl: goalMarketLabel(m.key, d.favorite),
          };
        }).filter(Boolean),
        joues: s.n,
      };
    })
    .filter((c) => c.code)
    .sort((a, b) => (b.t ?? -1) - (a.t ?? -1));

  const LG_ROWS = LG.map((l, i) => {
    const own = matchList.filter((m) => m.li === i);
    const s = statsFor(own);
    return {
      i,
      name: l[0],
      col: l[1],
      short: l[3],
      ...s,
      roi: roiFrom(perLeague[l[0]]?.roi_indicatif, MIN_ROI_STAKED),
      matchs: own,
    };
  });

  state.cache.lab = {
    CF,
    MKA,
    LG,
    MK,
    matches: matchList,
    lgRows: LG_ROWS,
    roiGlobal,
    avertissement: txt(perfRes?.avertissement),
    roiAvertissement: txt(perfRes?.roi_indicatif?.avertissement),
  };
  return state.cache.lab;
}
