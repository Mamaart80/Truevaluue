import assert from 'node:assert/strict';
import test from 'node:test';

import { outcomeFor, summarizeOdds } from '../src/odds.js';

const side = (label, probPct, odds, extra = {}) => ({
  label, probPct, odds: [odds], consensusOdds: odds, bookmaker: 'Book', rawPct: 100 / odds, ...extra,
});

function obs(overrides = {}) {
  return {
    fixtureId: 'O1',
    date: '2026-11-20',
    league: 'Ligue A',
    results: { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0, resultVerified: true },
    markets: {
      '1x2': [side('1', 60, 1.7), side('X', 25, 4), side('2', 15, 6)],
    },
    snapshots: [
      { at: '2026-11-19', phase: 'opening', market: '1x2', side: '1', probPct: 55 },
      { at: '2026-11-20', phase: 'close', market: '1x2', side: '1', probPct: 60 },
    ],
    ...overrides,
  };
}

test('odds : ouverture, mouvement, marge et dispersion', () => {
  const withBooks = obs({
    markets: {
      '1x2': [
        side('1', 60, 1.7, { openingOdds: 1.8, oddsByBookmaker: { A: 1.6, B: 1.9 } }),
        side('X', 25, 4),
        side('2', 15, 6),
      ],
    },
  });
  const out = summarizeOdds([withBooks], { minLeagueN: 1 });
  const m = out.cotes.par_marche['1x2'];
  assert.equal(m.n, 1);
  assert.equal(m.n_ouverture, 1);
  assert.equal(m.ouverture_pct, 100);
  assert.equal(m.n_mouvement, 1);
  assert.equal(m.mouvement_abs_moyen_pp, 5);
  assert.equal(m.mouvement_moyen_pp, 5);
  assert.equal(m.hausse_pct, 100);
  assert.equal(m.baisse_pct, 0);
  assert.equal(m.marge_moyenne_pct, 0.49);
  assert.equal(m.bookmakers_moyens, 2);
  assert.equal(m.dispersion_moyenne_pp, 9.87);
  assert.equal(out.cotes.par_ligue[0].ligue, 'Ligue A');
});

test('odds : absence de donnée laisse null, jamais une valeur inventée', () => {
  const bare = obs({ snapshots: [], markets: { '1x2': [side('1', 60, 1.7), side('X', 25, 4), side('2', 15, 6)] } });
  const out = summarizeOdds([bare], { minLeagueN: 1 });
  const m = out.cotes.par_marche['1x2'];
  assert.equal(m.ouverture_pct, 0);
  assert.equal(m.mouvement_abs_moyen_pp, null);
  assert.equal(m.hausse_pct, null);
  assert.equal(m.bookmakers_moyens, null);
  assert.equal(m.dispersion_moyenne_pp, null);
});

test('odds : calibration par marché et écart moyen', () => {
  const out = summarizeOdds([obs()], { minLeagueN: 1 });
  const c = out.calibration.par_marche['1x2'];
  assert.equal(c.n, 1);
  assert.equal(c.hits, 1);
  assert.equal(c.taux, 100);
  assert.equal(c.brier, 0.16);
  // 60 % annoncé, 100 % observé : un seul match dans la tranche 60–80.
  assert.deepEqual(c.buckets.map((b) => b.tranche), ['60–80']);
  assert.equal(c.buckets[0].annoncePct, 60);
  assert.equal(c.buckets[0].observePct, 100);
  assert.equal(c.buckets[0].ecartPct, 40);
  assert.equal(c.ecart_moyen_pct, 40);
  assert.equal(out.calibration.par_ligue[0].ligue, 'Ligue A');
});

