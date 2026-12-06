/**
 * Adaptateur BetExplorer -> schéma d'observation de l'Observatoire.
 * Le moteur pur `labV2.js` est vendored dans ce projet isolé : aucun fichier
 * de Truevaluue n'est importé ni modifié.
 */
import {
  normalizeOdds,
  favoriteOf,
  balancedFlag,
  goalsProfile,
  classifyConfiguration,
  rankSides,
  marketMetrics,
  optionsWith,
} from './labV2.js';

export const LAB_MARKETS = Object.freeze([
  '1x2',
  'btts',
  'half-time',
  'over-under-1-5',
  'over-under-2-5',
  'over-under-3-5',
]);
const THRESHOLDS = [4, 12, 24, 40];

export function labOutcomeFor(market, results = {}) {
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
  const line = { 'over-under-1-5': 1.5, 'over-under-2-5': 2.5, 'over-under-3-5': 3.5 }[market];
  if (line === undefined) return null;
  return hs + as > line ? 'Over' : 'Under';
}

const median = (values) => {
  const list = values.filter((v) => Number.isFinite(v) && v > 1).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
};

/** Labels des issues OddsPortal/BetExplorer, sans valeur inventée. */
export function labelForCell(market, cell, outcomeMap = new Map()) {
  if (market === '1x2' || market === 'half-time') {
    return outcomeMap.get(String(cell.outcomeId)) || null;
  }
  if (market === 'btts') {
    if (cell.position === 'y') return 'Oui';
    if (cell.position === 'n') return 'Non';
    return null;
  }
  const line = Number(cell.hcp?.match(/E-\d+-\d+-\d+-([\d.]+)-/)?.[1]);
  if (cell.position === '1' && Number.isFinite(line)) return 'Over';
  if (cell.position === '2' && Number.isFinite(line)) return 'Under';
  return null;
}

/** Construit les `sides` d'un marché à partir des cellules de cotes. */
export function buildSides(cells = [], { market, outcomeMap, options = {}, openings = new Map() } = {}) {
  const grouped = new Map();
  for (const cell of cells) {
    const label = labelForCell(market, cell, outcomeMap);
    if (!label || !Number.isFinite(cell.odds)) continue;
    const bucket = grouped.get(label) || { odds: [], oddsByBookmaker: {}, openingValues: [] };
    bucket.odds.push(cell.odds);
    if (cell.bookmakerId) bucket.oddsByBookmaker[`book-${cell.bookmakerId}`] = cell.odds;
    const opening = openings.get(`${cell.outcomeId}|${cell.bookmakerId}`);
    if (Number.isFinite(opening)) bucket.openingValues.push(opening);
    grouped.set(label, bucket);
  }
  const labels = [...grouped.keys()];
  const normalized = normalizeOdds(labels.map((label) => median(grouped.get(label).odds)), options);
  return labels.map((label, index) => {
    const bucket = grouped.get(label);
    const closing = median(bucket.odds);
    const opening = median(bucket.openingValues);
    return {
      label,
      odds: bucket.odds,
      consensusOdds: closing,
      openingOdds: opening,
      recordedOdds: closing,
      probPct: normalized.values[index] ?? null,
      rawPct: normalized.rawValues[index] ?? null,
      bookmaker: 'consensus',
      bookmakers: bucket.odds.length,
      oddsByBookmaker: bucket.oddsByBookmaker,
    };
  });
}

/** Concordance inter-bookmakers (identique à la définition de l'Observatoire). */
function concordanceOf(markets) {
  const out = { convergences: 0, neutrals: 0, contradictions: 0, unavailable: 0 };
  for (const sides of Object.values(markets)) {
    const byBook = new Map();
    for (const side of sides) {
      for (const [bookmaker] of Object.entries(side.oddsByBookmaker || {})) {
        if (!bookmaker || !Number.isFinite(side.probPct)) continue;
        const current = byBook.get(bookmaker) || { label: null, prob: -1 };
        if (side.probPct > current.prob) byBook.set(bookmaker, { label: side.label, prob: side.probPct });
      }
    }
    if (!byBook.size) {
      out.unavailable += 1;
      continue;
    }
    const labels = new Set([...byBook.values()].map((v) => v.label));
    if (labels.size === 1) out.convergences += 1;
    else if (labels.size === 2) out.neutrals += 1;
    else out.contradictions += 1;
  }
  return out;
}

