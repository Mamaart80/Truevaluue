import assert from 'node:assert/strict';
import test from 'node:test';

import {
  balancedFlag,
  catalogue72,
  classifyConfiguration,
  configurationVersion,
  fdrAdjust,
  favoriteOf,
  goalsProfile,
  marketMetrics,
  normalizeOdds,
  performanceByMarketAndLeague,
  shrinkRate,
  simulatedRoi,
  twoProportionPValue,
  variationFromSnapshots,
  wilsonInterval,
} from '../src/labV2.js';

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
});

test('aucune cote manquante n’est inventée', () => {
  const result = normalizeOdds([2, null, 4]);
  assert.equal(result.complete, false);
  assert.equal(result.values[1], null);
  assert.equal(result.marginPct, null);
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
  assert.equal(configurationVersion({ marginMethod: 'shin' }) !== configurationVersion({ marginMethod: 'power' }), true);
});

test('profil de buts : cohérent, incomplet, incohérent', () => {
  const line = (line, issue, probPct) => ({ line, issue, probPct });
  assert.equal(goalsProfile([line(1.5, 'Over', 70), line(2.5, 'Under', 55), line(3.5, 'Under', 80)]).profile, 'G2');
  assert.equal(goalsProfile([line(1.5, 'Over', 70), line(2.5, 'Under', 55)]).status, 'incomplet');
  const incoherent = goalsProfile([line(1.5, 'Over', 40), line(2.5, 'Over', 55), line(3.5, 'Over', 80)]);
  assert.equal(incoherent.incoherent, true);
  assert.equal(incoherent.profile, null);
});

test('variation : au moins deux snapshots, jamais une trajectoire intraday', () => {
  assert.equal(variationFromSnapshots([{ at: '2026-11-27', probPct: 50 }]), null);
  const variation = variationFromSnapshots([
    { at: '2026-11-26', market: '1x2', side: '1', probPct: 60 },
    { at: '2026-11-27', market: '1x2', side: '1', probPct: 75 },
  ], '1x2', '1');
  assert.equal(variation.basis, 'ouverture_cloture');
  assert.equal(variation.state, 'hausse_forte');
  assert.equal(variation.snapshots, 2);
});

test('statistiques : Wilson, shrinkage, FDR et test de proportion', () => {
  const interval = wilsonInterval(5, 10);
  assert.equal(interval.length, 2);
  assert.ok(interval[0] < 50 && interval[1] > 50);
  assert.ok(interval[0] >= 0 && interval[1] <= 100);
  assert.deepEqual(wilsonInterval(null, 0), [null, null]);
  assert.equal(shrinkRate(8, 10, 5, 100) < 80, true);
  const p = twoProportionPValue(5, 10, 50, 100);
  assert.ok(p >= 0 && p <= 1);
  const fdr = fdrAdjust([0.01, 0.04, 0.03, 0.5]);
  assert.equal(fdr.testsExplored, 4);
  assert.ok(fdr.qValues.every((q) => q === null || (q >= 0 && q <= 1)));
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

test('ROI indicatif avec cotes de clôture', () => {
  const roi = simulatedRoi([
    record('1x2', 'Ligue A', 60, '1', { closingOdds: 2 }),
    record('1x2', 'Ligue A', 60, 'X', { closingOdds: 2 }),
  ]);
  assert.equal(roi.staked, 2);
  assert.equal(roi.profitUnits, 0);
  assert.equal(roi.roiPct, 0);
  assert.ok(roi.avertissement.includes('clôture'));
});
