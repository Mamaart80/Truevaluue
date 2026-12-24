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

test('odds : mouvement → résultat, variantes tous relevés et avant coup d’envoi', () => {
  const played = obs({
    fixtureId: 'M1',
    date: '2026-11-20T20:00:00.000Z',
    kickoffAt: '2026-11-20T20:00:00.000Z',
    home: 'Alpha', away: 'Beta',
    snapshots: [
      { at: '2026-11-20T10:00:00.000Z', phase: 'opening', market: '1x2', side: '1', probPct: 55 },
      { at: '2026-11-20T12:00:00.000Z', phase: 'mid', market: '1x2', side: '1', probPct: 57 },
      { at: '2026-11-20T21:00:00.000Z', phase: 'close', market: '1x2', side: '1', probPct: 60 },
    ],
  });
  const stableLost = obs({
    fixtureId: 'M2',
    date: '2026-11-20T20:00:00.000Z',
    kickoffAt: '2026-11-20T20:00:00.000Z',
    results: { homeScore: 0, awayScore: 2, homeHt: 0, awayHt: 1, resultVerified: true },
    snapshots: [
      { at: '2026-11-20T10:00:00.000Z', phase: 'opening', market: '1x2', side: '1', probPct: 60 },
      { at: '2026-11-20T12:00:00.000Z', phase: 'close', market: '1x2', side: '1', probPct: 59.5 },
    ],
  });
  const out = summarizeOdds([played, stableLost], { minLeagueN: 1 });
  const mr = out.mouvements_resultat.par_marche['1x2'];
  assert.ok(mr, 'agrégat mouvement → résultat présent');
  // Tous relevés : 55 → 60 (dernier point après le coup d'envoi inclus).
  assert.deepEqual(
    { n: mr.tous_releves.hausse_forte.n, hits: mr.tous_releves.hausse_forte.hits, taux: mr.tous_releves.hausse_forte.taux, annonce: mr.tous_releves.hausse_forte.proba_annoncee_moyenne_pct, ouverture: mr.tous_releves.hausse_forte.proba_ouverture_moyenne_pct },
    { n: 1, hits: 1, taux: 100, annonce: 60, ouverture: 55 },
  );
  // Avant coup d'envoi : 55 → 57 seulement (le point de 21:00 est exclu).
  assert.equal(mr.avant_coup_envoi.hausse_faible.n, 1);
  assert.equal(mr.avant_coup_envoi.hausse_faible.proba_annoncee_moyenne_pct, 57);
  assert.equal(mr.avant_coup_envoi.hausse_forte, undefined);
  // Stable perdant : compté des deux côtés, taux 0.
  assert.equal(mr.tous_releves.stable.n, 1);
  assert.equal(mr.tous_releves.stable.taux, 0);
  assert.equal(mr.avant_coup_envoi.stable.taux, 0);
  // Exemples : métadonnées du match et variation de la variante.
  const ex = mr.tous_releves.hausse_forte.exemples;
  assert.equal(ex.length, 1);
  assert.equal(ex[0].fixtureId, 'M1');
  assert.equal(ex[0].home, 'Alpha');
  assert.equal(ex[0].deltaPp, 5);
  assert.equal(mr.avant_coup_envoi.hausse_faible.exemples[0].closePct, 57);
});

test('odds : mouvement → résultat absent sans point avant coup d’envoi ni résultat vérifié', () => {
  const postOnly = obs({
    fixtureId: 'P1',
    date: '2026-11-20T20:00:00.000Z',
    kickoffAt: '2026-11-20T20:00:00.000Z',
    snapshots: [
      { at: '2026-11-20T10:00:00.000Z', phase: 'opening', market: '1x2', side: '1', probPct: 55 },
      { at: '2026-11-20T21:00:00.000Z', phase: 'close', market: '1x2', side: '1', probPct: 60 },
    ],
  });
  const unverified = obs({
    fixtureId: 'P2',
    results: { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0, resultVerified: false },
  });
  const bare = obs({ fixtureId: 'P3', snapshots: [] });
  const out = summarizeOdds([postOnly, unverified, bare], { minLeagueN: 1 });
  const mr = out.mouvements_resultat.par_marche['1x2'];
  assert.equal(mr.avant_coup_envoi.hausse_forte, undefined, 'aucun point avant coup d’envoi : variante prédictive absente');
  assert.equal(mr.tous_releves.hausse_forte.n, 1, 'seul le match vérifié avec snapshots est compté');
  assert.equal(out.mouvements_resultat.par_ligue_marche.length, 1, 'ligue × marché présent pour le seul fait compté');
});

test('odds : mouvement → résultat par ligue × marché (seuil) et exemples plafonnés triés', () => {
  const jours = ['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'];
  const mk = (i) => obs({
    fixtureId: `L${i}`,
    league: 'Ligue A',
    date: `${jours[i]}T20:00:00.000Z`,
    kickoffAt: `${jours[i]}T20:00:00.000Z`,
    snapshots: [
      { at: `${jours[i]}T10:00:00.000Z`, phase: 'opening', market: '1x2', side: '1', probPct: 55 },
      { at: `${jours[i]}T12:00:00.000Z`, phase: 'close', market: '1x2', side: '1', probPct: 60 },
    ],
  });
  const seuilOut = summarizeOdds([mk(0), mk(1)], { minLeagueN: 3 });
  assert.equal(seuilOut.mouvements_resultat.par_ligue_marche.length, 0, 'sous le seuil ligue : pas de ligne');
  const out = summarizeOdds([mk(0), mk(1), mk(2), mk(3)], { minLeagueN: 2 });
  const row = out.mouvements_resultat.par_ligue_marche.find((r) => r.ligue === 'Ligue A' && r.marche === '1x2');
  assert.ok(row, 'ligne ligue × marché au-dessus du seuil');
  assert.equal(row.n_tous, 4);
  assert.equal(row.n_avant, 4);
  assert.equal(row.tous_releves.hausse_forte.n, 4);
  const exemples = row.tous_releves.hausse_forte.exemples;
  assert.equal(exemples.length, 3, 'exemples plafonnés à 3');
  assert.equal(exemples[0].fixtureId, 'L3', 'exemples les plus récents d’abord');
});

test('odds : déduplication inter-jours (fixtureId|date), copie avec score prioritaire', () => {
  const duplicate = obs({ fixtureId: 'O1', results: { homeScore: null, awayScore: null, resultVerified: null } });
  const completed = obs({ fixtureId: 'O1' });
  const out = summarizeOdds([duplicate, completed], { minLeagueN: 1 });
  assert.equal(out.n_observations, 1);
  assert.equal(out.cotes.par_marche['1x2'].n, 1, 'pas de double comptage');
  assert.equal(out.calibration.par_marche['1x2'].n, 1);
});
