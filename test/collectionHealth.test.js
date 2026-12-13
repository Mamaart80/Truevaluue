import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateCollectionHealth, OUTAGE_THRESHOLD_MS, revertUndeliveredAlert } from '../src/collectionHealth.js';

const T0 = Date.parse('2026-11-25T12:00:00Z');
const blockedStatus = { active: true, blocked: true, blockedUntil: '2026-11-25T12:30:00.000Z', lastStatus: 403 };
const upStatus = { active: true, blocked: false, blockedUntil: null, lastStatus: 200 };

test('blocage 403 : une alerte par épisode, puis rétablissement au premier succès', () => {
  const first = evaluateCollectionHealth({ status: blockedStatus, run: { attempted: true, success: false }, nowMs: T0, state: {} });
  assert.equal(first.alerts.length, 1);
  assert.equal(first.alerts[0].kind, 'blocked');
  assert.match(first.alerts[0].text, /blocage anti-abus/);

  const again = evaluateCollectionHealth({ status: blockedStatus, run: { attempted: true, success: false }, nowMs: T0 + 600_000, state: first.state });
  assert.equal(again.alerts.length, 0, 'même épisode : pas de doublon');

  const recovered = evaluateCollectionHealth({ status: upStatus, run: { attempted: true, success: true }, nowMs: T0 + 1800_000, state: again.state });
  assert.deepEqual(recovered.alerts.map((a) => a.kind), ['recovered']);
  assert.equal(recovered.state.blockedAlerted, false);
  assert.equal(recovered.state.failingSince, null);
});

test('panne durable : alerte seulement après le seuil, une fois, puis rétablissement', () => {
  const fail = (state, nowMs) => evaluateCollectionHealth({ status: upStatus, run: { attempted: true, success: false }, nowMs, state });
  const s1 = fail({}, T0);
  assert.equal(s1.alerts.length, 0);
  const s2 = fail(s1.state, T0 + OUTAGE_THRESHOLD_MS - 1);
  assert.equal(s2.alerts.length, 0, 'pas encore 2 h : silence');
  const s3 = fail(s2.state, T0 + OUTAGE_THRESHOLD_MS);
  assert.deepEqual(s3.alerts.map((a) => a.kind), ['outage']);
  const s4 = fail(s3.state, T0 + OUTAGE_THRESHOLD_MS + 600_000);
  assert.equal(s4.alerts.length, 0, 'épisode déjà alerté : pas de doublon');
  const ok = evaluateCollectionHealth({ status: upStatus, run: { attempted: true, success: true }, nowMs: T0 + OUTAGE_THRESHOLD_MS + 900_000, state: s4.state });
  assert.deepEqual(ok.alerts.map((a) => a.kind), ['recovered']);
});

test('succès sans épisode alerté : aucune notification de rétablissement', () => {
  const fail = evaluateCollectionHealth({ status: upStatus, run: { attempted: true, success: false }, nowMs: T0, state: {} });
  const ok = evaluateCollectionHealth({ status: upStatus, run: { attempted: true, success: true }, nowMs: T0 + 60_000, state: fail.state });
  assert.equal(ok.alerts.length, 0);
  assert.equal(ok.state.failingSince, null);
  assert.ok(ok.state.lastSuccessAt);
});

test('désactivation configurée : une seule alerte tant qu’elle dure', () => {
  const off = { active: false, blocked: false, blockedUntil: null, lastStatus: null };
  const first = evaluateCollectionHealth({ status: off, run: { attempted: false, success: false }, nowMs: T0, state: {} });
  assert.deepEqual(first.alerts.map((a) => a.kind), ['disabled']);
  const again = evaluateCollectionHealth({ status: off, run: { attempted: false, success: false }, nowMs: T0 + 3600_000, state: first.state });
  assert.equal(again.alerts.length, 0);
});

test('passage sauté (déjà en cours) : ni échec ni succès comptabilisé', () => {
  const r = evaluateCollectionHealth({ status: upStatus, run: { attempted: false, success: false }, nowMs: T0, state: {} });
  assert.equal(r.alerts.length, 0);
  assert.equal(r.state.failingSince, undefined);
});

test('envoi échoué : revertUndeliveredAlert ré-arme l’alerte pour l’épisode', () => {
  const first = evaluateCollectionHealth({ status: blockedStatus, run: { attempted: true, success: false }, nowMs: T0, state: {} });
  assert.equal(first.alerts[0].kind, 'blocked');
  const reverted = revertUndeliveredAlert(first.state, 'blocked');
  assert.equal(reverted.blockedAlerted, false);
  const retry = evaluateCollectionHealth({ status: blockedStatus, run: { attempted: true, success: false }, nowMs: T0 + 60_000, state: reverted });
  assert.deepEqual(retry.alerts.map((a) => a.kind), ['blocked'], 'l’alerte repart au tick suivant');
  const delivered = evaluateCollectionHealth({ status: blockedStatus, run: { attempted: true, success: false }, nowMs: T0 + 120_000, state: retry.state });
  assert.equal(delivered.alerts.length, 0, 'une fois livrée, elle reste à une fois par épisode');
});
