import assert from 'node:assert/strict';
import test from 'node:test';

import { createWorkerApp } from '../worker/index.js';
import { D1BlobStore, MiniSettings, dayKeyOf } from '../worker/store.js';
import { obsToRows, writeNormalizedObs, deleteNormalizedDay } from '../worker/d1-normalized.js';
import { overviewFromD1 } from '../worker/d1-reads.js';

const ENV = {
  ADMIN_PASSCODE: 'admin-pass-test',
  SESSION_SECRET: 'test-session-secret-0123456789',
  PUBLIC_BASE_URL: 'https://worker.example.test',
};
process.env.SESSION_SECRET = ENV.SESSION_SECRET;

const CHUNK = 400000;

// Faux binding D1 en mémoire : prepare/bind/all/run/batch sur kv_chunks.
class FakeStmt {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new FakeStmt(this.db, this.sql, params);
  }

  async all() {
    return { results: this.db._select(this.sql, this.params) };
  }

  async first() {
    return (await this.all()).results[0] ?? null;
  }

  async run() {
    return this.db._mutate(this.sql, this.params);
  }
}

class FakeD1Database {
  constructor(seed = {}) {
    this.rows = new Map(); // key -> Map(idx -> text)
    this.matches = new Map();
    this.sides = new Map();
    this.snapshots = new Map();
    for (const [key, value] of Object.entries(seed)) {
      this._replace(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
  }

  _replace(key, text) {
    const chunks = new Map();
    const parts = [];
    if (!text) parts.push('');
    for (let i = 0; i < text.length; i += CHUNK) parts.push(text.slice(i, i + CHUNK));
    parts.forEach((chunk, idx) => chunks.set(idx, chunk));
    this.rows.set(key, chunks);
  }

  textOf(key) {
    const chunks = this.rows.get(key);
    if (!chunks) return null;
    return [...chunks.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t).join('');
  }

  _visible(matchParams, cutoff) {
    const start = String(matchParams[2] || '').includes('T') ? String(matchParams[2]) : `${matchParams[1]}T23:59:59.999Z`;
    return start <= cutoff;
  }

  _select(sqlRaw, params) {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    if (sql.startsWith('SELECT COUNT(*) AS n, COALESCE(SUM(signature_complet)')) {
      const delayed = sql.includes('CASE WHEN date LIKE');
      const cutoff = delayed ? params[0] : null;
      const rows = [...this.matches.values()].filter((p) => !delayed || this._visible(p, cutoff));
      const sum = (fn) => rows.reduce((a, p) => a + fn(p), 0);
      const played = rows.filter((p) => p[8] != null && p[9] != null && p[12] !== 0);
      return [{
        n: rows.length,
        complet: sum((p) => p[14] || 0),
        incoherent: sum((p) => (p[15] === 0 ? 1 : 0)),
        verifies: sum((p) => (p[12] === 1 ? 1 : 0)),
        conflicts: sum((p) => (p[12] === 0 ? 1 : 0)),
        non_verifies: sum((p) => (p[12] == null ? 1 : 0)),
        mn: rows.length ? rows.map((p) => p[1]).sort()[0] : null,
        mx: rows.length ? rows.map((p) => p[1]).sort().at(-1) : null,
        pmn: played.length ? played.map((p) => p[1]).sort()[0] : null,
        pmx: played.length ? played.map((p) => p[1]).sort().at(-1) : null,
      }];
    }
    if (sql === 'SELECT COUNT(*) AS n FROM matches') {
      return [{ n: this.matches.size }];
    }
    if (sql.startsWith('SELECT s.market AS market, COUNT(DISTINCT')) {
      const delayed = sql.includes("m.date LIKE");
      const cutoff = delayed ? params[0] : null;
      const matchByKey = new Map([...this.matches.values()].map((p) => [`${p[0]}|${p[1]}`, p]));
      const seen = new Map();
      for (const s of this.sides.values()) {
        if (s[4] == null) continue;
        const match = matchByKey.get(`${s[0]}|${s[1]}`);
        if (!match || (delayed && !this._visible(match, cutoff))) continue;
        const key = `${s[2]}|${s[0]}|${s[1]}`;
        if (!seen.has(key)) seen.set(key, s[2]);
      }
      const counts = {};
      for (const market of seen.values()) counts[market] = (counts[market] || 0) + 1;
      return Object.entries(counts).map(([market, n]) => ({ market, n }));
    }
    if (sql.startsWith('SELECT text FROM kv_chunks WHERE key = ?')) {
      const chunks = this.rows.get(params[0]);
      if (!chunks) return [];
      return [...chunks.entries()].sort((a, b) => a[0] - b[0]).map(([, text]) => ({ text }));
    }
    if (sql.startsWith('SELECT key, idx, text FROM kv_chunks WHERE key IN')) {
      const wanted = new Set(params);
      const out = [];
      for (const key of [...wanted].sort()) {
        const chunks = this.rows.get(key);
        if (!chunks) continue;
        for (const [idx, text] of [...chunks.entries()].sort((a, b) => a[0] - b[0])) out.push({ key, idx, text });
      }
      return out;
    }
    throw new Error(`SQL non supporté (fake): ${sql}`);
  }

  _mutate(sql, params) {
    if (sql.startsWith('INSERT INTO matches')) {
      this.matches.set(`${params[0]}|${params[1]}`, params);
      return { success: true };
    }
    if (sql.startsWith('INSERT INTO sides')) {
      this.sides.set(`${params[0]}|${params[1]}|${params[2]}|${params[3]}`, params);
      return { success: true };
    }
    if (sql.startsWith('INSERT OR IGNORE INTO snapshots')) {
      const k = params.slice(0, 6).join('|');
      if (!this.snapshots.has(k)) this.snapshots.set(k, params);
      return { success: true };
    }
    if (sql.startsWith('DELETE FROM snapshots WHERE date_day = ?')) {
      for (const [k, v] of [...this.snapshots]) if (v[1] === params[0]) this.snapshots.delete(k);
      return { success: true };
    }
    if (sql.startsWith('DELETE FROM sides WHERE date_day = ?')) {
      for (const [k, v] of [...this.sides]) if (v[1] === params[0]) this.sides.delete(k);
      return { success: true };
    }
    if (sql.startsWith('DELETE FROM matches WHERE date_day = ?')) {
      for (const [k, v] of [...this.matches]) if (v[1] === params[0]) this.matches.delete(k);
      return { success: true };
    }
    if (sql.startsWith('DELETE FROM kv_chunks WHERE key = ?')) {
      this.rows.delete(params[0]);
      return { success: true };
    }
    if (sql.startsWith('INSERT INTO kv_chunks')) {
      const [key, idx, text] = params;
      if (!this.rows.has(key)) this.rows.set(key, new Map());
      this.rows.get(key).set(idx, String(text));
      return { success: true };
    }
    throw new Error(`SQL non supporté (fake): ${sql}`);
  }

  prepare(sql) {
    return new FakeStmt(this, sql);
  }

  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  }
}

const dayStr = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

function seedObservation(index) {
  const played = index === 0;
  const side = (label, probPct, odds) => ({ label, probPct, odds: [odds], consensusOdds: odds, openingOdds: odds, recordedOdds: odds, rawPct: probPct, oddsByBookmaker: { Book: odds } });
  return {
    fixtureId: `D1SEED${index}`,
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

test('D1 : chargement, flush, relecture par un autre isolat', async () => {
  const db = new FakeD1Database({
    'lab-meta.json': { collectedAt: '2026-12-21T10:00:00.000Z', dayIndex: {}, services: {} },
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
  });
  const store = new D1BlobStore({ LAB_DB: db });
  assert.equal(store.enabled, true);
  assert.equal(store.kind, 'd1');
  await store.load();
  assert.equal(store.getJson('lab-meta.json', null).collectedAt, '2026-12-21T10:00:00.000Z');

  store.setJson('lab-meta.json', { collectedAt: '2026-12-21T11:00:00.000Z', dayIndex: {}, services: {} });
  const result = await store.flush();
  assert.deepEqual(result.saved, ['lab-meta.json']);
  assert.equal(JSON.parse(db.textOf('lab-meta.json')).collectedAt, '2026-12-21T11:00:00.000Z');

  const store2 = new D1BlobStore({ LAB_DB: db });
  await store2.load();
  assert.equal(store2.getJson('lab-meta.json', null).collectedAt, '2026-12-21T11:00:00.000Z');
});

test('D1 : découpage en chunks des gros fichiers', async () => {
  const db = new FakeD1Database({});
  const store = new D1BlobStore({ LAB_DB: db });
  const big = { pad: 'x'.repeat(900000), collectedAt: '2026-12-21T10:00:00.000Z', dayIndex: {} };
  store.setJson('lab-meta.json', big);
  const result = await store.flush();
  assert.deepEqual(result.saved, ['lab-meta.json']);
  assert.ok(db.rows.get('lab-meta.json').size >= 3, 'au moins 3 chunks pour ~900 Ko');
  const store2 = new D1BlobStore({ LAB_DB: db });
  await store2.load();
  assert.equal(store2.getJson('lab-meta.json', null).pad.length, 900000);
});

test('D1 : fichiers-jours, refreshCore et suppression d’un jour', async () => {
  const seed = daysSeed();
  const day = dayStr(-1);
  const db = new FakeD1Database(seed);
  const store = new D1BlobStore({ LAB_DB: db });
  await store.load();
  assert.equal(store.texts.has('lab-observations.json'), false);

  const loaded = await store.loadDays([day]);
  assert.deepEqual(loaded.loaded, [dayKeyOf(day)]);
  assert.equal(store.getJson(dayKeyOf(day), []).length, 2);

  const remoteMeta = { ...seed['lab-meta.json'], workerTick: 7 };
  db._replace('lab-meta.json', JSON.stringify(remoteMeta));
  const refreshed = await store.refreshCore();
  assert.ok(refreshed.refreshed.includes('lab-meta.json'));
  assert.equal(store.getJson('lab-meta.json', null).workerTick, 7);

  const del = await store.deleteKey(dayKeyOf(day));
  assert.equal(del.deleted, true);
  assert.equal(db.rows.has(dayKeyOf(day)), false);
});

test('D1 : mergeFlush fusionne sur la copie distante relue', async () => {
  const db = new FakeD1Database({ 'store-meta.json': { settings: { a: '1', b: '1' }, subscriptions: {}, source_heartbeats: {} } });
  const store = new D1BlobStore({ LAB_DB: db });
  await store.load();
  store.setJson('store-meta.json', { settings: { a: '2' }, subscriptions: {}, source_heartbeats: {} });
  db._replace('store-meta.json', JSON.stringify({ settings: { a: '1', b: '2' }, subscriptions: { u1: { telegram_user_id: 'u1', status: 'active' } }, source_heartbeats: {} }));
  const res = await store.mergeFlush('store-meta.json', (remote, local) => {
    if (!remote) return local;
    const merged = { ...remote, settings: { ...remote.settings, ...local.settings } };
    return merged;
  });
  assert.deepEqual(res.saved, ['store-meta.json']);
  const saved = JSON.parse(db.textOf('store-meta.json'));
  assert.equal(saved.settings.a, '2');
  assert.equal(saved.settings.b, '2');
  assert.ok(saved.subscriptions.u1);
});

test('Worker D1 : /api/ready et les lectures servent le magasin D1', async () => {
  const db = new FakeD1Database(daysSeed());
  const app = createWorkerApp({
    env: { ...ENV, LAB_DB: db },
    fetchImpl: async () => { throw new Error('réseau interdit en test'); },
  });
  const ready = await call(app, '/api/ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.json.storage, 'd1');
  assert.equal(ready.json.persistence, 'ok');

  const overview = await call(app, '/api/lab/v2/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.json.observations, 2);

  const health = await call(app, '/api/health');
  assert.equal(health.status, 200);
});

test('D1 : erreur d’écriture remontée au statut de persistance', async () => {
  const db = new FakeD1Database({
    'lab-meta.json': { collectedAt: new Date().toISOString(), dayIndex: {} },
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
  });
  const store = new D1BlobStore({ LAB_DB: db });
  const settings = new MiniSettings(store);
  await store.load();
  db.batch = async () => { throw new Error('D1 indisponible'); };
  store.setJson('store-meta.json', { settings: { x: '1' }, subscriptions: {}, source_heartbeats: {} });
  settings.setSetting('y', '2');
  const res = await settings.flush();
  assert.ok(res.errors?.length);
  assert.equal(settings.getPersistenceStatus().etat, 'degrade');
});

test('D1 lecture : overviewFromD1 agrège les tables normalisées', async () => {
  const db = new FakeD1Database({});
  await writeNormalizedObs(db, [seedObservation(0), seedObservation(1)]);
  const agg = await overviewFromD1(db, { delayed: false, now: Date.now() });
  assert.ok(agg);
  assert.equal(agg.observations, 2);
  assert.equal(agg.couverture['1x2'], 2);
  assert.equal(agg.signatures_completes, 2);
  assert.equal(agg.resultats_verifies, 1);
  assert.equal(agg.resultats_non_verifies, 1);
  assert.ok(agg.periode?.min && agg.periode_jouee?.min);
  // Vue retardée : matchs d'hier (date seule) pas encore visibles à 48 h.
  const delayedAgg = await overviewFromD1(db, { delayed: true, now: Date.now() });
  assert.equal(delayedAgg, null, 'aucune ligne publique : repli blob côté handler');
});

test('Worker D1 : /overview servi par SQL quand les tables sont alimentées', async () => {
  const db = new FakeD1Database({});
  await writeNormalizedObs(db, [seedObservation(0), seedObservation(1)]);
  const app = createWorkerApp({
    env: { ...ENV, LAB_DB: db },
    fetchImpl: async () => { throw new Error('réseau interdit en test'); },
  });
  const overview = await call(app, '/api/lab/v2/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.json.observations, 2);
  assert.equal(overview.json.couverture['1x2'], 2);
  assert.equal(overview.json.resultats_verifies, 1);
});

test('D1 normalisé : obsToRows, écritures idempotentes et suppression par jour', async () => {
  const db = new FakeD1Database({});
  const obs = {
    ...seedObservation(0),
    kickoffAt: '2026-12-20T20:00:00.000Z',
    snapshots: [
      { at: '2026-12-20T18:00:00.000Z', phase: 'opening', market: '1x2', side: '1', probPct: 50 },
      { at: '2026-12-20T19:00:00.000Z', phase: 'close', market: '1x2', side: '1', probPct: 55 },
    ],
  };
  const rows = obsToRows(obs);
  assert.equal(rows.match[4], 'ENGLAND: Premier League');
  assert.equal(rows.match[5], 'ENGLAND', 'zone = préfixe avant :');
  assert.equal(rows.sides.length, 14);
  assert.equal(rows.snapshots.length, 2);

  await writeNormalizedObs(db, [obs]);
  assert.equal(db.matches.size, 1);
  assert.equal(db.sides.size, 14);
  assert.equal(db.snapshots.size, 2);

  // Réécriture de la même observation : upserts + INSERT OR IGNORE, rien ne se dédouble.
  await writeNormalizedObs(db, [obs]);
  assert.equal(db.matches.size, 1);
  assert.equal(db.sides.size, 14);
  assert.equal(db.snapshots.size, 2);

  await deleteNormalizedDay(db, rows.match[1]);
  assert.equal(db.matches.size, 0);
  assert.equal(db.sides.size, 0);
  assert.equal(db.snapshots.size, 0);
});
