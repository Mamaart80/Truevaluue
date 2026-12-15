import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { clientKey, createRateLimiter } from '../src/rateLimit.js';
import { createApp } from '../server.js';
import { CalibrationStore } from '../src/calibration.js';

test('rate-limit : la première entrée X-Forwarded-For (forgeable) est ignorée', () => {
  // Un client qui tourne sur des premières entrées inventées garde la même
  // clé : celle ajoutée par le proxy de confiance (dernière entrée).
  const a = clientKey({ headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } });
  const b = clientKey({ headers: { 'x-forwarded-for': '3.3.3.3, 2.2.2.2' } });
  assert.equal(a, '2.2.2.2');
  assert.equal(a, b);
});

test('rate-limit : CF-Connecting-IP (écrasé par Cloudflare) prime sur XFF', () => {
  assert.equal(
    clientKey({ headers: { 'cf-connecting-ip': '8.8.8.8', 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } }),
    '8.8.8.8'
  );
});

test('rate-limit : repli sur req.ip sans en-tête de proxy', () => {
  assert.equal(clientKey({ headers: {}, ip: '9.9.9.9' }), '9.9.9.9');
  assert.equal(clientKey({ headers: {} }), 'unknown');
});

test('rate-limit : deux requêtes, même IP réelle malgré un XFF forgé -> 429', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 1 });
  const run = (req) => {
    const res = {
      headers: {},
      code: null,
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.code = c; return this; },
      json() { return this; },
    };
    let nextCalled = false;
    limiter(req, res, () => { nextCalled = true; });
    return { res, nextCalled };
  };

  const first = run({ headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } });
  assert.equal(first.nextCalled, true);

  const second = run({ headers: { 'x-forwarded-for': '203.0.113.9, 2.2.2.2' } });
  assert.equal(second.nextCalled, false);
  assert.equal(second.res.code, 429);

  // Une autre IP réelle garde son propre budget.
  const other = run({ headers: { 'x-forwarded-for': '1.1.1.1, 4.4.4.4' } });
  assert.equal(other.nextCalled, true);
});

test('limiteur sensible Express : lectures exclues, POST login bornes (meme IP)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-ratelimit-'));
  const calibration = new CalibrationStore(path.join(dir, 'observations.json'));
  const app = createApp({
    cfg: { port: 0, adminPasscode: 'test-admin-secret-123', paymentsEnabled: 0, telegramBotToken: '', telegramBotUsername: 'truvaluetestbot', flashscoreEnabled: false, historiqueEnabled: false },
    calibration,
  });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;

  // 25 lectures du statut meme IP (127.0.0.1) : au-dela du plafond
  // sensible de 20, mais les GET en sont exclus -> aucun 429.
  for (let i = 0; i < 25; i += 1) {
    const res = await fetch(`${base}/api/auth/status`);
    assert.equal(res.status, 200, `lecture ${i + 1} sans 429`);
    await res.json();
  }
  // Les POST login mauvais passcode comptent toujours : 21e -> 429.
  let lastStatus = null;
  for (let i = 0; i < 21; i += 1) {
    const res = await fetch(`${base}/api/auth/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'mauvais-code' }),
    });
    lastStatus = res.status;
    await res.json().catch(() => null);
  }
  assert.equal(lastStatus, 429, '21e POST sensible meme IP borne');
});
