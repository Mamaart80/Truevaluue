import assert from 'node:assert/strict';
import test from 'node:test';

import { clientKey, createRateLimiter } from '../src/rateLimit.js';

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
