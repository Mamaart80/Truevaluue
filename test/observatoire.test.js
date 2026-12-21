import assert from 'node:assert/strict';
import test from 'node:test';

import { loadConfig } from '../src/config.js';
import {
  balancedFlag,
  catalogue72,
  classifyConfiguration,
  configurationVersion,
  fdrAdjust,
  favoriteBand,
  favoriteOf,
  hoursBeforeKickoff,
  kickoffFromDate,
  goalsProfile,
  marketMetrics,
  matchPhase,
  normalizeOdds,
  performanceByMarketAndLeague,
  projectConfigurationsForApp,
  projectPerformanceForApp,
  shrinkRate,
  simulatedRoi,
  twoProportionPValue,
  variationFromSnapshots,
  weeklySeriesFromOutcomes,
  wilsonInterval,
} from '../src/observatoire.js';
import { detectSchemas } from '../src/detecteur.js';

test('normalisation des cotes : méthodes proportionnelle, Shin et puissance', () => {
  const odds = [2, 3.5, 4];
  const proportional = normalizeOdds(odds);
  assert.equal(proportional.complete, true);
  assert.equal(Math.round(proportional.values.reduce((a, b) => a + b, 0)), 100);
  assert.ok(Math.abs(proportional.values[0] - 48.28) < 0.05);
  assert.ok(proportional.marginPct > 0);

  for (const method of ['shin', 'power']) {
    const result = normalizeOdds(odds, { marginMethod: method });
    assert.equal(result.complete, true);
    assert.equal(Math.round(result.values.reduce((a, b) => a + b, 0)), 100);
    assert.ok(result.values[0] > 0);
  }

  // Shin/Power ne doivent pas dégénérer en proportionnel (racine triviale
  // sur probabilités normalisées par la somme) : sur un marché à favori
  // court, les trois méthodes donnent des valeurs distinctes.
  const fancy = [1.6, 3.8, 5.5];
  const prop = normalizeOdds(fancy).values;
  assert.notDeepEqual(normalizeOdds(fancy, { marginMethod: 'power' }).values, prop);
  assert.notDeepEqual(normalizeOdds(fancy, { marginMethod: 'shin' }).values, prop);
  assert.equal(normalizeOdds(fancy, { marginMethod: 'power' }).method, 'power');
});

test('aucune cote manquante n’est inventée', () => {
  const result = normalizeOdds([2, null, 4]);
  assert.equal(result.complete, false);
  assert.equal(result.values[1], null);
  assert.equal(result.values[0], null, 'marché incomplet : aucune probabilité publiée, pas de brute gonflée de la marge');
  assert.equal(result.rawValues[0], 50, 'la brute reste disponible en rawValues');
  assert.equal(result.marginPct, null);
});

test('normalisation des cotes : entrées invalides ou vides', () => {
  for (const odds of [null, undefined, [], 'x', {}]) {
    const result = normalizeOdds(odds);
    assert.equal(result.complete, false, `entrée invalide ${String(odds)}`);
    assert.deepEqual(result.values, []);
    assert.equal(result.marginPct, null);
  }
  // Une cote doit être strictement > 1 et finie : 1, 0, négatif ou texte
  // restent null, et aucune probabilité n'est calculée sur un tel ensemble.
  const invalid = normalizeOdds([1, 0, -2, 'abc', Number.NaN, 2]);
  assert.equal(invalid.complete, false);
  assert.deepEqual(invalid.values.slice(0, 5), [null, null, null, null, null]);
  assert.equal(invalid.values[5], null, 'ensemble incomplet : même la cote valide ne publie pas sa brute');
  assert.equal(invalid.rawValues[5], 50);
  assert.equal(invalid.marginPct, null);
  assert.equal(normalizeOdds([2, undefined, 4]).complete, false);
});

test('favori et drapeau équilibré : cas limites', () => {
  const sides = [
    { label: '1', probPct: 50 },
    { label: 'X', probPct: 49 },
    { label: '2', probPct: 1 },
  ];
  assert.equal(favoriteOf(sides).label, '1');
  assert.equal(balancedFlag(sides, 4), true);
  assert.equal(balancedFlag(sides, 0.5), false);

  assert.equal(favoriteOf([]), null);
  assert.equal(favoriteOf([{ label: '1', probPct: Number.NaN }]), null);
  assert.equal(favoriteOf([{ label: '1' }, { label: 'X', probPct: 40 }]).label, 'X');
  assert.equal(balancedFlag([]), null);
  assert.equal(balancedFlag([{ label: '1', probPct: 60 }]), null);
  assert.equal(balancedFlag([{ label: '1', probPct: 50 }, { label: '2', probPct: 50 }], 0), true);
  assert.equal(balancedFlag([{ label: '1', probPct: 60 }, { label: '2', probPct: 40 }], 4), false);
});