test('odds : mi-temps / fin, issue et calibration du 7e marché', () => {
  assert.equal(outcomeFor('half-full-time', { homeScore: 2, awayScore: 1, homeHt: 1, awayHt: 0 }), '1/1');
  assert.equal(outcomeFor('half-full-time', { homeScore: 2, awayScore: 1, homeHt: 1, awayHt: 1 }), 'X/1');
  assert.equal(outcomeFor('half-full-time', { homeScore: 0, awayScore: 1, homeHt: 0, awayHt: 1 }), '2/2');
  assert.equal(outcomeFor('half-full-time', { homeScore: 2, awayScore: 1, homeHt: null, awayHt: null }), null, 'mi-temps inconnue : pas de résultat inventé');
  const sides = ['1/1', '1/X', '1/2', 'X/1', 'X/X', 'X/2', '2/1', '2/X', '2/2']
    .map((label, i) => side(label, i === 0 ? 55 : 5.6, i === 0 ? 1.8 : 12));
  const out = summarizeOdds([obs({ markets: { 'half-full-time': sides } })], { minLeagueN: 1 });
  assert.equal(out.cotes.par_marche['half-full-time'].n, 1);
  assert.equal(out.calibration.par_marche['half-full-time'].hits, 1);
  assert.equal(out.calibration.par_marche['half-full-time'].taux, 100);
});

test('odds : score exact, issue et calibration du 8e marché', () => {
  assert.equal(outcomeFor('correct-score', { homeScore: 2, awayScore: 0 }), '2:0');
  assert.equal(outcomeFor('correct-score', { homeScore: 0, awayScore: 0 }), '0:0');
  assert.equal(outcomeFor('correct-score', { homeScore: 5, awayScore: 1 }), '5:1', 'hors grille 0:0–4:4 : le favori ne peut pas confirmer');
  assert.equal(outcomeFor('correct-score', { homeScore: null, awayScore: 1 }), null);
  const labels = Array.from({ length: 5 }, (_, h) => Array.from({ length: 5 }, (_, a) => `${h}:${a}`)).flat();
  const sides = labels.map((label) => side(label, label === '2:0' ? 55 : 1.9, label === '2:0' ? 1.8 : 20));
  const out = summarizeOdds([obs({ markets: { 'correct-score': sides } })], { minLeagueN: 1 });
  assert.equal(out.cotes.par_marche['correct-score'].n, 1);
  assert.equal(out.calibration.par_marche['correct-score'].hits, 1);
  assert.equal(out.calibration.par_marche['correct-score'].taux, 100);
});

test('odds : cotes et calibration par ligue × marché, par_ligue reste le 1X2', () => {
  const csSides = [side('2:0', 40, 2.5), side('1:0', 30, 3.4), side('0:0', 30, 3.4)];
  const mk = (fixtureId, market) => obs({
    fixtureId,
    league: 'Ligue A',
    snapshots: [],
    markets: market === 'correct-score'
      ? { 'correct-score': csSides }
      : { '1x2': [side('1', 60, 1.7), side('X', 25, 4), side('2', 15, 6)] },
  });
  const out = summarizeOdds([mk('A1', '1x2'), mk('A2', '1x2'), mk('B1', 'correct-score'), mk('B2', 'correct-score')], { minLeagueN: 2 });
  const csRow = out.cotes.par_ligue_marche.find((r) => r.ligue === 'Ligue A' && r.marche === 'correct-score');
  assert.ok(csRow, 'ligne ligue × score exact présente');
  assert.equal(csRow.n, 2);
  assert.equal(out.cotes.par_ligue.length, 1, 'par_ligue historique : ligues du 1X2 seul');
  assert.equal(out.cotes.par_ligue[0].ligue, 'Ligue A');
  const csCalib = out.calibration.par_ligue_marche.find((r) => r.ligue === 'Ligue A' && r.marche === 'correct-score');
  assert.ok(csCalib, 'calibration ligue × score exact présente');
  assert.equal(csCalib.n, 2);
  assert.equal(csCalib.taux, 100, 'favori 2:0 confirmé sur les deux matchs (2-0)');
});

test('odds : déduplication inter-jours (fixtureId|date), copie avec score prioritaire', () => {
  const duplicate = obs({ fixtureId: 'O1', results: { homeScore: null, awayScore: null, resultVerified: null } });
  const completed = obs({ fixtureId: 'O1' });
  const out = summarizeOdds([duplicate, completed], { minLeagueN: 1 });
  assert.equal(out.n_observations, 1);
  assert.equal(out.cotes.par_marche['1x2'].n, 1, 'pas de double comptage');
  assert.equal(out.calibration.par_marche['1x2'].n, 1);
});
