import test from 'node:test';
import assert from 'node:assert/strict';
import { outcomeOf } from '../site/modules/data.js';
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

test('roiFrom : masque un ROI sur moins de 10 signaux ou paris cotés', () => {
  assert.equal(roiFrom({ staked: 9, roiPct: 12.5 }), null);
  assert.equal(roiFrom({ staked: 10, roiPct: 12.5 }), 12.5);
  assert.equal(roiFrom({ staked: 12, roiPct: 12.5 }, 10, 2), null);
  assert.equal(roiFrom({ staked: 12, roiPct: 12.5 }, 10, 10), 12.5);
  assert.equal(roiFrom({ staked: 0, roiPct: null }), null);
  assert.equal(roiFrom(null), null);
});