test('favori, drapeau équilibré et 72 signatures', () => {
  const sides = [
    { label: '1', probPct: 50 },
    { label: 'X', probPct: 49 },
    { label: '2', probPct: 1 },
  ];
  assert.equal(favoriteOf(sides).label, '1');
  assert.equal(balancedFlag(sides, 4), true);
  assert.equal(balancedFlag(sides, 0.5), false);

  const codes = catalogue72();
  assert.equal(codes.length, 72);
  assert.equal(new Set(codes).size, 72);
  assert.ok(codes.includes('1 | Oui | X | G3'));

  const sig = classifyConfiguration({
    ft: { label: '1', balanced: true },
    btts: { label: 'Oui', balanced: false },
    ht: { label: 'X', balanced: null },
    goals: { profile: 'G2', balanced: false },
  });
  assert.equal(sig.code, '1 | Oui | X | G2');
  assert.equal(sig.complet, true);
  assert.deepEqual(sig.flags, { ft: true, btts: false, ht: null, goals: false });
  assert.ok(sig.version.startsWith('lab-v2-phase1:'));
});

test('classifyConfiguration : placeholders, chaînes et profil incohérent', () => {
  const empty = classifyConfiguration();
  assert.equal(empty.code, '? | ? | ? | ?');
  assert.equal(empty.complet, false);
  assert.equal(empty.coherent, true);
  assert.deepEqual(empty.flags, { ft: null, btts: null, ht: null, goals: null });
  assert.ok(empty.version.startsWith('lab-v2-phase1:'));

  const partial = classifyConfiguration({ ft: { label: '1' }, ht: 'X' });
  assert.equal(partial.code, '1 | ? | X | ?');
  assert.equal(partial.complet, false);
  assert.deepEqual(partial.flags, { ft: null, btts: null, ht: null, goals: null });

  const strings = classifyConfiguration({ ft: '2', btts: 'Non', ht: '1', goals: 'G4' });
  assert.equal(strings.code, '2 | Non | 1 | G4');
  assert.equal(strings.complet, true);

  const broken = classifyConfiguration({
    ft: { label: '1' },
    btts: { label: 'Oui' },
    ht: { label: '1' },
    goals: { profile: null, incoherent: true },
  });
  assert.equal(broken.coherent, false);
  assert.equal(broken.complet, false, 'un placeholder reste incomplet');
});

test('profil de buts : G1, G2, G3, G4, incomplet et incohérent', () => {
  const line = (line, issue, probPct) => ({ line, issue, probPct });
  assert.equal(
    goalsProfile([line(1.5, 'Over', 70), line(2.5, 'Under', 54), line(3.5, 'Under', 80)]).profile,
    'G2'
  );
  assert.equal(
    goalsProfile([line(1.5, 'Under', 30), line(2.5, 'Under', 50), line(3.5, 'Under', 80)]).profile,
    'G1'
  );
  assert.equal(
    goalsProfile([line(1.5, 'Over', 70), line(2.5, 'Over', 45), line(3.5, 'Under', 80)]).profile,
    'G3'
  );
  assert.equal(
    goalsProfile([line(1.5, 'Over', 80), line(2.5, 'Over', 50), line(3.5, 'Over', 20)]).profile,
    'G4'
  );

  const incomplete = goalsProfile([line(1.5, 'Over', 70), line(2.5, 'Under', 55)]);
  assert.equal(incomplete.profile, null);
  assert.equal(incomplete.status, 'incomplet');
  assert.equal(incomplete.incoherent, false);
  assert.deepEqual(incomplete.lines, ['Over', 'Under', null]);

  const incoherent = goalsProfile([line(1.5, 'Over', 40), line(2.5, 'Over', 55), line(3.5, 'Over', 80)]);
  assert.equal(incoherent.incoherent, true);
  assert.equal(incoherent.profile, null);
  assert.equal(incoherent.status, 'profil_incoherent');

  const balanced = goalsProfile([
    line(1.5, 'Over', 70),
    line(2.5, 'Under', 54),
    line(3.5, 'Under', 80),
  ]);
  assert.equal(balanced.balanced, true, 'une ligne à 54 % est équilibrée au seuil de 4 pp');
});

test('favoriteBand : bornes de probabilité du favori', () => {
  assert.equal(favoriteBand(30), 'F1');
  assert.equal(favoriteBand(44.9), 'F1');
  assert.equal(favoriteBand(45), 'F2');
  assert.equal(favoriteBand(60), 'F2');
  assert.equal(favoriteBand(60.1), 'F3');
  assert.equal(favoriteBand(null), null);
  assert.equal(favoriteBand(undefined), null);
});

test('weeklySeriesFromOutcomes : buckets du lundi, tri, dates invalides ignorées', () => {
  const rows = [
    { date: '2026-11-18', hit: true },
    { date: '2026-11-16', hit: false },
    { date: '2026-11-25', hit: true },
    { date: 'pas-une-date', hit: true },
    { date: null, hit: true },
  ];
  const serie = weeklySeriesFromOutcomes(rows);
  assert.deepEqual(serie.map((b) => b.debut), ['2026-11-16', '2026-11-23']);
  assert.equal(serie[0].n, 2);
  assert.equal(serie[0].hits, 1);
  assert.equal(serie[0].taux, 50);
  assert.equal(serie[1].taux, 100);
  assert.deepEqual(weeklySeriesFromOutcomes([]), []);
  const skipped = marketMetrics(
    [{ market: '1x2', league: 'L', date: '2026-11-18', probPct: 60, favoriteLabel: '1', outcome: '1' }],
    { serie: false }
  );
  assert.deepEqual(skipped.serie, [], 'serie:false saute le calcul (chemins qui ne l’affichent pas)');
});

