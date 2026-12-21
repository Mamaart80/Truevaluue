// Détecteur de schémas (v1) : candidats dérivés à la lecture des observations,
// scorés en valeur sur la fenêtre de validation temporelle uniquement.
// Familles : configuration, configuration × bande du favori Résultat,
// configuration × état de mouvement, ligue × marché. Aucune persistance :
// le calcul suit les données collectées (cache de version côté serveurs).

import {
  dedupeObservations,
  favoriteBand,
  favoriteOf,
  fdrAdjust,
  twoProportionPValue,
  variationFromSnapshots,
  weeklySeriesFromOutcomes,
} from './observatoire.js';
import { outcomeFor } from './odds.js';

const round = (v, d = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

function sideOdds(side) {
  if (!side) return null;
  if (Number.isFinite(side.consensusOdds) && side.consensusOdds > 1) return side.consensusOdds;
  const byBook = Object.values(side.oddsByBookmaker || {})
    .filter((v) => Number.isFinite(v) && v > 1)
    .sort((a, b) => a - b);
  if (byBook.length) {
    const mid = Math.floor(byBook.length / 2);
    return byBook.length % 2 ? byBook[mid] : (byBook[mid - 1] + byBook[mid]) / 2;
  }
  if (Number.isFinite(side.recordedOdds) && side.recordedOdds > 1) return side.recordedOdds;
  if (Number.isFinite(side.openingOdds) && side.openingOdds > 1) return side.openingOdds;
  if (Number.isFinite(side.rawPct) && side.rawPct > 0) return round(100 / side.rawPct, 4);
  if (Array.isArray(side.odds) && Number.isFinite(side.odds[0]) && side.odds[0] > 1) return side.odds[0];
  return null;
}

function prepare(obs) {
  if (!obs || obs?.results?.resultVerified === false) return null;
  const byMarket = {};
  for (const [market, sides] of Object.entries(obs.markets || {})) {
    const fav = favoriteOf(sides || []);
    if (!fav) continue;
    const outcome = outcomeFor(market, obs.results || {});
    if (outcome == null) continue;
    byMarket[market] = {
      label: fav.label,
      probPct: fav.probPct,
      odds: sideOdds(fav),
      hit: fav.label === outcome,
    };
  }
  if (!byMarket['1x2']) return null;
  const fav1 = favoriteOf(obs.markets?.['1x2'] || []);
  const variation = fav1 ? variationFromSnapshots(obs.snapshots || [], '1x2', fav1.label) : null;
  return {
    date: String(obs.date || ''),
    code: obs.signature?.code || null,
    league: obs.league || '?',
    bande: favoriteBand(fav1?.probPct),
    mouvement: variation?.state || null,
    byMarket,
  };
}

function sliceStats(rows, market) {
  const hits = rows.filter((e) => e.byMarket[market].hit).length;
  const priced = rows.map((e) => e.byMarket[market]).filter((f) => f.odds != null);
  const returns = priced.map((f) => (f.hit ? f.odds - 1 : -1));
  const nR = returns.length;
  const mean = nR ? returns.reduce((a, b) => a + b, 0) / nR : null;
  let borne = null;
  if (nR >= 2) {
    const sd = Math.sqrt(returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (nR - 1));
    borne = round((mean - 1.96 * (sd / Math.sqrt(nR))) * 100, 1);
  }
  return {
    n: rows.length,
    hits,
    taux: rows.length ? round((hits / rows.length) * 100, 1) : null,
    roiPct: mean == null ? null : round(mean * 100, 1),
    roiBorneBassePct: borne,
    coteMoyenne: priced.length ? round(priced.reduce((a, f) => a + f.odds, 0) / priced.length, 2) : null,
    probaMoyennePct: rows.length ? round(rows.reduce((a, e) => a + e.byMarket[market].probPct, 0) / rows.length, 1) : null,
  };
}

const STATUT_RANK = { valide: 0, validation: 1, emergent: 2, declin: 3 };

export function detectSchemas(observations = [], options = {}) {
  const minN = Math.max(1, Number(options.minN) || 30);
  const prepared = dedupeObservations(observations || []).map(prepare).filter(Boolean);

  const baseByMarket = {};
  for (const e of prepared) {
    for (const [market, f] of Object.entries(e.byMarket)) {
      const b = baseByMarket[market] || (baseByMarket[market] = { n: 0, hits: 0 });
      b.n += 1;
      if (f.hit) b.hits += 1;
    }
  }

  const families = new Map();
  const push = (key, entry) => {
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(entry);
  };
  for (const e of prepared) {
    if (e.code) {
      push(`cfg||${e.code}`, e);
      if (e.bande) push(`cfg-band||${e.code}||${e.bande}`, e);
      if (e.mouvement) push(`cfg-mouv||${e.code}||${e.mouvement}`, e);
    }
    for (const market of Object.keys(e.byMarket)) push(`ligue-marche||${e.league}||${market}`, e);
  }

  const candidats = [];
  for (const [key, entries] of families) {
    const [famille, ...rest] = key.split('||');
    const market = famille === 'ligue-marche' ? rest[1] : '1x2';
    const playedAll = entries.filter((e) => e.byMarket[market]);
    if (playedAll.length < minN) continue;
    const sorted = [...playedAll].sort((a, b) => a.date.localeCompare(b.date));
    const cut = Math.floor(sorted.length * 0.6);
    const dec = sliceStats(sorted.slice(0, cut), market);
    const val = sliceStats(sorted.slice(cut), market);
    const hits = playedAll.filter((e) => e.byMarket[market].hit).length;
    const base = baseByMarket[market] || { n: 0, hits: 0 };
    const p = twoProportionPValue(hits, playedAll.length, base.hits - hits, base.n - playedAll.length);
    const code = famille === 'ligue-marche' ? null : rest[0];
    candidats.push({
      id: key,
      famille,
      code,
      bande: famille === 'cfg-band' ? rest[1] : null,
      mouvement: famille === 'cfg-mouv' ? rest[1] : null,
      ligue: famille === 'ligue-marche' ? rest[0] : null,
      marche: market,
      label: famille === 'ligue-marche'
        ? `${rest[0]} · ${market}`
        : famille === 'cfg-band' ? `${code} · bande ${rest[1]}`
        : famille === 'cfg-mouv' ? `${code} · mouvement ${rest[1]}`
        : code,
      n: playedAll.length,
      hits,
      taux: round((hits / playedAll.length) * 100, 1),
      nDecouverte: dec.n,
      tauxDecouverte: dec.taux,
      roiDecouvertePct: dec.roiPct,
      nValidation: val.n,
      tauxValidation: val.taux,
      roiValidationPct: val.roiPct,
      roiValidationBorneBassePct: val.roiBorneBassePct,
      coteMoyenneValidation: val.coteMoyenne,
      probaAnnonceeValidationPct: val.probaMoyennePct,
      ecartCalibrationValidationPct: val.taux != null && val.probaMoyennePct != null ? round(val.taux - val.probaMoyennePct, 1) : null,
      p,
      serie: weeklySeriesFromOutcomes(playedAll.map((e) => ({ date: e.date, hit: e.byMarket[market].hit }))),
    });
  }

  const fdr = fdrAdjust(candidats.map((c) => c.p));
  candidats.forEach((c, i) => {
    c.qValue = fdr.qValues[i];
    c.significant = Number.isFinite(c.qValue) && c.qValue < 0.05;
    c.statut = c.nValidation >= 30 && c.tauxDecouverte != null && c.tauxValidation != null && c.tauxValidation < c.tauxDecouverte - 20
      ? 'declin'
      : c.significant && c.n >= 100 && c.roiValidationBorneBassePct != null && c.roiValidationBorneBassePct > 0
        ? 'valide'
        : c.nValidation >= 30 ? 'validation' : 'emergent';
  });
  candidats.sort((a, b) =>
    (STATUT_RANK[a.statut] - STATUT_RANK[b.statut])
    || ((b.roiValidationBorneBassePct ?? -Infinity) - (a.roiValidationBorneBassePct ?? -Infinity))
    || ((b.roiValidationPct ?? -Infinity) - (a.roiValidationPct ?? -Infinity))
    || (b.n - a.n));
  return { testsExplored: fdr.testsExplored, candidats: candidats.slice(0, 100) };
}
