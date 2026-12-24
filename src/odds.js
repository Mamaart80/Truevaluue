// Synthèse des cotes (ouverture, mouvement, marge, dispersion) et calibration
// par marché et par ligue. Fonctions pures partagées Worker / serveur Express.
// Aucune valeur inventée : une donnée absente reste null.

import {
  favoriteOf,
  marketMetrics,
  observationKey,
  observationRank,
  optionsWith,
  variationFromSnapshots,
} from './observatoire.js';

export const ODDS_MARKETS = ['1x2', 'btts', 'half-time', 'over-under-1-5', 'over-under-2-5', 'over-under-3-5', 'half-full-time', 'correct-score'];

// États de mouvement du favori (mêmes seuils que variationFromSnapshots).
export const MOUVEMENT_ETATS = ['hausse_forte', 'hausse_faible', 'stable', 'baisse_faible', 'baisse_forte'];

const round = (v, d = 2) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const pct = (part, total) => (total > 0 ? round((part / total) * 100, 1) : null);

// Issue réelle d'un marché, même définition que worker/collect.js et server.js.
export function outcomeFor(market, results = {}) {
  const hs = results.homeScore;
  const as = results.awayScore;
  if (!Number.isFinite(hs) || !Number.isFinite(as)) return null;
  if (market === '1x2') return hs > as ? '1' : hs < as ? '2' : 'X';
  if (market === 'btts') return hs > 0 && as > 0 ? 'Oui' : 'Non';
  if (market === 'half-time') {
    const h = results.homeHt;
    const a = results.awayHt;
    if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
    return h > a ? '1' : h < a ? '2' : 'X';
  }
  if (market === 'half-full-time') {
    const h = results.homeHt;
    const a = results.awayHt;
    if (!Number.isFinite(h) || !Number.isFinite(a)) return null;
    const ht = h > a ? '1' : h < a ? '2' : 'X';
    const ft = hs > as ? '1' : hs < as ? '2' : 'X';
    return `${ht}/${ft}`;
  }
  if (market === 'correct-score') return `${hs}:${as}`;
  const line = { 'over-under-1-5': 1.5, 'over-under-2-5': 2.5, 'over-under-3-5': 3.5 }[market];
  if (line === undefined) return null;
  return hs + as > line ? 'Over' : 'Under';
}

// Marge du bookmaker : somme des probabilités implicites brutes moins 100.
// rawPct est la valeur enregistrée à la collecte ; à défaut, on la relit
// depuis la cote (100 / cote). Une issue sans cote rend la marge nulle.
function marketMarginPct(sides) {
  const usable = (sides || []).filter((s) => s && Number.isFinite(s.probPct));
  if (!usable.length) return null;
  let sum = 0;
  for (const s of usable) {
    let raw = Number.isFinite(s.rawPct) && s.rawPct > 0 ? s.rawPct : null;
    if (raw == null) {
      const odd = Array.isArray(s.odds) ? s.odds[0] : null;
      if (Number.isFinite(odd) && odd > 1) raw = 100 / odd;
    }
    if (raw == null) return null;
    sum += raw;
  }
  return sum - 100;
}

// Nombre de bookmakers et écart (points de %) entre leur probabilité la plus
// haute et la plus basse sur une issue.
function bookmakerSpread(side) {
  const map = side?.oddsByBookmaker;
  if (!map || typeof map !== 'object') return { count: 0, spread: null };
  const odds = Object.values(map).filter((v) => Number.isFinite(v) && v > 1);
  if (!odds.length) return { count: 0, spread: null };
  if (odds.length < 2) return { count: odds.length, spread: null };
  const probs = odds.map((o) => 100 / o);
  return { count: odds.length, spread: Math.max(...probs) - Math.min(...probs) };
}

const emptyStats = () => ({
  n: 0,
  ouvertureN: 0,
  mouvementN: 0,
  mouvementSum: 0,
  mouvementAbsSum: 0,
  hausseN: 0,
  baisseN: 0,
  margeN: 0,
  margeSum: 0,
  bookN: 0,
  bookSum: 0,
  dispersionN: 0,
  dispersionSum: 0,
});

