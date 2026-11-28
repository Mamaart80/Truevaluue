import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp, createSources } from '../server.js';
import { loadConfig } from '../src/config.js';

function observation(index = 0) {
  const side = (label, probPct, odds) => ({ label, probPct, odds: [odds], bookmaker: 'Book' });
  return {
    fixtureId: 100 + index,
    date: '2026-11-20',
    league: 'Ligue A',
    home: 'Home',
    away: 'Away',
    results: { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0 },
    markets: {
      '1x2': [side('1', 60, 1.7), side('X', 25, 4), side('2', 15, 6)],
      btts: [side('Oui', 65, 1.6), side('Non', 35, 2.2)],
      'over-under-2-5': [side('Under', 55, 1.9), side('Over', 45, 1.95)],
    },
    signature: {
      code: '1 | Oui | ? | G2',
      complet: false,
      coherent: true,
      flags: { ft: false, btts: true, ht: null, goals: false },
      version: 'lab-v2-phase1:test',
    },
    intensity: 'forte',
    concordance: { convergences: 2, neutrals: 1, contradictions: 0, unavailable: 0 },
    snapshots: [
      { at: '2026-11-19', market: '1x2', side: '1', probPct: 55 },
      { at: '2026-11-20', market: '1x2', side: '1', probPct: 60 },
    ],
    source: 'api-football',
    capturedAt: new Date().toISOString(),
  };
}

async function withApp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-labv2-'));
  const cfg = {
    ...loadConfig(),
    port: 0,
    dataDir: dir,
    storageBackend: 'local',
    adminPasscode: 'admin-test',
    apiFootballKey: '', // indépendant des clés réelles présentes dans .env
    theRundownKey: '',
  };
  const sources = createSources(cfg);
  sources.labStore = {
    observationsPath: path.join(dir, 'lab-observations.json'),
    metaPath: path.join(dir, 'lab-meta.json'),
    observations: [observation(0), observation(1)],
    meta: {},
  };
  const app = createApp(sources);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const get = async (base, p) => {
  const res = await fetch(`${base}${p}`);
  return { status: res.status, body: await res.json() };
};

test('Lab v2 : vue générale expose version, couverture et quota', async () => {
  await withApp(async (base) => {
    const r = await get(base, '/api/lab/v2/overview');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.version.startsWith('lab-v2-phase1'));
    assert.equal(r.body.observations, 2);
    assert.equal(r.body.couverture['1x2'], 2);
    assert.equal(r.body.source.active, false);
  });
});

test('Lab v2 : configurations filtrables par drapeau', async () => {
  await withApp(async (base) => {
    const all = await get(base, '/api/lab/v2/configurations?minN=1');
    assert.equal(all.status, 200);
    assert.equal(all.body.catalogue.length, 72);
    assert.equal(all.body.configurations.length, 1);
    assert.equal(all.body.configurations[0].n, 2);
    assert.equal(all.body.configurations[0].taux, 100);
    const balanced = await get(base, '/api/lab/v2/configurations?minN=1&balanced=1');
    assert.equal(balanced.body.configurations.length, 1);
    const notBalanced = await get(base, '/api/lab/v2/configurations?minN=1&balanced=0');
    assert.equal(notBalanced.body.configurations.length, 0);
  });
});

test('Lab v2 : performance par marché et ligue, mouvements, convergences', async () => {
  await withApp(async (base) => {
    const perf = await get(base, '/api/lab/v2/performance?minN=1');
    assert.equal(perf.status, 200);
    assert.equal(perf.body.par_marche['1x2'].n, 2);
    assert.equal(perf.body.par_marche['1x2'].taux, 100);
    assert.equal(perf.body.par_ligue_et_marche.cells.length, 3);
    const conv = await get(base, '/api/lab/v2/convergences');
    assert.equal(conv.body.total, 2);
    const movement = await get(base, '/api/lab/v2/movements');
    assert.ok(movement.body.total >= 1);
    assert.equal(movement.body.items[0].basis, 'ouverture_cloture');
    const compare = await get(base, '/api/lab/v2/compare?codes=' + encodeURIComponent('1 | Oui | ? | G2'));
    assert.equal(compare.body.comparaison[0].n, 2);
  });
});

test('Lab v2 : collecte protégée (admin) et sans clé', async () => {
  await withApp(async (base) => {
    const unauth = await fetch(`${base}/api/lab/v2/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: '2026-11-27' }),
    });
    assert.equal(unauth.status, 401);
    const login = await fetch(`${base}/api/auth/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'admin-test' }),
    });
    const token = (await login.json()).token;
    const noKey = await fetch(`${base}/api/lab/v2/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ date: '2026-11-27' }),
    });
    assert.equal(noKey.status, 503);
    const noRundownKey = await fetch(`${base}/api/lab/v2/collect-rundown`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ date: '2026-11-27' }),
    });
    assert.equal(noRundownKey.status, 503);
    const overview = await get(base, '/api/lab/v2/overview');
    assert.equal(overview.body.source_rundown.active, false);
  });
});
