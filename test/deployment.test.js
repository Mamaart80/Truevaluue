import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server.js';
import { CalibrationStore } from '../src/calibration.js';
import { createSupabaseStorage, SUPABASE_FILES } from '../src/supabaseStorage.js';

test('Supabase : hydratation et sauvegarde des fichiers sans dépendance', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-supabase-'));
  const calls = [];
  // Deux fichiers seulement sont présents dans la base ; flush ne doit
  // réenvoyer que ceux qui ont changé depuis l'hydratation.
  const present = {
    'observations.json': '[]\n',
    'signal_history.json': '[]\n',
  };
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (options.method === 'POST') return { ok: true, status: 201 };
    return {
      ok: true,
      status: 200,
      json: async () => Object.entries(present).map(([key, raw]) => ({
        key, raw, value: JSON.parse(raw),
      })),
    };
  };
  const cfg = {
    storageBackend: 'supabase',
    supabaseUrl: 'https://project.supabase.co/',
    supabaseServiceKey: 'eyJlegacy-service-role-jwt',
  };
  const store = createSupabaseStorage({ cfg, fetchImpl });
  assert.equal(store.enabled, true);
  assert.equal(store.backend, 'supabase');
  assert.deepEqual(store.missing, []);

  const hydrated = await store.hydrate(dir);
  assert.deepEqual(hydrated.loaded, ['observations.json', 'signal_history.json']);
  assert.ok(fs.existsSync(path.join(dir, 'observations.json')));
  assert.equal(fs.existsSync(path.join(dir, 'gap_snapshots.json')), false);
  assert.ok(calls[0].url.endsWith('/rest/v1/app_state?select=key,raw'));
  assert.ok(calls[0].options.signal instanceof AbortSignal, 'hydratation bornée par un timeout');
  assert.equal(calls[0].options.headers.apikey, 'eyJlegacy-service-role-jwt');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer eyJlegacy-service-role-jwt');

  // Rien n'a changé depuis l'hydratation : aucune écriture.
  const flushed = await store.flush(dir);
  assert.deepEqual(flushed.saved, []);
  assert.deepEqual(flushed.skipped, ['observations.json', 'signal_history.json']);

  // Seul le fichier modifié est réenvoyé, une seule fois.
  fs.writeFileSync(path.join(dir, 'store-meta.json'), '{"savedAt":"2026-11-30"}\n', 'utf8');
  const putsBefore = calls.filter((c) => c.options.method === 'POST').length;
  const second = await store.flush(dir);
  assert.deepEqual(second.saved, ['store-meta.json']);
  assert.deepEqual(second.skipped, ['observations.json', 'signal_history.json']);
  assert.equal(calls.filter((c) => c.options.method === 'POST').length, putsBefore + 1);
  const put = calls.filter((c) => c.options.method === 'POST').at(-1);
  assert.match(put.options.headers.Prefer, /merge-duplicates/);
  assert.deepEqual(JSON.parse(put.options.body), {
    key: 'store-meta.json', value: { savedAt: '2026-11-30' }, raw: '{"savedAt":"2026-11-30"}\n',
  });

  const third = await store.flush(dir);
  assert.deepEqual(third.saved, [], 'le même contenu ne repart pas');
  assert.equal(SUPABASE_FILES.length, 7);
});

test('Supabase : clé secrète sb_secret_... (apikey uniquement, pas de Bearer)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-supabase-secret-'));
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (options.method === 'POST') return { ok: true, status: 201 };
    return { ok: true, status: 200, json: async () => [] };
  };
  const store = createSupabaseStorage({
    cfg: {
      storageBackend: 'supabase',
      supabaseUrl: 'https://p.supabase.co',
      supabaseServiceKey: 'sb_secret_abc123',
    },
    fetchImpl,
  });
  await store.hydrate(dir);
  assert.equal(calls[0].options.headers.apikey, 'sb_secret_abc123');
  assert.equal(calls[0].options.headers.Authorization, undefined);
});

test('Supabase : backend local et variables manquantes', async () => {
  const disabled = createSupabaseStorage({ cfg: { storageBackend: 'local' } });
  assert.equal(disabled.enabled, false);
  assert.deepEqual(disabled.missing, []);
  const incomplete = createSupabaseStorage({ cfg: { storageBackend: 'supabase' } });
  assert.equal(incomplete.enabled, false);
  assert.ok(incomplete.missing.includes('SUPABASE_URL'));
  assert.ok(incomplete.missing.includes('SUPABASE_SERVICE_ROLE_KEY'));
  const result = await incomplete.flush('/tmp');
  assert.equal(result.saved.length, 0);
  assert.ok((await incomplete.hydrate('/tmp')).reason.includes('config manquante'));
});