/** Observation complète, au format attendu par le moteur de l'Observatoire. */
export function buildObservation({
  fixture,
  markets = {},
  options = {},
  capturedAt = null,
  source = 'betexplorer',
  sourceUrl = null,
} = {}) {
  const o = optionsWith(options);
  const blockFor = (key) => {
    const sides = markets[key] || [];
    const fav = favoriteOf(sides);
    return fav ? { ...fav, balanced: balancedFlag(sides, o.balancedThresholdPp) } : null;
  };
  const lines = [1.5, 2.5, 3.5].map((line) => {
    const sides = markets[`over-under-${String(line).replace('.', '-')}`] || [];
    const fav = favoriteOf(sides);
    return { line, issue: fav?.label ?? null, probPct: fav?.probPct ?? null };
  });
  const goals = goalsProfile(lines, o);
  const signature = classifyConfiguration(
    { ft: blockFor('1x2'), btts: blockFor('btts'), ht: blockFor('half-time'), goals },
    o
  );
  const ranked = rankSides(markets['1x2'] || []);
  const margin = ranked.length >= 2 ? Math.round((ranked[0].probPct - ranked[1].probPct) * 10) / 10 : null;
  let intensity = null;
  if (Number.isFinite(margin)) {
    intensity = margin < THRESHOLDS[0] ? 'equilibre' : margin < THRESHOLDS[1] ? 'faible' : margin < THRESHOLDS[2] ? 'moderee' : margin < THRESHOLDS[3] ? 'forte' : 'extreme';
  }
  const at = capturedAt || new Date().toISOString();
  const snapshots = [];
  for (const key of LAB_MARKETS) {
    for (const side of markets[key] || []) {
      if (!Number.isFinite(side.probPct)) continue;
      if (Number.isFinite(side.openingOdds)) {
        const open = normalizeOdds(
          (markets[key] || []).map((s) => s.openingOdds),
          o
        );
        const index = (markets[key] || []).indexOf(side);
        if (open.complete && Number.isFinite(open.values[index])) {
          snapshots.push({ at, phase: 'opening', market: key, side: side.label, probPct: open.values[index] });
        }
      }
      snapshots.push({ at, phase: 'close', market: key, side: side.label, probPct: side.probPct });
    }
  }
  return {
    fixtureId: fixture.fixtureId,
    date: fixture.date || null,
    league: fixture.league || fixture.country || '?',
    home: fixture.home || null,
    away: fixture.away || null,
    results: {
      homeScore: Number.isFinite(fixture.homeScore) ? fixture.homeScore : null,
      awayScore: Number.isFinite(fixture.awayScore) ? fixture.awayScore : null,
      homeHt: Number.isFinite(fixture.homeHt) ? fixture.homeHt : null,
      awayHt: Number.isFinite(fixture.awayHt) ? fixture.awayHt : null,
      // Aucun contrôle externe : BetExplorer sert de source unique, comme
      // Flashscore l'était dans l'Observatoire d'origine.
      resultVerified: null,
    },
    markets,
    signature,
    intensity,
    concordance: concordanceOf(markets),
    snapshots,
    source,
    capturedAt: at,
    // Provenance utile pour rejouer / comparer avec l'Observatoire existant.
    provenance: { source, url: sourceUrl || fixture.url || null },
  };
}

/** Métriques par marché, avec le même moteur pur que l'Observatoire. */
export function observationMetrics(observations = [], options = {}) {
  const records = [];
  for (const obs of observations) {
    for (const market of LAB_MARKETS) {
      const sides = obs?.markets?.[market] || [];
      const fav = favoriteOf(sides);
      const outcome = labOutcomeFor(market, obs?.results || {});
      if (!fav || outcome === null) continue;
      records.push({
        market,
        league: obs.league || '?',
        date: obs.date,
        probPct: fav.probPct,
        favoriteLabel: fav.label,
        outcome,
        isFavorite: true,
        intensity: obs.intensity || null,
        closingOdds: fav.consensusOdds ?? null,
        recordedOdds: fav.recordedOdds ?? null,
        rawPct: fav.rawPct ?? null,
      });
    }
  }
  const out = {};
  for (const market of LAB_MARKETS) {
    out[market] = marketMetrics(records.filter((r) => r.market === market), options);
  }
  return out;
}
