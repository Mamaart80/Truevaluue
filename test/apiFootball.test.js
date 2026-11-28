import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApiFootballClient, normalizeFixture, normalizeOddsRow } from '../src/apiFootball.js';

function headers(remaining = 90) {
  return new Map([
    ['x-ratelimit-requests-limit', '100'],
    ['x-ratelimit-requests-remaining', String(remaining)],
    ['x-ratelimit-requests-reset', '3600'],
  ]);
}

function jsonResponse(payload, h = headers()) {
  return { ok: true, status: 200, headers: h, json: async () => payload };
}

test('client désactivé sans clé', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-af-'));
  const client = createApiFootballClient({ cfg: {}, dataDir: dir, delayMs: 0 });
  assert.equal(client.enabled, false);
  await assert.rejects(() => client.fixtures('2026-11-27'), /API_FOOTBALL_KEY/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('quota lu dans les en-têtes, cache horodaté et idempotence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-af-'));
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse({ response: [{ fixture: { id: 1 } }] });
  };
  const client = createApiFootballClient({
    cfg: { apiFootballKey: 'cle-test' },
    dataDir: dir,
    fetchImpl,
    delayMs: 0,
  });
  const first = await client.fixtures('2026-11-27');
  const second = await client.fixtures('2026-11-27');
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
  assert.equal(client.quota().remaining, 90);
  assert.ok(fs.existsSync(client.cacheDir));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('429 : back-off puis réussite ; réserve : arrêt avant épuisement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-af-'));
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return { ok: false, status: 429, headers: new Map([['retry-after', '0']]), json: async () => ({}) };
    return jsonResponse({ response: [] }, headers(9));
  };
  const client = createApiFootballClient({
    cfg: { apiFootballKey: 'cle-test', apiFootballReserve: 10 },
    dataDir: dir,
    fetchImpl,
    delayMs: 0,
  });
  const result = await client.fixtures('2026-11-27', { force: true });
  assert.equal(result.cached, false);
  await assert.rejects(() => client.fixtures('2026-11-28', { force: true }), /réserve|épuisement/i);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('proxy à IP dédiée : dispatcher transmis seulement si configuré', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-af-'));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(init);
    if (String(url).includes('ipify')) return jsonResponse({ ip: '203.0.113.10' });
    return jsonResponse({ response: [] });
  };
  const withProxy = createApiFootballClient({
    cfg: { apiFootballKey: 'cle-test', apiFootballProxyUrl: 'http://user:pass@127.0.0.1:8080' },
    dataDir: dir,
    fetchImpl,
    delayMs: 0,
  });
  assert.equal(withProxy.proxyActive, true);
  await withProxy.fixtures('2026-11-27');
  assert.ok(calls[0].dispatcher);

  const withoutProxy = createApiFootballClient({ cfg: { apiFootballKey: 'cle-test' }, dataDir: dir, fetchImpl, delayMs: 0 });
  assert.equal(withoutProxy.proxyActive, false);
  await withoutProxy.results('2026-11-27');
  assert.equal(calls[1].dispatcher, undefined);

  const egress = await withProxy.verifyEgress();
  assert.equal(egress.ip, '203.0.113.10');
  assert.ok(calls.at(-1).dispatcher);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('la limite par minute annoncée par l’API est respectée', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-af-'));
  const h = new Map([
    ['x-ratelimit-limit', '60'],
    ['x-ratelimit-remaining', '59'],
  ]);
  const timestamps = [];
  const fetchImpl = async () => {
    timestamps.push(Date.now());
    return jsonResponse({ response: [] }, h);
  };
  const client = createApiFootballClient({
    cfg: { apiFootballKey: 'cle-test' },
    dataDir: dir,
    fetchImpl,
    delayMs: 0,
  });
  for (const page of [1, 2]) await client.odds('2026-11-27', page, { force: true });
  const ecart = timestamps[1] - timestamps[0];
  assert.ok(ecart >= 1400, `deux appels trop rapprochés: ${ecart} ms`);
  assert.equal(client.quota().perMinuteLimit, 60);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('collectDaily retourne un rapport avec quota (pas la fonction interne)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-af-'));
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/odds')) return jsonResponse({ response: [] }, headers(50));
    const row = {
      fixture: { id: 1, date: '2026-11-27T20:00:00+00:00', status: { short: 'FT' } },
      league: { id: 71, name: 'Serie A' },
      teams: { home: { name: 'A' }, away: { name: 'B' } },
      score: { fulltime: { home: 1, away: 0 }, halftime: { home: 0, away: 0 } },
    };
    return jsonResponse({ response: [row] }, headers(50));
  };
  const client = createApiFootballClient({ cfg: { apiFootballKey: 'cle-test' }, dataDir: dir, fetchImpl, delayMs: 0 });
  const report = await client.collectDaily('2026-11-27', { maxOddsPages: 2 });
  assert.equal(typeof report.quota, 'object');
  assert.equal(report.quota.remaining, 50);
  assert.equal(report.fixtures, 1);
  assert.equal(report.results, 1);
  assert.equal(report.oddsPages, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('normalisation des fixtures et des cotes API-Football', () => {
  const fixture = normalizeFixture({
    fixture: { id: 42, date: '2026-11-27T20:00:00+00:00', status: { short: 'FT' } },
    league: { id: 179, name: 'Serie A', country: 'Italy', season: 2026 },
    teams: { home: { name: 'Inter' }, away: { name: 'Milan' } },
    score: { fulltime: { home: 2, away: 1 }, halftime: { home: 1, away: 0 } },
  });
  assert.equal(fixture.home, 'Inter');
  assert.equal(fixture.homeScore, 2);
  assert.equal(fixture.homeHt, 1);

  const odds = normalizeOddsRow({
    fixture: { id: 42 },
    update: '2026-11-27T19:00:00+00:00',
    bookmakers: [
      {
        name: 'Bet365',
        bets: [
          { name: 'Match Winner', values: [{ value: 'Home', odd: '2.10' }, { value: 'Draw', odd: '3.40' }, { value: 'Away', odd: '3.80' }] },
          { name: 'Both Teams Score', values: [{ value: 'Yes', odd: '1.80' }, { value: 'No', odd: '2.00' }] },
          { name: 'Goals Over/Under', values: [{ value: 'Over 2.5', odd: '1.95' }, { value: 'Under 2.5', odd: '1.85' }] },
          { name: 'Halftime Result', values: [{ value: 'Home', odd: '2.60' }] },
          { name: 'Goals Over/Under First Half', values: [{ value: 'Over 1.5', odd: '2.50' }] },
        ],
      },
    ],
  });
  assert.equal(odds.fixtureId, 42);
  assert.deepEqual(odds.markets['1x2'].map((s) => s.label), ['1', 'X', '2']);
  assert.deepEqual(odds.markets.btts.map((s) => s.label), ['Oui', 'Non']);
  assert.equal(odds.markets['over-under-2-5'][0].label, 'Over');
  assert.equal(odds.markets['half-time'][0].label, '1');
  assert.equal(odds.markets['1x2'][0].oddsByBookmaker.Bet365, 2.1);
  assert.equal(odds.markets['over-under-1-5'], undefined);
});
