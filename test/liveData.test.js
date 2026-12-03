import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server.js';
import { createLiveData } from '../src/liveData.js';
import { CalibrationStore } from '../src/calibration.js';
import { MarketKey } from '../src/market.js';

function dataset(label) {
  return {
    fixtures: [{ fixture_key: label, home: label, away: 'B', date: null }],
    quotesByKey: new Map(),
    warnings: [],
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test('liveData : deux appels dans la même fenêtre ne collectent qu’une fois', async () => {
  let calls = 0;
  let now = 1_000_000;
  const live = createLiveData({
    collect: async () => {
      calls += 1;
      return dataset(`f${calls}`);
    },
    nowMs: () => now,
    ttlMs: 30_000,
  });
  const first = await live.getDataset();
  now += 1_000;
  const second = await live.getDataset();
  assert.equal(calls, 1);
  assert.equal(first, second, 'même objet partagé, aucune nouvelle collecte');
});

test('liveData : donnée périmée servie immédiatement pendant le rechargement', async () => {
  let now = 1_000_000;
  let calls = 0;
  let release = null;
  const live = createLiveData({
    collect: async () => {
      calls += 1;
      if (calls === 1) return dataset('initiale');
      return new Promise((resolve) => {
        release = () => resolve(dataset('fraîche'));
      });
    },
    nowMs: () => now,
    ttlMs: 1_000,
    staleMaxMs: 60_000,
  });

  const stale = await live.getDataset();
  now += 2_000;
  const served = live.getDataset();
  const result = await Promise.race([
    served,
    new Promise((_, reject) => setTimeout(() => reject(new Error('requête bloquée')), 100)),
  ]);
  assert.equal(result, stale, 'l’ancienne donnée est renvoyée sans attendre le réseau');
  assert.equal(calls, 2, 'le rechargement a démarré en arrière-plan');
  assert.equal(live.status.refreshing, true);
  release();
  await tick();
  assert.equal(live.status.refreshing, false);
  assert.equal(calls, 2, 'aucun troisième appel');
});

test('liveData : instantané disque servi au démarrage puis remplacé', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-live-'));
  const file = path.join(dir, 'api-snapshot.json');
  let now = 2_000_000;
  fs.writeFileSync(
    file,
    JSON.stringify({ at: now - 1_000, fixtures: [{ fixture_key: 'ancien' }], quotesByKey: {}, warnings: [] })
  );
  let calls = 0;
  try {
    const live = createLiveData({
      collect: async () => {
        calls += 1;
        return dataset(`nouveau${calls}`);
      },
      snapshotPath: file,
      nowMs: () => now,
      ttlMs: 30_000,
    });
    const first = await live.getDataset();
    assert.equal(first.fixtures[0].fixture_key, 'ancien');
    assert.equal(live.status.hydrated, true);
    assert.equal(calls, 0, 'aucun appel réseau au démarrage');

    now += 6_000; // au-delà des 5 s de grâce de l'instantané
    const served = await live.getDataset();
    assert.equal(served, first, 'l’instantané reste servi pendant le rechargement');
    await tick();
    assert.equal(calls, 1, 'rafraîchissement lancé en arrière-plan');

    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.fixtures[0].fixture_key, 'nouveau1');
    assert.ok(saved.at > now - 1_000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('API v2 : plusieurs requêtes ne déclenchent qu’une collecte réseau', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-live-http-'));
  let scraperCalls = 0;
  let pmCalls = 0;
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const sources = {
    cfg: {
      port: 0,
      adminPasscode: 'test-admin-secret-123',
      apiCacheTtlSecs: 60,
      espnEnabled: false,
      sportscoreDisabled: true,
    },
    scraper: {
      fetch: async (key) => {
        scraperCalls += 1;
        return {
          source: 'live',
          ageSeconds: 1,
          error: null,
          rows:
            key === MarketKey.OneXTwo
              ? [
                  {
                    home: 'A',
                    away: 'B',
                    league: 'L',
                    country: 'fra',
                    date: future,
                    coef_1: 2,
                    coef_1_new: 2,
                    coef_x: 3,
                    coef_2: 4,
                    volume_1: 1000,
                    volume_x: 500,
                    volume_2: 250,
                  },
                ]
              : [],
        };
      },
      cached: () => ({ ageSeconds: 1, rows: [] }),
    },
    polymarket: {
      cache: new Map(),
      quote: async () => {
        pmCalls += 1;
        return null;
      },
    },
    espn: { many: async () => ({ events: [], errors: [] }), cache: new Map() },
    sportscore: { many: async () => ({ events: [], warnings: [] }), cache: new Map() },
    calibration: new CalibrationStore(path.join(dir, 'observations.json')),
  };

  const app = createApp(sources);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fetch(`${base}/api/v2/ecarts`).then((r) => r.json());
    const afterFirst = { scraper: scraperCalls, pm: pmCalls };
    for (const pathname of ['/api/v2/ecarts', '/api/v2/ecarts?type=net', '/api/v2/matchs']) {
      await fetch(`${base}${pathname}`).then((r) => r.json());
    }
    assert.deepEqual(
      { scraper: scraperCalls, pm: pmCalls },
      afterFirst,
      'les requêtes suivantes sont servies depuis le cache'
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