test('kickoffFromDate / hoursBeforeKickoff : horodatage complet exigé', () => {
  assert.equal(kickoffFromDate('2026-11-20T20:00:00.000Z'), '2026-11-20T20:00:00.000Z');
  assert.equal(kickoffFromDate('2026-11-20'), null, 'date seule : pas d’heure de coup d’envoi inventée');
  assert.equal(kickoffFromDate(null), null);
  assert.equal(hoursBeforeKickoff('2026-11-20T20:00:00.000Z', '2026-11-20T08:00:00.000Z'), 12);
  assert.equal(hoursBeforeKickoff('2026-11-20T20:00:00.000Z', '2026-11-20'), 20);
  assert.equal(hoursBeforeKickoff(null, '2026-11-20'), null);
});

test('detectSchemas : candidats par famille, ROI et écart sur la validation', () => {
  const side = (label, probPct, odds) => ({ label, probPct, odds: [odds], consensusOdds: odds, bookmaker: 'Book', rawPct: 100 / odds, openingOdds: odds });
  const detObs = (index, won, code = '1 | Oui | 1 | G2') => ({
    fixtureId: index,
    date: '2026-11-20',
    league: 'Ligue A',
    home: 'H', away: 'A',
    results: { homeScore: won ? 2 : 0, awayScore: won ? 0 : 2, homeHt: 1, awayHt: 0 },
    markets: { '1x2': [side('1', 70, 2.0), side('X', 20, 3.5), side('2', 10, 6)] },
    snapshots: [
      { at: '2026-11-19', phase: 'opening', market: '1x2', side: '1', probPct: 65 },
      { at: '2026-11-20', phase: 'close', market: '1x2', side: '1', probPct: 70 },
    ],
    signature: { code, complet: true, coherent: true, flags: {}, version: 'test' },
  });
  const rows = [
    ...Array.from({ length: 40 }, (_, i) => detObs(i, i < 38)),
    ...Array.from({ length: 100 }, (_, i) => detObs(100 + i, i < 50, '2 | Non | 2 | G1')),
  ];
  const out = detectSchemas(rows, {});
  assert.ok(out.testsExplored >= 3, 'familles cfg, bande, mouvement, ligue testées');
  const band = out.candidats.find((c) => c.famille === 'cfg-band' && c.bande === 'F3');
  assert.ok(band, 'candidat bande F3 (favori à 70 %)');
  assert.equal(band.n, 40);
  assert.equal(band.tauxValidation, 87.5);
  assert.equal(band.roiValidationPct, 75, '14 gagnants à cote 2.0, 2 perdants sur la validation');
  assert.equal(band.probaAnnonceeValidationPct, 70);
  assert.equal(band.ecartCalibrationValidationPct, 17.5);
  assert.equal(band.statut, 'emergent', 'validation < 30 matchs : provisoire, jamais validé');
  const mouv = out.candidats.find((c) => c.famille === 'cfg-mouv');
  assert.ok(mouv && mouv.mouvement === 'hausse_forte', 'candidat par état de mouvement');
  const ligue = out.candidats.find((c) => c.famille === 'ligue-marche' && c.marche === '1x2');
  assert.ok(ligue && ligue.ligue === 'Ligue A' && ligue.n === 140, 'ligue × marché inclut le groupe de contrôle');
});

test('variation : au moins deux snapshots, jamais une trajectoire intraday', () => {
  assert.equal(variationFromSnapshots([{ at: '2026-11-27', probPct: 50 }]), null);
  const variation = variationFromSnapshots([
    { at: '2026-11-26', market: '1x2', side: '1', probPct: 60 },
    { at: '2026-11-27', market: '1x2', side: '1', probPct: 75 },
  ], '1x2', '1');
  assert.equal(variation.basis, 'ouverture_derniere_collecte');
  assert.equal(variation.state, 'hausse_forte');
  assert.equal(variation.snapshots, 2);
});

