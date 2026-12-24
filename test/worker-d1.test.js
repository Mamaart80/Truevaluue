import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import { createWorkerApp } from '../worker/index.js';
import { D1BlobStore, MiniSettings, dayKeyOf } from '../worker/store.js';
import { obsToRows, writeNormalizedObs, deleteNormalizedDay } from '../worker/d1-normalized.js';
import { overviewFromD1, matchesFromD1, movementsFromD1, fetchLightObservations } from '../worker/d1-reads.js';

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

// --- Lectures SQL sur vrai SQLite en mémoire (schémas réels appliqués) ---

function sqliteD1() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(fs.readFileSync(new URL('../worker/d1-schema.sql', import.meta.url), 'utf8'));
  raw.exec(fs.readFileSync(new URL('../worker/d1-normalized-schema.sql', import.meta.url), 'utf8'));
  raw.exec(fs.readFileSync(new URL('../worker/d1-normalized-schema-v2.sql', import.meta.url), 'utf8'));
  const shim = {
    prepare(sql) {
      const stmt = raw.prepare(sql);
      const bound = {
        params: [],
        bind(...p) { this.params = p; return this; },
        async all() { return { results: stmt.all(...this.params) }; },
        async first() { return stmt.get(...this.params) ?? null; },
        async run() { const r = stmt.run(...this.params); return { success: true, meta: { changes: Number(r.changes) } }; },
      };
      return bound;
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
  return shim;
}

function matchObs(fixtureId, { date, league = 'Ligue A', hs = null, as = null, ht = null, code = '1 | Oui | 1 | G2', withHtMarket = true } = {}) {
  const side = (label, probPct, odds) => ({ label, probPct, odds: [odds], consensusOdds: odds, openingOdds: odds, recordedOdds: odds, rawPct: 100 / odds, oddsByBookmaker: { Book: odds } });
  return {
    fixtureId,
    date,
    kickoffAt: date.includes('T') ? date : null,
    league,
    home: 'Home', away: 'Away',
    results: { homeScore: hs, awayScore: as, homeHt: ht, awayHt: ht != null ? 0 : null, resultVerified: hs != null ? true : null },
    markets: {
      '1x2': [side('1', 60, 1.8), side('X', 25, 3.8), side('2', 15, 5)],
      ...(withHtMarket ? { 'half-time': [side('1', 45, 2.4), side('X', 30, 2.9), side('2', 25, 3.8)] } : {}),
    },
    signature: { code, complet: true, coherent: true, flags: { ft: false, btts: false, ht: false, goals: false }, version: 'lab-v2:test' },
    intensity: 'moderee',
    concordance: { convergences: 1, neutrals: 1, contradictions: 0, unavailable: 1 },
    snapshots: [],
    source: 'flashscore',
    capturedAt: '2026-11-20T10:00:00.000Z',
    firstCapturedAt: '2026-11-20T10:00:00.000Z',
  };
}

const MATCH_NOW = Date.parse('2026-11-20T12:00:00.000Z');

async function seededMatchesDb() {
  const db = sqliteD1();
  const obs = [
    matchObs('A', { date: '2026-11-18T20:00:00.000Z', hs: 2, as: 0, ht: 1 }),
    matchObs('B', { date: '2026-11-19', hs: 0, as: 2, ht: 0, code: '1 | Non | 1 | G2' }),
    matchObs('C', { date: '2026-11-20T20:00:00.000Z', league: 'Ligue B', code: '2 | Oui | 2 | G3' }),
    matchObs('D', { date: '2026-11-17T18:00:00.000Z', league: 'Ligue B', hs: 0, as: 0, ht: null, code: '1 | Oui | 2 | G1' }),
    matchObs('E', { date: '2026-11-16T18:00:00.000Z', league: 'Ligue B', hs: 3, as: 1, ht: 1, code: '1 | Oui | 1 | G2' }),
  ];
  await writeNormalizedObs(db, obs);
  return db;
}

test('matchesFromD1 : comptes, phases, filtres et pagination sur SQLite réel', async () => {
  const db = await seededMatchesDb();
  const q = (params) => new URLSearchParams(params);

  const all = await matchesFromD1(db, q({}), { delayed: false, now: MATCH_NOW });
  assert.equal(all.total, 5);
  assert.deepEqual(all.counts.total, 5);
  assert.equal(all.counts.up, 1, 'C à venir');
  assert.equal(all.counts.past, 4);
  assert.equal(all.counts.evaluable, 4, 'scores présents : A, B, D, E');
  assert.equal(all.counts.hits, 2, 'A (2-0) et E (3-1), favori 1');
  assert.ok(all.counts.brier != null);
  assert.deepEqual(all.dates, ['2026-11-20', '2026-11-19', '2026-11-18', '2026-11-17', '2026-11-16']);
  assert.deepEqual(all.leagues, ['Ligue A', 'Ligue B']);
  assert.equal(all.matchs[0].fixtureId, 'C', 'tri date-desc par défaut');
  assert.equal(all.matchs[0].favori.label, '1');

  const past = await matchesFromD1(db, q({ when: 'past' }), { delayed: false, now: MATCH_NOW });
  assert.equal(past.total, 4);
  const ligueB = await matchesFromD1(db, q({ league: 'Ligue B' }), { delayed: false, now: MATCH_NOW });
  assert.equal(ligueB.total, 3);
  const sig = await matchesFromD1(db, q({ signature: '1 | Oui | * | G2' }), { delayed: false, now: MATCH_NOW });
  assert.deepEqual(sig.matchs.map((m) => m.fixtureId).sort(), ['A', 'E'], 'filtre signature positionnel via colonnes générées');
  const htMarket = await matchesFromD1(db, q({ market: 'half-time' }), { delayed: false, now: MATCH_NOW });
  assert.equal(htMarket.total, 4, 'D exclu (score présent, mi-temps manquante), C à venir inclus');
  assert.ok(!htMarket.matchs.some((m) => m.fixtureId === 'D'));
  assert.equal(htMarket.matchs.find((m) => m.fixtureId === 'C')?.favoriMarche?.label, '1');
  const page2 = await matchesFromD1(db, q({ tri: 'date-asc', limit: '2', offset: '1' }), { delayed: false, now: MATCH_NOW });
  assert.deepEqual(page2.matchs.map((m) => m.fixtureId), ['D', 'A']);
  const retardee = await matchesFromD1(db, q({}), { delayed: true, now: MATCH_NOW });
  assert.equal(retardee.total, 2, 'D (17/11 18:00) et E (16/11) sont à plus de 48 h au 20/11 12:00');

  const sourceAutre = await matchesFromD1(db, q({ source: 'historique' }), { delayed: false, now: MATCH_NOW });
  assert.equal(sourceAutre, null, 'source non flashscore : repli blob');
});

test('movementsFromD1 : détail toutes issues, liste filtrée par code, repli sans filtre', async () => {
  const db = sqliteD1();
  const snap = (side, phase, at, probPct) => ({ at, phase, market: '1x2', side, probPct });
  const obsA = {
    ...matchObs('A', { date: '2026-11-20T20:00:00.000Z', code: '1 | Oui | 1 | G2' }),
    snapshots: [
      snap('1', 'opening', '2026-11-20T10:00:00.000Z', 50), snap('1', 'close', '2026-11-20T11:00:00.000Z', 60),
      snap('X', 'opening', '2026-11-20T10:00:00.000Z', 25), snap('X', 'close', '2026-11-20T11:00:00.000Z', 24),
      snap('2', 'opening', '2026-11-20T10:00:00.000Z', 20), snap('2', 'close', '2026-11-20T11:00:00.000Z', 16),
    ],
  };
  const obsB = {
    ...matchObs('B', { date: '2026-11-20T18:00:00.000Z', code: '2 | Non | 2 | G1' }),
    snapshots: [snap('1', 'opening', '2026-11-20T10:00:00.000Z', 40), snap('1', 'close', '2026-11-20T11:00:00.000Z', 70)],
  };
  await writeNormalizedObs(db, [obsA, obsB]);

  const detail = await movementsFromD1(db, new URLSearchParams({ fixtureId: 'A', vue: 'detail' }), { delayed: false, now: MATCH_NOW });
  assert.equal(detail.total, 3);
  assert.deepEqual(detail.items.map((i) => i.side), ['1', '2', 'X']);
  assert.equal(detail.items[0].state, 'hausse_forte');
  assert.equal(detail.items[0].points.length, 2);
  assert.equal(detail.items[0].delaiAvantCoupEnvoiH, 9, 'coup d’envoi 20:00, dernier relevé 11:00');

  const liste = await movementsFromD1(db, new URLSearchParams({ code: '1 | Oui | * | G2' }), { delayed: false, now: MATCH_NOW });
  assert.equal(liste.total, 1, 'un match × marché après déduplication, B hors masque');
  assert.equal(liste.items[0].fixtureId, 'A');
  assert.equal(liste.items[0].deltaPp, 10);
  assert.deepEqual(liste.items[0].points, [], 'mode liste : points omis (agrégats)');

  const sansFiltre = await movementsFromD1(db, new URLSearchParams({ limit: '5' }), { delayed: false, now: MATCH_NOW });
  assert.equal(sansFiltre, null, 'liste sans filtre : repli blob (scan évité)');
});

test('Worker D1 : configurations, performance, patterns et détecteur servis par SQL', async () => {
  const db = sqliteD1();
  const obs = Array.from({ length: 40 }, (_, i) => matchObs(`H${i}`, {
    date: '2026-11-20T20:00:00.000Z',
    hs: i < 38 ? 2 : 0,
    as: i < 38 ? 0 : 2,
    ht: 1,
  }));
  await writeNormalizedObs(db, obs);
  const app = createWorkerApp({
    env: { ...ENV, LAB_DB: db },
    fetchImpl: async () => { throw new Error('réseau interdit en test'); },
  });

  const cfgRes = await call(app, '/api/lab/v2/configurations?minN=1&parts=configurations&view=app');
  assert.equal(cfgRes.status, 200);
  const entry = cfgRes.json.configurations.find((c) => c.code === '1 | Oui | 1 | G2');
  assert.ok(entry, 'configuration reconstruite depuis SQL');
  assert.equal(entry.marches['1x2'].n, 40);

  const perfRes = await call(app, '/api/lab/v2/performance?view=app');
  assert.equal(perfRes.status, 200);
  assert.equal(perfRes.json.par_marche['1x2'].n, 40);

  const patRes = await call(app, '/api/lab/v2/patterns');
  assert.equal(patRes.status, 200);
  assert.equal(typeof patRes.json.testsExplored, 'number');

  const detRes = await call(app, '/api/lab/v2/detector');
  assert.equal(detRes.status, 200);
  const band = detRes.json.candidats.find((c) => c.famille === 'cfg-band' && c.bande === 'F2');
  assert.ok(band, 'candidat détecteur reconstruit depuis SQL');
  assert.equal(band.n, 40);
  assert.ok(Math.abs(band.roiValidationPct - 57.5) < 0.15, `roiVal=${band.roiValidationPct}`);
});

test('fetchLightObservations : snapshots tous marchés réduits (ouverture, pré-coup d’envoi, dernier)', async () => {
  const db = sqliteD1();
  const snap = (market, side, phase, at, probPct) => ({ at, phase, market, side, probPct });
  const base = matchObs('S1', { date: '2026-11-20T20:00:00.000Z', hs: 2, as: 0, ht: 1 });
  const obsS = {
    ...base,
    snapshots: [
      snap('1x2', '1', 'opening', '2026-11-20T10:00:00.000Z', 55),
      snap('1x2', '1', 'mid', '2026-11-20T12:00:00.000Z', 57),
      snap('1x2', '1', 'close', '2026-11-20T21:00:00.000Z', 60),
      snap('1x2', '1', 'close', '2026-11-20T15:00:00.000Z', 58),
      snap('btts', 'Oui', 'opening', '2026-11-20T10:00:00.000Z', 50),
      snap('btts', 'Oui', 'close', '2026-11-20T18:00:00.000Z', 56),
    ],
  };
  await writeNormalizedObs(db, [obsS]);
  const light = await fetchLightObservations(db, { delayed: false, now: MATCH_NOW, withAllSnapshots: true });
  const got = light.find((o) => o.fixtureId === 'S1');
  assert.ok(got, 'observation reconstruite');
  const pts1x2 = got.snapshots.filter((s) => s.market === '1x2' && s.side === '1').map((s) => s.probPct);
  assert.deepEqual(pts1x2, [55, 58, 60], 'ouverture, dernier pré-coup d’envoi (15:00→58), dernier relevé post-coup d’envoi');
  const ptsBtts = got.snapshots.filter((s) => s.market === 'btts').map((s) => s.probPct);
  assert.deepEqual(ptsBtts, [50, 56], 'les autres marchés sont chargés aussi');
  const lightDet = await fetchLightObservations(db, { delayed: false, now: MATCH_NOW, withSnapshots: true });
  const det = lightDet.find((o) => o.fixtureId === 'S1');
  assert.ok(det.snapshots.every((s) => s.market === '1x2'), 'withSnapshots reste limité au 1X2 (détecteur)');
  assert.equal(det.snapshots.length, 4, 'points bruts 1X2 inchangés pour le détecteur');
});

test('Worker D1 : /odds servi par SQL (cotes + mouvement → résultat)', async () => {
  const db = sqliteD1();
  const snap = (market, side, phase, at, probPct) => ({ at, phase, market, side, probPct });
  const obsS = {
    ...matchObs('S1', { date: '2026-11-20T20:00:00.000Z', hs: 2, as: 0, ht: 1 }),
    snapshots: [
      snap('1x2', '1', 'opening', '2026-11-20T10:00:00.000Z', 55),
      snap('1x2', '1', 'close', '2026-11-20T12:00:00.000Z', 60),
    ],
  };
  await writeNormalizedObs(db, [obsS]);
  const app = createWorkerApp({
    env: { ...ENV, LAB_DB: db },
    fetchImpl: async () => { throw new Error('réseau interdit en test'); },
  });
  const res = await call(app, '/api/lab/v2/odds');
  assert.equal(res.status, 200);
  assert.equal(res.json.cotes.par_marche['1x2'].n, 1);
  assert.equal(res.json.cotes.par_marche['1x2'].mouvement_moyen_pp, 5);
  const mr = res.json.mouvements_resultat.par_marche['1x2'];
  assert.ok(mr, 'mouvement → résultat présent');
  assert.equal(mr.tous_releves.hausse_forte.taux, 100);
  assert.equal(mr.avant_coup_envoi.hausse_forte.taux, 100);
  assert.equal(mr.tous_releves.hausse_forte.exemples[0].fixtureId, 'S1');
});

test('Worker D1 : /matches servi par SQL quand les tables sont alimentées', async () => {
  const db = await seededMatchesDb();
  const app = createWorkerApp({
    env: { ...ENV, LAB_DB: db },
    fetchImpl: async () => { throw new Error('réseau interdit en test'); },
  });
  const res = await call(app, '/api/lab/v2/matches?league=Ligue%20B&limit=2');
  assert.equal(res.status, 200);
  assert.equal(res.json.total, 3);
  assert.equal(res.json.matchs.length, 2);
  assert.equal(res.json.matchs[0].fixtureId, 'C');
});
