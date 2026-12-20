import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server.js';
import { CalibrationStore } from '../src/calibration.js';
import { bumpUsageCounters, parseUsageCounters, serializeUsageCounters, publicUsageSummary } from '../src/usageCounters.js';

test('usageCounters : totaux et par jour, purge au-delà de 90 jours', () => {
  const now = Date.parse('2026-12-11T10:00:00Z');
  let c = bumpUsageCounters(null, 'auth_ok', { nowMs: now });
  c = bumpUsageCounters(serializeUsageCounters(c), 'auth_ok', { nowMs: now });
  c = bumpUsageCounters(c, 'alert_sent', { nowMs: now, by: 3 });
  assert.equal(c.total.auth_ok, 2);
  assert.equal(c.total.alert_sent, 3);
  assert.equal(c.days['2026-12-11'].auth_ok, 2);
  assert.equal(c.days['2026-12-11'].alert_sent, 3);

  const later = Date.parse('2027-04-01T10:00:00Z');
  const purged = bumpUsageCounters(c, 'auth_ok', { nowMs: later });
  assert.equal(purged.total.auth_ok, 3, 'les totaux ne sont pas purgés');
  assert.equal(purged.days['2026-12-11'], undefined, 'les jours de plus de 90 jours sont purgés');
  assert.equal(purged.days['2027-04-01'].auth_ok, 1);

  assert.deepEqual(parseUsageCounters('pas du json'), { total: {}, days: {} });
  assert.deepEqual(parseUsageCounters(null), { total: {}, days: {} });
  assert.deepEqual(bumpUsageCounters(c, '', { nowMs: now }), c, 'événement vide ignoré');
  assert.deepEqual(publicUsageSummary(serializeUsageCounters(c)), { telegram_opens: 2, alerts_sent: 3 });
  assert.deepEqual(publicUsageSummary(null), { telegram_opens: 0, alerts_sent: 0 }, 'aucun chiffre inventé');
});

function signedInitData(botToken) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: 777, first_name: 'Test', language_code: 'fr' }),
  });
  const entries = [...params.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const dataCheck = entries.map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret).update(dataCheck).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

test('compteurs : une authentification Telegram réussie incrémente auth_ok côté serveur', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-usage-'));
  const calibration = new CalibrationStore(path.join(dir, 'observations.json'));
  const cfg = {
    port: 0,
    adminPasscode: 'test-admin-secret-123',
    paymentsEnabled: 0,
    telegramBotToken: '123456:TESTTOKEN',
    telegramWebhookSecret: 'secret',
  };
  const app = createApp({ cfg, calibration });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/auth/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: signedInitData(cfg.telegramBotToken) }),
    });
    assert.equal(res.status, 200);
    const counters = parseUsageCounters(calibration.getSetting('usage_counters'));
    assert.equal(counters.total.auth_ok, 1);
    const today = new Date().toISOString().slice(0, 10);
    assert.equal(counters.days[today]?.auth_ok, 1);

    const bad = await fetch(`${base}/api/auth/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: 'hash=00&auth_date=1' }),
    });
    assert.equal(bad.status, 401);
    assert.equal(parseUsageCounters(calibration.getSetting('usage_counters')).total.auth_ok, 1, 'un échec ne compte pas');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