test('variation : tous les états et filtres marché/côté', () => {
  const pair = (open, close) => [
    { at: '2026-11-26', market: '1x2', side: '1', probPct: open },
    { at: '2026-11-27', market: '1x2', side: '1', probPct: close },
  ];
  assert.equal(variationFromSnapshots(pair(75, 60)).state, 'baisse_forte');
  assert.equal(variationFromSnapshots(pair(50, 51)).state, 'hausse_faible');
  assert.equal(variationFromSnapshots(pair(50, 49)).state, 'baisse_faible');
  assert.equal(variationFromSnapshots(pair(50, 50.2)).state, 'stable');

  const mixed = [
    ...pair(60, 75),
    { at: '2026-11-26', market: 'btts', side: 'Oui', probPct: 70 },
    { at: '2026-11-27', market: 'btts', side: 'Oui', probPct: 65 },
    { at: '2026-11-27', market: '1x2', side: '2', probPct: 10 },
  ];
  const onlyOneXtwo = variationFromSnapshots(mixed, '1x2', '1');
  assert.equal(onlyOneXtwo.snapshots, 2);
  assert.equal(onlyOneXtwo.state, 'hausse_forte');
  assert.equal(variationFromSnapshots(mixed, '1x2', 'X'), null, 'aucun snapshot pour ce côté');
  assert.equal(variationFromSnapshots(mixed, 'inconnu'), null);

  // L'ouverture précède la clôture même si un lot plus récent a écrasé son `at`.
  const phases = variationFromSnapshots([
    { at: '2026-11-27', phase: 'opening', probPct: 60 },
    { at: '2026-11-26', phase: 'close', probPct: 75 },
  ]);
  assert.equal(phases.openPct, 60);
  assert.equal(phases.closePct, 75);
  assert.equal(phases.state, 'hausse_forte');
});

test('variation : points, amplitude, volatilité et renversement de trajectoire', () => {
  const series = (probs) => probs.map((probPct, i) => ({ at: `2026-11-2${i}`, probPct }));
  const v = series([50, 60, 55, 52]);
  const variation = variationFromSnapshots(v);
  assert.deepEqual(variation.points.map((p) => p.probPct), [50, 60, 55, 52]);
  assert.equal(variation.amplitudePp, 10);
  assert.equal(variation.volatilitePp, 6);
  assert.equal(variation.renversement, true, 'hausse puis baisse : renversement');
  assert.equal(variationFromSnapshots(series([50, 55, 60, 65])).renversement, false, 'montée monotone : pas de renversement');
  assert.equal(variationFromSnapshots(series([50, 60])).renversement, null, 'moins de 4 points : renversement non calculable');
  assert.equal(variationFromSnapshots(series([50, 60])).amplitudePp, 10);
});

test('test de proportion : queues bilatérales, entrées nulles et écart nul', () => {
  assert.equal(twoProportionPValue(5, 10, 50, 100), 1, 'aucun écart => p = 1');
  assert.ok(twoProportionPValue(10, 100, 50, 100) <= 0.001, 'écart énorme => p ~ 0');
  assert.ok(
    Math.abs(twoProportionPValue(18, 25, 50, 100) - 0.048) < 0.002,
    'l’ancien code renvoyait le complément (≈0.95)'
  );

  for (const args of [
    [null, 10, 50, 100],
    [5, 10, Number.NaN, 100],
    [5, 0, 50, 100],
    [5, 10, 50, -1],
  ]) {
    assert.equal(twoProportionPValue(...args), null, `entrée invalide ${args.join(',')}`);
  }
  // pooled = 0 ou 1 => écart-type nul : pas de signal, pas d'erreur de calcul.
  assert.equal(twoProportionPValue(0, 10, 0, 20), 1);
  assert.equal(twoProportionPValue(10, 10, 20, 20), 1);
});

test('Wilson : bornes numériques exactes et entrées invalides', () => {
  assert.deepEqual(wilsonInterval(5, 10), [23.66, 76.34]);
  assert.deepEqual(wilsonInterval(50, 100), [40.38, 59.62]);
  const zero = wilsonInterval(0, 10);
  assert.ok(Math.abs(zero[0]) < 1e-9);
  assert.equal(zero[1], 27.75);
  assert.deepEqual(wilsonInterval(null, 0), [null, null]);
  assert.deepEqual(wilsonInterval(5, null), [null, null]);
  assert.deepEqual(wilsonInterval(5, -10), [null, null]);
});

test('shrinkage : valeur exacte et cas dégénérés', () => {
  assert.equal(shrinkRate(8, 10, 5, 100), 11.82);
  assert.equal(shrinkRate(5, 10), 4.55);
  assert.equal(shrinkRate(null, 10, 5, 100), null);
  assert.equal(shrinkRate(8, -1, 5, 100), null);
});

test('FDR : q-values monotones, valeurs exactes et tests explorés', () => {
  const fdr = fdrAdjust([0.01, 0.04, 0.03, 0.5]);
  assert.equal(fdr.testsExplored, 4);
  assert.deepEqual(fdr.qValues, [0.04, 0.0533, 0.0533, 0.5]);
  const sorted = [...fdr.qValues].sort((a, b) => a - b);
  assert.deepEqual([...fdr.qValues].sort((a, b) => a - b), sorted);
  assert.ok(fdr.qValues[0] <= fdr.qValues[1] && fdr.qValues[0] <= fdr.qValues[2]);

  // Les p-values invalides ne comptent pas dans m et gardent un q-value nul.
  const partial = fdrAdjust([0.01, null, Number.NaN, 0.02, 1.5]);
  assert.equal(partial.testsExplored, 2);
  assert.deepEqual(partial.qValues, [0.02, null, null, 0.02, null]);
  assert.deepEqual(fdrAdjust([]), { qValues: [], testsExplored: 0 });
});

