import test from 'node:test';
import assert from 'node:assert/strict';
import { outcomeOf } from '../site/modules/data.js';

test('outcomeOf : le score réel, jamais le favori', () => {
  assert.equal(outcomeOf('2-0'), '1');
  assert.equal(outcomeOf('0-2'), '2');
  assert.equal(outcomeOf('1-1'), 'N');
  assert.equal(outcomeOf('0–0'), 'N');
  assert.equal(outcomeOf(null), null);
  assert.equal(outcomeOf(''), null);
  assert.equal(outcomeOf('ab-1'), null);
});