test('Supabase : erreur HTTP remontée au flush', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-supabase-err-'));
  fs.writeFileSync(path.join(dir, 'observations.json'), '[]\n', 'utf8');
  const store = createSupabaseStorage({
    cfg: { storageBackend: 'supabase', supabaseUrl: 'https://p.supabase.co', supabaseServiceKey: 'k' },
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => 'boom' }),
  });
  await assert.rejects(() => store.flush(dir), /Supabase put observations.json: HTTP 500 boom/);
});

test('Cron Render : secret X-Cron-Secret, sync puis flush Supabase', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-cron-'));
  const cfg = {
    port: 0,
    adminPasscode: 'test-admin-secret-123',
    cronSecret: 'cron-secret-test',
    storageBackend: 'supabase',
    syncMode: 'external',
    // Aucune collecte réelle pendant le test du cron : ni Flashscore, ni
    // Observatoire historique, ni recoupement externe (sources stubées).
    flashscoreEnabled: false,
    historiqueEnabled: false,
  };
  const flushed = [];
  const remoteStorage = {
    enabled: true,
    flush: async (dataDir) => {
      flushed.push(dataDir);
      return { saved: ['observations.json'] };
    },
  };
  const app = createApp({
    cfg,
    calibration: new CalibrationStore(path.join(dir, 'observations.json')),
    remoteStorage,
    scraper: {
      fetch: async () => ({ rows: [], error: null, ageSeconds: 0 }),
      cached: () => null,
    },
    polymarket: { quote: async () => null, cache: new Map() },
    espn: { many: async () => ({ events: [] }) },
    sportscore: { many: async () => ({ events: [] }) },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const noSecret = await fetch(`${base}/api/cron/sync`, { method: 'POST' });
    assert.equal(noSecret.status, 401);
    const bad = await fetch(`${base}/api/cron/sync`, {
      method: 'POST',
      headers: { 'X-Cron-Secret': 'mauvais' },
    });
    assert.equal(bad.status, 401);
    const ok = await fetch(`${base}/api/cron/sync`, {
      method: 'POST',
      headers: { 'X-Cron-Secret': 'cron-secret-test', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.stockage, { saved: ['observations.json'] });
    assert.ok(body.lab?.skipped, 'le cron ne doit pas lancer de collecte Flashscore réelle');
    assert.equal(flushed.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Supabase : un document distant au JSON invalide est ignoré, pas écrasé', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-supabase-corrupt-'));
  try {
    const store = createSupabaseStorage({
      cfg: {
        storageBackend: 'supabase',
        supabaseUrl: 'https://p.supabase.co',
        supabaseServiceKey: 'sb_secret_test',
      },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => [
          { key: 'observations.json', raw: '{json invalide' },
          { key: 'store-meta.json', raw: '{"ok":true}\n' },
        ],
      }),
    });
    const hydrated = await store.hydrate(dir);
    assert.deepEqual(hydrated.loaded, ['store-meta.json']);
    assert.equal(fs.existsSync(path.join(dir, 'observations.json')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Montage : /observatoire-historique répond (et non 404), /api/ready est prêt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-mount-'));
  const cfg = {
    port: 0,
    adminPasscode: 'test-admin-secret-123',
    cronSecret: 'cron-secret-test',
    storageBackend: 'local',
    syncMode: 'external',
    flashscoreEnabled: false,
    dataDir: dir,
  };
  const app = createApp({
    cfg,
    calibration: new CalibrationStore(path.join(dir, 'observations.json')),
    scraper: {
      fetch: async () => ({ rows: [], error: null, ageSeconds: 0 }),
      cached: () => null,
    },
    polymarket: { quote: async () => null, cache: new Map() },
    espn: { many: async () => ({ events: [] }) },
    sportscore: { many: async () => ({ events: [] }) },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(`${base}/observatoire-historique/`);
    assert.equal(page.status, 200, 'le routeur historique doit être monté (régression TDZ)');
    assert.match(page.headers.get('content-type') || '', /text\/html/);

    const status = await fetch(`${base}/observatoire-historique/api/status`);
    assert.equal(status.status, 200);
    const statusBody = await status.json();
    assert.equal(statusBody.storage, 'local');

    const ready = await fetch(`${base}/api/ready`);
    assert.equal(ready.status, 200);
    const readyBody = await ready.json();
    assert.equal(readyBody.ok, true);
    assert.equal(readyBody.storage, 'local');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