function addCell(stats, cell) {
  stats.n += 1;
  if (cell.opening) stats.ouvertureN += 1;
  if (Number.isFinite(cell.deltaPp)) {
    stats.mouvementN += 1;
    stats.mouvementSum += cell.deltaPp;
    stats.mouvementAbsSum += Math.abs(cell.deltaPp);
    if (cell.deltaPp > 0) stats.hausseN += 1;
    else if (cell.deltaPp < 0) stats.baisseN += 1;
  }
  if (Number.isFinite(cell.marginPct)) {
    stats.margeN += 1;
    stats.margeSum += cell.marginPct;
  }
  if (cell.bookCount > 0) {
    stats.bookN += 1;
    stats.bookSum += cell.bookCount;
  }
  if (Number.isFinite(cell.spreadPp)) {
    stats.dispersionN += 1;
    stats.dispersionSum += cell.spreadPp;
  }
}

function finalizeStats(stats) {
  return {
    n: stats.n,
    n_ouverture: stats.ouvertureN,
    ouverture_pct: pct(stats.ouvertureN, stats.n),
    n_mouvement: stats.mouvementN,
    mouvement_moyen_pp: stats.mouvementN ? round(stats.mouvementSum / stats.mouvementN, 2) : null,
    mouvement_abs_moyen_pp: stats.mouvementN ? round(stats.mouvementAbsSum / stats.mouvementN, 2) : null,
    hausse_pct: stats.mouvementN ? pct(stats.hausseN, stats.mouvementN) : null,
    baisse_pct: stats.mouvementN ? pct(stats.baisseN, stats.mouvementN) : null,
    n_marge: stats.margeN,
    marge_moyenne_pct: stats.margeN ? round(stats.margeSum / stats.margeN, 2) : null,
    n_bookmakers: stats.bookN,
    bookmakers_moyens: stats.bookN ? round(stats.bookSum / stats.bookN, 1) : null,
    n_dispersion: stats.dispersionN,
    dispersion_moyenne_pp: stats.dispersionN ? round(stats.dispersionSum / stats.dispersionN, 2) : null,
  };
}

// Ce que retient une observation pour la vue Cotes (compact, sans snapshots
// ni détail bookmaker conservés en mémoire).
function extractOddsFacts(obs) {
  const snapshots = Array.isArray(obs?.snapshots) ? obs.snapshots : [];
  const cells = {};
  for (const market of ODDS_MARKETS) {
    const sides = (obs?.markets?.[market] || []).filter((s) => s && Number.isFinite(s.probPct));
    if (!sides.length) continue;
    const fav = favoriteOf(sides);
    const opening = sides.some((s) => Number.isFinite(s.openingOdds))
      || snapshots.some((sn) => sn && sn.phase === 'opening' && sn.market === market);
    let deltaPp = null;
    if (fav) {
      const variation = variationFromSnapshots(snapshots, market, fav.label);
      if (variation && Number.isFinite(variation.deltaPp)) deltaPp = variation.deltaPp;
    }
    const bk = fav ? bookmakerSpread(fav) : { count: 0, spread: null };
    cells[market] = {
      opening,
      deltaPp,
      marginPct: marketMarginPct(sides),
      bookCount: bk.count,
      spreadPp: bk.spread,
    };
  }
  return { league: obs?.league || '?', cells };
}

// Points d'un marché/issue, même tri que variationFromSnapshots
// (ouverture d'abord, puis horodatage).
function sortedMarketPoints(snapshots, market, side) {
  return (snapshots || [])
    .filter((s) => s && s.market === market && s.side === side && Number.isFinite(s.probPct))
    .sort(
      (a, b) =>
        (a.phase === 'opening' ? 0 : 1) - (b.phase === 'opening' ? 0 : 1) ||
        String(a.at).localeCompare(String(b.at)),
    );
}

// État de mouvement entre ouverture et relevé retenu : mêmes seuils que
// variationFromSnapshots (amplitude relative et écart en points).
function mouvementState(openPct, closePct) {
  const deltaPp = round(closePct - openPct);
  const amplitudePct = openPct > 0 ? round((deltaPp / openPct) * 100) : 0;
  let state = 'stable';
  if (Math.abs(amplitudePct) >= 5 && Math.abs(deltaPp) >= 2) {
    state = deltaPp > 0 ? 'hausse_forte' : 'baisse_forte';
  } else if (Math.abs(amplitudePct) >= 1.5) {
    state = deltaPp > 0 ? 'hausse_faible' : 'baisse_faible';
  }
  return { state, deltaPp };
}