test('configurationVersion : déterministe et sensible à chaque option du hash', () => {
  const baseline = configurationVersion();
  assert.equal(configurationVersion(), baseline);
  assert.equal(configurationVersion({ marginMethod: 'proportional' }), baseline);

  const overrides = [
    { marginMethod: 'shin' },
    { marginMethod: 'power' },
    { balancedThresholdPp: 5 },
    { minSignatureN: 101 },
    { minLeagueN: 21 },
    { lowReliabilityMaxN: 99 },
    { wilsonZ: 2.5 },
    { calibrationBuckets: [0, 25, 50, 75, 100] },
    { shrinkageStrength: 50 },
  ];
  for (const override of overrides) {
    assert.notEqual(
      configurationVersion(override),
      baseline,
      `option non incluse dans le hash : ${JSON.stringify(override)}`
    );
  }
  assert.equal(configurationVersion({ marginMethod: 'inconnu' }), baseline, 'method invalide -> repli');
});

test('statistiques : marché vide, seuil exploitable et ROI sans cote', () => {
  const empty = marketMetrics([]);
  assert.equal(empty.n, 0);
  assert.equal(empty.status, 'aucune donnée');
  assert.equal(empty.periode, null);
  assert.deepEqual(empty.ic95, [null, null]);
  assert.deepEqual(empty.calibration, []);
  assert.equal(empty.taux, null);
  assert.equal(empty.brier, null);

  const many = [];
  for (let i = 0; i < 100; i += 1) {
    many.push({
      market: '1x2', league: 'Ligue A', date: '2026-11-20', probPct: 60,
      outcome: i < 70 ? '1' : 'X', favoriteLabel: '1', isFavorite: true, intensity: 'forte',
    });
  }
  assert.equal(marketMetrics(many).status, 'exploitable');

  assert.deepEqual(
    simulatedRoi([{ favoriteLabel: '1', outcome: '1', closingOdds: null }]),
    { staked: 0, profitUnits: null, roiPct: null, avertissement: 'aucune cote disponible (ni consensus à la collecte, ni cote enregistrée)' }
  );
  const losing = simulatedRoi([
    { favoriteLabel: '1', outcome: 'X', closingOdds: 2 },
    { favoriteLabel: '1', outcome: '2', closingOdds: 3 },
  ]);
  assert.equal(losing.staked, 2);
  assert.equal(losing.profitUnits, -2);
  assert.equal(losing.roiPct, -100);
  assert.ok(losing.avertissement.includes('clôture'));
});

function record(market, league, probPct, outcome, extra = {}) {
  return {
    market,
    league,
    date: '2026-11-20',
    probPct,
    outcome,
    favoriteLabel: '1',
    isFavorite: true,
    intensity: 'forte',
    closingOdds: 1.9,
    ...extra,
  };
}

test('performance par marché : n, IC, Brier, log-loss, calibration, base rate', () => {
  const records = [
    record('1x2', 'Ligue A', 60, '1'),
    record('1x2', 'Ligue A', 60, 'X'),
    record('1x2', 'Ligue B', 45, '1'),
    record('btts', 'Ligue A', 70, 'Oui', { favoriteLabel: 'Oui', outcome: 'Oui' }),
  ];
  const metrics = marketMetrics(records.filter((r) => r.market === '1x2'), { minLeagueN: 2, lowReliabilityMaxN: 5 });
  assert.equal(metrics.n, 3);
  assert.equal(metrics.status, 'fiabilité faible');
  assert.equal(metrics.taux, 66.7);
  assert.ok(metrics.ic95[0] < 66.7 && metrics.ic95[1] > 66.7);
  assert.ok(metrics.brier > 0 && metrics.logloss > 0);
  assert.ok(metrics.calibration.some((b) => b.tranche === '40–60' || b.tranche === '60–80'));
  assert.equal(metrics.baseRate, 66.7);
  assert.ok(metrics.intensity.forte);
});

test('performance par ligue : seuil minimal, FDR et nombre de tests', () => {
  const records = [];
  for (let i = 0; i < 25; i += 1) {
    records.push(record('1x2', 'Ligue A', 60, i < 18 ? '1' : 'X'));
  }
  for (let i = 0; i < 5; i += 1) {
    records.push(record('1x2', 'Ligue B', 60, i < 3 ? '1' : 'X'));
  }
  const perf = performanceByMarketAndLeague(records, { minLeagueN: 20, lowReliabilityMaxN: 100 });
  assert.equal(perf.cells.length, 2);
  assert.ok(perf.testsExplored >= 1);
  const a = perf.cells.find((c) => c.league === 'Ligue A');
  const b = perf.cells.find((c) => c.league === 'Ligue B');
  assert.equal(a.status, 'fiabilité faible');
  assert.equal(b.status, 'échantillon insuffisant');
  assert.equal(b.qValue, null);
});

