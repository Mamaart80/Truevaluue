import assert from 'node:assert/strict';
import test from 'node:test';

import { createWorkerApp } from '../worker/index.js';
import { MiniSettings, R2BlobStore, dayKeyOf } from '../worker/store.js';

const ENV = {
  ADMIN_PASSCODE: 'admin-pass-test',
  SESSION_SECRET: 'test-session-secret-0123456789',
  PUBLIC_BASE_URL: 'https://worker.example.test',
};
process.env.SESSION_SECRET = ENV.SESSION_SECRET;

// Faux bucket R2 en mémoire : même surface minimale que le binding
// Cloudflare (get/put/delete/list). get renvoie un objet avec text(),
// comme R2ObjectBody.
function fakeBucket(seed = {}) {
  const objects = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    objects,
    async get(key) {
      if (!objects.has(key)) return null;
      return { text: async () => objects.get(key) };
    },
    async put(key, value) {
      objects.set(key, String(value));
      return { key };
    },
    async delete(key) {
      objects.delete(key);
    },
    async list({ prefix = '' } = {}) {
      return { objects: [...objects.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false };
    },
  };
}

const dayStr = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

function seedObservation(index) {
  const played = index === 0;
  const side = (label, probPct, odds) => ({ label, probPct, odds: [odds], consensusOdds: odds, openingOdds: odds, recordedOdds: odds, rawPct: probPct, oddsByBookmaker: { Book: odds } });
  return {
    fixtureId: `R2SEED${index}`,
    date: played ? dayStr(-1) : dayStr(0),
    league: 'ENGLAND: Premier League',
    home: 'Alpha',
    away: 'Beta',
    results: played
      ? { homeScore: 2, awayScore: 1, homeHt: 1, awayHt: 0, resultVerified: true }
      : { homeScore: null, awayScore: null, homeHt: null, awayHt: null, resultVerified: null },
    markets: {
      '1x2': [side('1', 55, 1.8), side('X', 25, 3.9), side('2', 20, 4.8)],
      btts: [side('Oui', 60, 1.7), side('Non', 40, 2.1)],
      'half-time': [side('1', 40, 2.4), side('X', 35, 2.2), side('2', 25, 3.4)],
      'over-under-1-5': [side('Over', 70, 1.4), side('Under', 30, 2.9)],
      'over-under-2-5': [side('Under', 55, 1.85), side('Over', 45, 1.95)],
      'over-under-3-5': [side('Under', 75, 1.5), side('Over', 25, 2.6)],
    },
    signature: { code: '1 | Oui | 1 | G2', complet: true, coherent: true, flags: { ft: false, btts: false, ht: false, goals: false }, version: 'lab-v2:test' },
    intensity: 'forte',
    concordance: { convergences: 3, neutrals: 1, contradictions: 0, unavailable: 2 },
    snapshots: [],
    source: 'flashscore',
    capturedAt: new Date().toISOString(),
    firstCapturedAt: new Date().toISOString(),
  };
}

function daysSeed() {
  const day = dayStr(-1);
  return {
    'lab-meta.json': { collectedAt: new Date().toISOString(), collectedDays: [day], workerTick: 0, dayIndex: { [day]: { n: 2 } }, dayIndexPhaseV2: true, dayIndexDedupeV3: true },
    [dayKeyOf(day)]: [seedObservation(0), seedObservation(1)],
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
  };
}

