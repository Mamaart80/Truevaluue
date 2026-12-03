import test from 'node:test';
import assert from 'node:assert/strict';
import { goalMarketLabel, goalsProfileLabel, matchHit, outcomeOf } from '../site/modules/data.js';
import { roiFrom } from '../site/modules/ui/metrics.js';

test('outcomeOf : le score réel, jamais le favori', () => {
  assert.equal(outcomeOf('2-0'), '1');
  assert.equal(outcomeOf('0-2'), '2');
  assert.equal(outcomeOf('1-1'), 'N');
  assert.equal(outcomeOf('0–0'), 'N');
  assert.equal(outcomeOf(null), null);
  assert.equal(outcomeOf(''), null);
  assert.equal(outcomeOf('ab-1'), null);
});

test('matchHit : un favori « nul » (X/N) est unifié, le succès 1/X/2 est reconnu', () => {
  // favori domicile / extérieur
  assert.equal(matchHit('1', '1-0'), true);
  assert.equal(matchHit('1', '0-1'), false);
  assert.equal(matchHit('2', '0-1'), true);
  // match nul : favori « X » (Lab) vs score « N », doit compter comme confirmé
  assert.equal(matchHit('X', '1-1'), true);
  assert.equal(matchHit('X', '2-0'), false);
  // score absent ou favori inconnu → null, jamais faux positif
  assert.equal(matchHit('X', null), null);
  assert.equal(matchHit('', '1-1'), null);
  assert.equal(matchHit('foo', '1-1'), null);
  assert.equal(matchHit('1', 'xx'), null);
});

test('roiFrom : masque un ROI sur moins de 10 signaux ou paris cotés', () => {
  assert.equal(roiFrom({ staked: 9, roiPct: 12.5 }), null);
  assert.equal(roiFrom({ staked: 10, roiPct: 12.5 }), 12.5);
  assert.equal(roiFrom({ staked: 12, roiPct: 12.5 }, 10, 2), null);
  assert.equal(roiFrom({ staked: 12, roiPct: 12.5 }, 10, 10), 12.5);
  assert.equal(roiFrom({ staked: 0, roiPct: null }), null);
  assert.equal(roiFrom(null), null);
  // `n` compte les matchs/observations : `staked` (paris cotés) doit primer.
  assert.equal(roiFrom({ n: 3, staked: 18, roiPct: 7 }), 7);
});

test('goalMarketLabel : la direction du favori est explicite, la clé reste stable', () => {
  assert.equal(goalMarketLabel('over-under-2-5', 'Over'), 'Plus de 2,5 buts');
  assert.equal(goalMarketLabel('over-under-2-5', 'Under'), 'Moins de 2,5 buts');
  assert.equal(goalMarketLabel('over-under-1-5', 'Over'), 'Plus de 1,5 buts');
  // Sans favori connu, on ne invente pas de direction.
  assert.equal(goalMarketLabel('over-under-2-5', null), 'Buts 2,5');
  assert.equal(goalMarketLabel('1x2', '1'), 'Résultat');
  assert.equal(goalsProfileLabel('G2'), 'Plus de 1,5 · Moins de 2,5 · Moins de 3,5 buts');
});