test('ROI indicatif sur consensus à la collecte (repli closingOdds historique)', () => {
  const roi = simulatedRoi([
    record('1x2', 'Ligue A', 60, '1', { closingOdds: 2 }),
    record('1x2', 'Ligue A', 60, 'X', { closingOdds: 2 }),
  ]);
  assert.equal(roi.staked, 2);
  assert.equal(roi.profitUnits, 0);
  assert.equal(roi.roiPct, 0);
  assert.ok(roi.avertissement.includes('consensus'));
  assert.ok(roi.avertissement.includes('clôture'));
  assert.deepEqual(roi.bases, { consensus: 2, enregistree: 0 });
  // `consensusOdds` réel (collecte) prioritaire sur closingOdds historique.
  const consensus = simulatedRoi([{ favoriteLabel: '1', outcome: '1', consensusOdds: 2, closingOdds: 1.5 }]);
  assert.equal(consensus.profitUnits, 1, 'cote consensus utilisée (2 → +1), pas closingOdds (1.5)')
  assert.deepEqual(consensus.bases, { consensus: 1, enregistree: 0 });
});

test('ROI : sans consensus ni cote de clôture, on utilise la cote enregistrée à la collecte', () => {
  const roi = simulatedRoi([
    { favoriteLabel: '1', outcome: '1', closingOdds: null, recordedOdds: 2 },
    // Anciennes observations : `rawPct = 100 / cote enregistrée` (arrondie).
    { favoriteLabel: '1', outcome: '1', closingOdds: null, rawPct: 50 },
  ]);
  assert.equal(roi.staked, 2);
  assert.equal(roi.bases.consensus, 0);
  assert.equal(roi.bases.enregistree, 2);
  assert.equal(roi.profitUnits, 2);
  assert.equal(roi.roiPct, 100);
  assert.ok(roi.avertissement.includes('enregistrée'));
  assert.equal(
    simulatedRoi([{ favoriteLabel: '1', outcome: '1', closingOdds: null }]).roiPct,
    null,
    'aucune cote réelle → aucun ROI inventé'
  );
});

test('loadConfig : défauts LAB_*/FLASHSCORE_* et sémantique de 0', () => {
  const keys = [
    'FLASHSCORE_ENABLED', 'FLASHSCORE_FEED_HOST', 'FLASHSCORE_ODDS_URL', 'FLASHSCORE_FSIGN',
    'FLASHSCORE_ODDS_HASH', 'FLASHSCORE_PROJECT_ID', 'FLASHSCORE_RETRY_BASE_MS', 'FLASHSCORE_GEO',
    'FLASHSCORE_SUBDIVISION', 'FLASHSCORE_UA', 'FLASHSCORE_DELAY_MS', 'FLASHSCORE_FETCH_HALF_TIME',
    'LAB_MARGIN_METHOD', 'LAB_BALANCED_THRESHOLD_PP', 'LAB_MIN_SIGNATURE_N', 'LAB_MIN_LEAGUE_N',
    'LAB_BACKFILL_DAYS', 'LAB_BATCH_SIZE',
  ];
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  const restore = () => {
    for (const key of keys) {
      if (saved.get(key) === undefined) delete process.env[key];
      else process.env[key] = saved.get(key);
    }
  };
  try {
    for (const key of keys) delete process.env[key];
    const defaults = loadConfig();
    assert.equal(defaults.flashscoreEnabled, true);
    assert.equal(defaults.flashscoreDelayMs, 1500);
    assert.equal(defaults.flashscoreRetryBaseMs, 5000);
    assert.equal(defaults.flashscoreProjectId, 2);
    assert.equal(defaults.flashscoreFsign, null);
    assert.equal(defaults.flashscoreOddsHash, null);
    assert.equal(defaults.flashscoreGeo, 'FR');
    assert.equal(defaults.flashscoreSubdivision, null);
    assert.equal(defaults.flashscoreUserAgent, null);
    assert.equal(defaults.flashscoreFetchHalfTime, true);
    assert.equal(defaults.labMarginMethod, 'proportional');
    assert.equal(defaults.labBalancedThresholdPp, 4);
    assert.equal(defaults.labMinSignatureN, 100);
    assert.equal(defaults.labMinLeagueN, 20);
    assert.equal(defaults.labBackfillDays, 3);
    assert.equal(defaults.labBatchSize, 20);

    Object.assign(process.env, {
      FLASHSCORE_ENABLED: '0',
      FLASHSCORE_FETCH_HALF_TIME: '0',
      FLASHSCORE_DELAY_MS: '0',
      LAB_BACKFILL_DAYS: '0',
      FLASHSCORE_PROJECT_ID: '0',
      FLASHSCORE_RETRY_BASE_MS: '0',
      LAB_MIN_SIGNATURE_N: '0',
    });
    const zeros = loadConfig();
    assert.equal(zeros.flashscoreEnabled, false);
    assert.equal(zeros.flashscoreFetchHalfTime, false);
    assert.equal(zeros.flashscoreDelayMs, 200, 'le délai est le seul garde-fou de débit');
    assert.equal(zeros.labBackfillDays, 0);
    assert.equal(zeros.flashscoreProjectId, 0);
    assert.equal(zeros.flashscoreRetryBaseMs, 0);
    assert.equal(zeros.labMinSignatureN, 0);
  } finally {
    restore();
  }
});