// Horodatage du coup d'envoi en ms, ou null si l'observation n'en porte pas
// de complet (kickoffAt explicite, sinon date horodatée).
function kickoffMs(obs) {
  const raw = obs?.kickoffAt || (typeof obs?.date === 'string' && obs.date.includes('T') ? obs.date : null);
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

// Variante prédictive : ouverture (toujours incluse, même relevée après
// coup d'envoi sur un backfill) puis dernier point situé au plus tard au
// coup d'envoi. Null sans point pré-coup d'envoi postérieur à l'ouverture.
function preKickoffMouvement(points, koMs) {
  if (koMs == null || points.length < 2) return null;
  const open = points[0];
  const pre = points.slice(1).filter((p) => {
    const ms = Date.parse(p.at || '');
    return Number.isFinite(ms) && ms <= koMs;
  });
  if (!pre.length) return null;
  const close = pre.at(-1);
  const { state, deltaPp } = mouvementState(open.probPct, close.probPct);
  return { state, deltaPp, openPct: open.probPct, closePct: close.probPct };
}

// Faits « mouvement → résultat » par marché : favori final, confirmation
// réelle, et variation en deux variantes (tous relevés / avant coup d'envoi).
// Matchs non vérifiés ou sans issue réelle : aucun fait.
function extractMovementFacts(obs) {
  const out = {};
  if (obs?.results?.resultVerified === false) return out;
  const snapshots = Array.isArray(obs?.snapshots) ? obs.snapshots : [];
  const koMs = kickoffMs(obs);
  for (const market of ODDS_MARKETS) {
    const sides = (obs?.markets?.[market] || []).filter((s) => s && Number.isFinite(s.probPct));
    if (!sides.length) continue;
    const fav = favoriteOf(sides);
    if (!fav) continue;
    const outcome = outcomeFor(market, obs.results || {});
    if (outcome === null) continue;
    const points = sortedMarketPoints(snapshots, market, fav.label);
    if (points.length < 2) continue;
    const open = points[0];
    const last = points.at(-1);
    const tousState = mouvementState(open.probPct, last.probPct);
    const tous = { state: tousState.state, deltaPp: tousState.deltaPp, openPct: open.probPct, closePct: last.probPct };
    out[market] = {
      hit: outcome === fav.label ? 1 : 0,
      avant: preKickoffMouvement(points, koMs),
      tous,
    };
  }
  return out;
}

const emptyMouvStats = () => ({ n: 0, hits: 0, annonceSum: 0, ouvertureSum: 0, exemples: [] });

function addMouvementExample(exemples, ex) {
  if (exemples.length < 3) {
    exemples.push(ex);
    return;
  }
  let minIdx = 0;
  for (let i = 1; i < exemples.length; i += 1) {
    if (String(exemples[i].date || '') < String(exemples[minIdx].date || '')) minIdx = i;
  }
  if (String(ex.date || '') > String(exemples[minIdx].date || '')) exemples[minIdx] = ex;
}

function finalizeMouvementVariant(statsByState) {
  const out = {};
  for (const state of MOUVEMENT_ETATS) {
    const s = statsByState?.[state];
    if (!s || !s.n) continue;
    out[state] = {
      n: s.n,
      hits: s.hits,
      taux: pct(s.hits, s.n),
      proba_annoncee_moyenne_pct: round(s.annonceSum / s.n, 1),
      proba_ouverture_moyenne_pct: round(s.ouvertureSum / s.n, 1),
      exemples: [...s.exemples].sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))),
    };
  }
  return out;
}

// Enregistrements prêts pour marketMetrics (calibration, Brier, taux).
function extractCalibrationRecords(obs) {
  if (obs?.results?.resultVerified === false) return [];
  const out = [];
  for (const market of ODDS_MARKETS) {
    const sides = obs?.markets?.[market] || [];
    const fav = favoriteOf(sides);
    if (!fav) continue;
    const outcome = outcomeFor(market, obs?.results || {});
    if (outcome === null) continue;
    out.push({
      market,
      league: obs?.league || '?',
      date: obs?.date,
      probPct: fav.probPct,
      favoriteLabel: fav.label,
      outcome,
      sides: sides.filter((s) => s && Number.isFinite(s.probPct)).map((s) => ({ label: s.label, probPct: s.probPct })),
    });
  }
  return out;
}

