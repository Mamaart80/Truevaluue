import assert from 'node:assert/strict';
import test from 'node:test';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CalibrationStore } from '../src/calibration.js';

test('réglages et abonnements survivent à une réouverture du stockage SQLite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-store-'));
  const file = path.join(dir, 'observations.json');
  try {
    const first = new CalibrationStore(file);
    assert.equal(first.setSetting('cle_test', 'valeur'), true);
    assert.ok(first.upsertSubscription({ telegramUserId: '42' }));
    first.close();

    const second = new CalibrationStore(file);
    assert.equal(second.getSetting('cle_test'), 'valeur');
    assert.equal(second.getSubscription('42')?.status, 'active');
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('réglages et abonnements survivent en mode JSON forcé (repli sans SQLite)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-store-json-'));
  const file = path.join(dir, 'observations.json');
  try {
    const first = new CalibrationStore(file, { forceJson: true });
    assert.equal(first.setSetting('cle_test', 'valeur'), true);
    assert.ok(first.upsertSubscription({ telegramUserId: '42' }));
    first.close();

    const second = new CalibrationStore(file, { forceJson: true });
    assert.equal(second.getSetting('cle_test'), 'valeur');
    assert.equal(second.getSubscription('42')?.status, 'active');
    // Le claim initial du passcode admin reste atomique en JSON.
    assert.equal(second.claimSettingOnce('admin_passcode_hash', 'h1'), true);
    assert.equal(second.claimSettingOnce('admin_passcode_hash', 'h2'), false);
    second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