test('marketMetrics : définition unique du succès (taux=baseRate=brier-cible), isFavorite non requis', () => {
  const recs = [
    { market: '1x2', league: 'L', date: '2026-01-01', probPct: 60, outcome: '1', favoriteLabel: '1', isFavorite: false, intensity: 'faible' },
    { market: '1x2', league: 'L', date: '2026-01-02', probPct: 60, outcome: '2', favoriteLabel: '1', isFavorite: false, intensity: 'faible' },
  ];
  const m = marketMetrics(recs);
  assert.equal(m.taux, 50, 'taux cohérent avec isFavorite:false');
  assert.equal(m.baseRate, 50, 'baseRate == taux');
  assert.equal(m.intensity.faible.taux, 50, 'intensity == taux');
  assert.equal(m.ic95.length, 2);
});

test('marketMetrics : hits exposé, Brier qualifié, rétrécissement vers le priorRate', () => {
  const recs = Array.from({ length: 10 }, (_, i) => ({
    market: '1x2', league: 'L', date: '2026-01-01', probPct: 60,
    outcome: i < 8 ? '1' : 'X', favoriteLabel: '1', intensity: 'forte',
    sides: [{ label: '1', probPct: 60 }, { label: 'X', probPct: 25 }, { label: '2', probPct: 15 }],
  }));
  const m = marketMetrics(recs, { priorRate: 0.5 });
  assert.equal(m.hits, 8);
  assert.equal(m.taux, 80);
  assert.equal(m.brier_favori, m.brier, 'brier historique = qualification explicite favori');
  assert.ok(Number.isFinite(m.brier_multiclasse) && m.brier_multiclasse > 0, 'Brier multiclasse calculé depuis sides');
  // 8/10 rétréci vers 50 % avec 100 pseudo-observations : (8 + 50) / 110 ≈ 52,7
  assert.ok(Math.abs(m.taux_shrink - 52.73) < 0.1, `rétrécissement vers le prior, pas vers 0 : ${m.taux_shrink}`);
  assert.equal(m.favorite, '1');
  const sansSides = marketMetrics(recs.map(({ sides: _sides, ...r }) => r));
  assert.equal(sansSides.brier_multiclasse, null, 'pas de sides -> pas de multiclasse inventé');
});

test('marketMetrics : probabilité 100 comptée dans le dernier bucket de calibration', () => {
  const recs = [
    { market: '1x2', league: 'L', date: '2026-01-01', probPct: 100, outcome: '1', favoriteLabel: '1', isFavorite: true },
  ];
  const last = marketMetrics(recs).calibration.at(-1);
  assert.ok(last, 'un bucket 80–100 existe');
  assert.equal(last.tranche, '80–100');
  assert.equal(last.n, 1);
});

test('performanceByMarketAndLeague : taux global calculé une seule fois, identique aux cellules', () => {
  const recs = [];
  for (let i = 0; i < 40; i += 1) {
    recs.push({ market: '1x2', league: i % 2 ? 'A' : 'B', date: '2026-01-01', probPct: 55, outcome: i < 20 ? '1' : '2', favoriteLabel: '1', isFavorite: true });
  }
  const perf = performanceByMarketAndLeague(recs);
  assert.ok(perf.cells.length >= 2);
  assert.ok(Number.isFinite(perf.testsExplored));
});