async function call(app, path, { method = 'GET', token } = {}) {
  const req = new Request(`https://worker.example.test${path}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const ctx = { waits: [], waitUntil(p) { this.waits.push(p); } };
  const res = await app.fetch(req, ctx);
  await Promise.allSettled(ctx.waits);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

test('R2 : chargement, flush, relecture par un autre isolat', async () => {
  const bucket = fakeBucket({
    'lab-meta.json': { collectedAt: '2026-12-21T10:00:00.000Z', dayIndex: {}, services: {} },
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
  });
  const store = new R2BlobStore({ LAB_BUCKET: bucket });
  assert.equal(store.enabled, true);
  assert.equal(store.kind, 'r2');
  await store.load();
  assert.equal(store.getJson('lab-meta.json', null).collectedAt, '2026-12-21T10:00:00.000Z');

  store.setJson('lab-meta.json', { collectedAt: '2026-12-21T11:00:00.000Z', dayIndex: {}, services: {} });
  const result = await store.flush();
  assert.deepEqual(result.saved, ['lab-meta.json']);
  assert.equal(JSON.parse(bucket.objects.get('lab-meta.json')).collectedAt, '2026-12-21T11:00:00.000Z');

  // Un second magasin (autre isolate) relit ce qui a été écrit.
  const store2 = new R2BlobStore({ LAB_BUCKET: bucket });
  await store2.load();
  assert.equal(store2.getJson('lab-meta.json', null).collectedAt, '2026-12-21T11:00:00.000Z');
});

test('R2 : fichiers-jours, refreshCore et suppression d’un jour', async () => {
  const seed = daysSeed();
  const day = dayStr(-1);
  const bucket = fakeBucket(seed);
  const store = new R2BlobStore({ LAB_BUCKET: bucket });
  await store.load();
  // Mode jours : le fichier legacy n'est pas lu.
  assert.equal(store.texts.has('lab-observations.json'), false);

  const loaded = await store.loadDays([day]);
  assert.deepEqual(loaded.loaded, [dayKeyOf(day)]);
  assert.equal(store.getJson(dayKeyOf(day), []).length, 2);

  // refreshCore récupère une meta modifiée par un autre isolate.
  const remoteMeta = { ...seed['lab-meta.json'], workerTick: 7 };
  await bucket.put('lab-meta.json', JSON.stringify(remoteMeta));
  const refreshed = await store.refreshCore();
  assert.ok(refreshed.refreshed.includes('lab-meta.json'));
  assert.equal(store.getJson('lab-meta.json', null).workerTick, 7);

  const del = await store.deleteKey(dayKeyOf(day));
  assert.equal(del.deleted, true);
  assert.equal(bucket.objects.has(dayKeyOf(day)), false);
});

test('R2 : mergeFlush fusionne sur la copie distante relue', async () => {
  const bucket = fakeBucket({ 'store-meta.json': { settings: { a: '1', b: '1' }, subscriptions: {}, source_heartbeats: {} } });
  const store = new R2BlobStore({ LAB_BUCKET: bucket });
  await store.load();
  store.setJson('store-meta.json', { settings: { a: '2' }, subscriptions: {}, source_heartbeats: {} });
  // Entre-temps, un pair a écrit b=2 et un abonnement.
  await bucket.put('store-meta.json', JSON.stringify({ settings: { a: '1', b: '2' }, subscriptions: { u1: { telegram_user_id: 'u1', status: 'active' } }, source_heartbeats: {} }));
  const res = await store.mergeFlush('store-meta.json', (remote, local) => {
    if (!remote) return local;
    const merged = { ...remote, settings: { ...remote.settings, ...local.settings } };
    return merged;
  });
  assert.deepEqual(res.saved, ['store-meta.json']);
  const saved = JSON.parse(bucket.objects.get('store-meta.json'));
  assert.equal(saved.settings.a, '2');
  assert.equal(saved.settings.b, '2');
  assert.ok(saved.subscriptions.u1);
});

test('Worker R2 : /api/ready et les lectures servent le magasin R2', async () => {
  const bucket = fakeBucket(daysSeed());
  const app = createWorkerApp({
    env: { ...ENV, LAB_BUCKET: bucket },
    fetchImpl: async () => { throw new Error('réseau interdit en test'); },
  });
  const ready = await call(app, '/api/ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.json.storage, 'r2');
  assert.equal(ready.json.persistence, 'ok');

  const overview = await call(app, '/api/lab/v2/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.json.observations, 2);

  const health = await call(app, '/api/health');
  assert.equal(health.status, 200);
});

test('R2 : erreur d’écriture remontée au statut de persistance', async () => {
  const bucket = fakeBucket({
    'lab-meta.json': { collectedAt: new Date().toISOString(), dayIndex: {} },
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
  });
  const store = new R2BlobStore({ LAB_BUCKET: bucket });
  const settings = new MiniSettings(store);
  await store.load();
  bucket.put = async () => { throw new Error('R2 indisponible'); };
  store.setJson('store-meta.json', { settings: { x: '1' }, subscriptions: {}, source_heartbeats: {} });
  settings.setSetting('y', '2');
  const res = await settings.flush();
  assert.ok(res.errors?.length);
  assert.equal(settings.getPersistenceStatus().etat, 'degrade');
});