function calibrationEntry(rows, options) {
  const metrics = marketMetrics(rows, { ...options, serie: false });
  const buckets = (metrics.calibration || []).map((b) => ({
    tranche: b.tranche,
    n: b.n,
    annoncePct: b.annoncePct,
    observePct: b.observePct,
    ecartPct: round(b.observePct - b.annoncePct, 1),
  }));
  const total = buckets.reduce((sum, b) => sum + b.n, 0);
  const ecartMoyenPct = total
    ? round(buckets.reduce((sum, b) => sum + b.n * Math.abs(b.observePct - b.annoncePct), 0) / total, 1)
    : null;
  return {
    n: metrics.n,
    hits: metrics.hits,
    taux: metrics.taux,
    brier: metrics.brier,
    ecart_moyen_pct: ecartMoyenPct,
    buckets,
  };
}

const rankAtLeast = (a, b) => {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
};

// Agrégateur incrémental : le Worker consomme les observations jour par jour
// sans toutes les garder en mémoire. La déduplication inter-jours garde la
// même règle que dedupeObservations (score, capture, nombre de relevés).
export function createOddsAggregator(options = {}) {
  const opts = optionsWith(options);
  const minLeagueN = Math.max(1, Number(options.minLeagueN) || opts.minLeagueN || 20);
  const byKey = new Map();
  const anonymous = [];

  function add(obs) {
    if (!obs || typeof obs !== 'object') return;
    const entry = {
      rank: observationRank(obs),
      odds: extractOddsFacts(obs),
      records: extractCalibrationRecords(obs),
      mouvements: extractMovementFacts(obs),
      meta: { fixtureId: obs.fixtureId || null, date: obs.date || null, home: obs.home || null, away: obs.away || null },
    };
    const key = observationKey(obs);
    if (!key) {
      anonymous.push(entry);
      return;
    }
    const prev = byKey.get(key);
    if (!prev || rankAtLeast(entry.rank, prev.rank)) byKey.set(key, entry);
  }

  function result() {
    const entries = [...byKey.values(), ...anonymous];
    const marketStats = new Map(ODDS_MARKETS.map((m) => [m, emptyStats()]));
    const leagueMarketStats = new Map();
    const records = [];
    // Mouvement → résultat : buckets par marché et ligue×marché, par
    // variante (avant coup d'envoi / tous relevés) puis par état.
    const mouvMarket = new Map();
    const mouvLeagueMarket = new Map();
    const mouvBucket = (map, key) => {
      if (!map.has(key)) map.set(key, { avant: {}, tous: {} });
      return map.get(key);
    };
    const addMouvementFact = (buckets, market, entry, fact) => {
      for (const [variantKey, variantName] of [['avant', 'avant'], ['tous', 'tous']]) {
        const v = fact[variantKey];
        if (!v || !MOUVEMENT_ETATS.includes(v.state)) continue;
        const byState = buckets[variantName];
        if (!byState[v.state]) byState[v.state] = emptyMouvStats();
        const s = byState[v.state];
        s.n += 1;
        s.hits += fact.hit;
        s.annonceSum += v.closePct;
        s.ouvertureSum += v.openPct;
        addMouvementExample(s.exemples, { ...entry.meta, deltaPp: round(v.deltaPp, 1), openPct: round(v.openPct, 1), closePct: round(v.closePct, 1) });
      }
    };
    for (const entry of entries) {
      records.push(...entry.records);
      for (const [market, cell] of Object.entries(entry.odds.cells)) {
        addCell(marketStats.get(market), cell);
        const key = `${entry.odds.league}||${market}`;
        if (!leagueMarketStats.has(key)) leagueMarketStats.set(key, emptyStats());
        addCell(leagueMarketStats.get(key), cell);
      }
      for (const [market, fact] of Object.entries(entry.mouvements || {})) {
        addMouvementFact(mouvBucket(mouvMarket, market), market, entry, fact);
        addMouvementFact(mouvBucket(mouvLeagueMarket, `${entry.odds.league}||${market}`), market, entry, fact);
      }
    }
    const parMarche = {};
    for (const market of ODDS_MARKETS) {
      const stats = marketStats.get(market);
      if (!stats.n) continue;
      parMarche[market] = finalizeStats(stats);
    }
    const marketOrder = (m) => ODDS_MARKETS.indexOf(m);
    const parLigueMarche = [...leagueMarketStats.entries()]
      .map(([key, stats]) => {
        const cut = key.lastIndexOf('||');
        return { ligue: key.slice(0, cut), marche: key.slice(cut + 2), ...finalizeStats(stats) };
      })
      .filter((row) => row.n >= minLeagueN)
      .sort((a, b) => (marketOrder(a.marche) - marketOrder(b.marche)) || (b.n - a.n) || a.ligue.localeCompare(b.ligue, 'fr'));
    // par_ligue historique : ligues du seul marché Résultat (1X2), inchangé.
    const parLigue = parLigueMarche
      .filter((row) => row.marche === '1x2')
      .map(({ marche: _marche, ...row }) => row)
      .sort((a, b) => b.n - a.n || a.ligue.localeCompare(b.ligue, 'fr'));

    const calibMarche = {};
    for (const market of ODDS_MARKETS) {
      const rows = records.filter((r) => r.market === market);
      if (!rows.length) continue;
      calibMarche[market] = calibrationEntry(rows, opts);
    }
    const calibLigue = [];
    for (const ligue of new Set(records.filter((r) => r.market === '1x2').map((r) => r.league))) {
      const rows = records.filter((r) => r.market === '1x2' && r.league === ligue);
      if (rows.length < minLeagueN) continue;
      calibLigue.push({ ligue, ...calibrationEntry(rows, opts) });
    }
    calibLigue.sort((a, b) => b.n - a.n || a.ligue.localeCompare(b.ligue, 'fr'));
    const calibByLeagueMarket = new Map();
    for (const r of records) {
      const key = `${r.league || '?'}||${r.market}`;
      if (!calibByLeagueMarket.has(key)) calibByLeagueMarket.set(key, []);
      calibByLeagueMarket.get(key).push(r);
    }
    const calibLigueMarche = [...calibByLeagueMarket.entries()]
      .map(([key, rows]) => {
        const cut = key.lastIndexOf('||');
        return { ligue: key.slice(0, cut), marche: key.slice(cut + 2), rows };
      })
      .filter((x) => x.rows.length >= minLeagueN)
      .map((x) => ({ ligue: x.ligue, marche: x.marche, ...calibrationEntry(x.rows, opts) }))
      .sort((a, b) => (marketOrder(a.marche) - marketOrder(b.marche)) || (b.n - a.n) || a.ligue.localeCompare(b.ligue, 'fr'));

    const mouvTotal = (buckets) => Object.values(buckets || {}).reduce((sum, s) => sum + (s?.n || 0), 0);
    const mouvementsParMarche = {};
    for (const market of ODDS_MARKETS) {
      const buckets = mouvMarket.get(market);
      if (!buckets) continue;
      const avant = finalizeMouvementVariant(buckets.avant);
      const tous = finalizeMouvementVariant(buckets.tous);
      if (!Object.keys(avant).length && !Object.keys(tous).length) continue;
      mouvementsParMarche[market] = { avant_coup_envoi: avant, tous_releves: tous };
    }
    const mouvementsParLigueMarche = [...mouvLeagueMarket.entries()]
      .map(([key, buckets]) => {
        const cut = key.lastIndexOf('||');
        const avant = finalizeMouvementVariant(buckets.avant);
        const tous = finalizeMouvementVariant(buckets.tous);
        return {
          ligue: key.slice(0, cut),
          marche: key.slice(cut + 2),
          avant_coup_envoi: avant,
          tous_releves: tous,
          n_tous: mouvTotal(tous),
          n_avant: mouvTotal(avant),
        };
      })
      .filter((row) => Math.max(row.n_tous, row.n_avant) >= minLeagueN)
      .sort((a, b) => (marketOrder(a.marche) - marketOrder(b.marche)) || (b.n_tous - a.n_tous) || a.ligue.localeCompare(b.ligue, 'fr'));

    return {
      n_observations: entries.length,
      cotes: { par_marche: parMarche, par_ligue: parLigue, par_ligue_marche: parLigueMarche },
      calibration: { par_marche: calibMarche, par_ligue: calibLigue, par_ligue_marche: calibLigueMarche },
      mouvements_resultat: { par_marche: mouvementsParMarche, par_ligue_marche: mouvementsParLigueMarche },
    };
  }

  return { add, result };
}

export function summarizeOdds(observations = [], options = {}) {
  const aggregator = createOddsAggregator(options);
  for (const obs of observations || []) aggregator.add(obs);
  return aggregator.result();
}