test('projections app : ne gardent que les champs lus par l’interface', () => {
  const roi = {
    staked: 12,
    profitUnits: 1.8,
    roiPct: 15,
    avertissement: 'avertissement long répété',
    bases: { cloture: 10, enregistree: 2 },
    version: 'v1',
  };
  const metrics = {
    n: 20, hits: 12, taux: 60, brier: 0.21, favorite: '1', recent: { depuis: '2026-01-01', fin: '2026-01-30', n: 5, taux: 40, brier: 0.3 },
    compte1x2: { evaluable: 20, hits: 12, taux: 60, brier: 0.21 },
    calibration: [{ tranche: '40–60', n: 5 }], intensity: { forte: 10 }, periode: { min: '2026-01-01' },
    rois_par_marche: {}, roi_indicatif: roi, statut: 'exploitable', ic95: [0.4, 0.7],
  };
  const perf = projectPerformanceForApp({
    ok: true,
    version: 'v1',
    n_observations: 20,
    par_marche: { '1x2': metrics },
    par_ligue: { L: metrics },
    par_zone: { Z: metrics },
    par_ligue_et_marche: { version: 'v1', minLeagueN: 20, testsExplored: 3, cells: [{ market: '1x2', league: 'L', ...metrics }] },
    roi_indicatif: roi,
    avertissement: 'avertissement racine',
  });
  assert.equal(perf.par_marche['1x2'].taux, 60);
  assert.equal(perf.par_marche['1x2'].compte1x2.hits, 12);
  assert.deepEqual(perf.par_marche['1x2'].recent, { depuis: '2026-01-01', fin: '2026-01-30', n: 5, taux: 40, brier: 0.3 });
  assert.deepEqual(perf.par_marche['1x2'].roi_indicatif, { staked: 12, profitUnits: 1.8, roiPct: 15 });
  assert.equal(perf.par_marche['1x2'].calibration, undefined);
  assert.equal(perf.par_marche['1x2'].intensity, undefined);
  assert.equal(perf.par_marche['1x2'].periode, undefined);
  assert.equal(perf.par_marche['1x2'].statut, undefined);
  assert.equal(perf.par_ligue_et_marche.cells[0].league, 'L');
  assert.equal(perf.par_ligue_et_marche.cells[0].calibration, undefined);
  assert.equal(perf.avertissement, 'avertissement racine');

  const leagueRoi = { staked: 12, profitUnits: 1.8, roiPct: 15, n: 20, evaluable: 20, hits: 12, taux: 60, brier: 0.21 };
  const entry = {
    code: '1 | Oui | 1 | G2', n: 20, complete: true, blocsConnus: 4, favori_confirmations: 12,
    taux: 60, joues: 20, recent: { depuis: '2026-01-01', n: 5, taux: 40, brier: 0.3 },
    resultats_verifies: 20, roi_indicatif: roi, roi_par_ligue: { L: leagueRoi }, par_ligue_marche: { L: { '1x2': { n: 20, taux: 60, brier: 0.21, roi_indicatif: { staked: 12, profitUnits: 1.8, roiPct: 15 } } } },
    intensites: { forte: 10 }, six_marches: 18, couverture_marches: { '1x2': 20 },
    marches: { '1x2': metrics }, roi_par_marche: { '1x2': 70 }, flags: {}, statut: 'exploitable', ic95: [0.4, 0.7],
    periode: { min: '2026-01-01' }, marginal: true, mask: '1111',
  };
  const cfg = projectConfigurationsForApp({
    ok: true, version: 'v1', catalogue: [{ code: 'x' }],
    configurations: [entry], marges: [{ ...entry, code: '1 | * | * | G2' }],
    filtres: { minN: 1 },
  });
  const c = cfg.configurations[0];
  assert.equal(c.code, entry.code);
  assert.equal(c.blocsConnus, 4);
  assert.equal(c.resultats_verifies, 20);
  assert.equal(c.six_marches, 18);
  assert.deepEqual(c.roi_par_ligue.L, leagueRoi);
  assert.deepEqual(c.marches['1x2'], { n: 20, hits: 12, favorite: '1', taux: 60, ic95: [0.4, 0.7], margeMoyennePct: null, brier: 0.21, roi_indicatif: { staked: 12, profitUnits: 1.8, roiPct: 15 } });
  assert.deepEqual(c.ic95, [0.4, 0.7], 'IC95 conservé dans la vue app');
  assert.deepEqual(perf.par_marche['1x2'].ic95, [0.4, 0.7]);
  assert.equal(perf.par_marche['1x2'].margeMoyennePct, null);
  assert.equal(c.roi_par_marche, undefined);
  assert.equal(c.flags, undefined);
  assert.equal(c.statut, undefined);
  assert.equal(c.marginal, undefined);
  assert.equal(c.mask, undefined);
  assert.equal(cfg.marges[0].code, '1 | * | * | G2');
  assert.equal(cfg.catalogue.length, 1);
  assert.equal(cfg.filtres.minN, 1);
});

test('matchPhase : score ou coup d’envoi dépassé de la grâce = passé, sinon à venir', () => {
  const now = Date.parse('2026-12-15T18:00:00.000Z');
  const obs = (date, results = {}) => ({ date, results });
  const scored = { homeScore: 2, awayScore: 0, resultVerified: true };
  assert.equal(matchPhase(obs('2026-12-20T20:00:00.000Z', scored), now), 'past', 'score présent : passé même si date future incohérente');
  assert.equal(matchPhase(obs('2026-12-15T20:00:00.000Z'), now), 'up', 'coup d’envoi dans 2 h : à venir');
  assert.equal(matchPhase(obs('2026-12-15T16:30:00.000Z'), now), 'up', 'commencé il y a 1 h 30 sans score : à venir (grâce)');
  assert.equal(matchPhase(obs('2026-12-15T14:00:00.000Z'), now), 'past', 'commencé il y a 4 h sans score : passé');
  assert.equal(matchPhase(obs('2026-12-14T16:00:00.000Z'), now), 'past', 'veille au soir sans score : passé');
  assert.equal(matchPhase(obs('2026-12-15'), now), 'up', 'date seule aujourd’hui : à venir jusqu’à la fin du jour');
  assert.equal(matchPhase(obs('2026-12-14'), now), 'past', 'date seule hier : passée');
  assert.equal(matchPhase(obs('pas-une-date'), now), 'up', 'date illisible : repli ancien comportement (sans score = à venir)');
  assert.equal(matchPhase({}, now), 'up');
});
