import assert from 'node:assert/strict';
import test from 'node:test';

import { cfgFromEnv, createWorkerApp } from '../worker/index.js';
import { computeDayCounters, persistLab, runCollectTick } from '../worker/collect.js';
import { MemoryBlobStore, MiniSettings, SupabaseBlobStore, dayKeyOf } from '../worker/store.js';
import { signSessionToken } from '../src/auth.js';

const ENV = {
  ADMIN_PASSCODE: 'admin-pass-test',
  SESSION_SECRET: 'test-session-secret-0123456789',
  CRON_SECRET: 'cron-secret-test',
  TELEGRAM_BOT_TOKEN: 'token-test',
  TELEGRAM_WEBHOOK_SECRET: 'wh-secret-test',
  PUBLIC_BASE_URL: 'https://worker.example.test',
};
process.env.SESSION_SECRET = ENV.SESSION_SECRET;

const dayStr = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

function seedSide(label, probPct, odds) {
  return { label, probPct, odds: [odds], consensusOdds: odds, openingOdds: odds, recordedOdds: odds, rawPct: probPct, oddsByBookmaker: { Book: odds } };
}

function seedObservation(index, overrides = {}) {
  const played = index === 0;
  return {
    fixtureId: `SEED${index}`,
    date: played ? dayStr(-1) : dayStr(0),
    league: 'ENGLAND: Premier League',
    home: 'Alpha',
    away: 'Beta',
    results: played
      ? { homeScore: 2, awayScore: 1, homeHt: 1, awayHt: 0, resultVerified: true }
      : { homeScore: null, awayScore: null, homeHt: null, awayHt: null, resultVerified: null },
    markets: {
      '1x2': [seedSide('1', 55, 1.8), seedSide('X', 25, 3.9), seedSide('2', 20, 4.8)],
      btts: [seedSide('Oui', 60, 1.7), seedSide('Non', 40, 2.1)],
      'half-time': [seedSide('1', 40, 2.4), seedSide('X', 35, 2.2), seedSide('2', 25, 3.4)],
      'over-under-1-5': [seedSide('Over', 70, 1.4), seedSide('Under', 30, 2.9)],
      'over-under-2-5': [seedSide('Under', 55, 1.85), seedSide('Over', 45, 1.95)],
      'over-under-3-5': [seedSide('Under', 75, 1.5), seedSide('Over', 25, 2.6)],
    },
    signature: {
      code: '1 | Oui | 1 | G2',
      complet: true,
      coherent: true,
      flags: { ft: false, btts: false, ht: false, goals: false },
      version: 'lab-v2:test',
    },
    intensity: 'forte',
    concordance: { convergences: 3, neutrals: 1, contradictions: 0, unavailable: 2 },
    snapshots: [],
    source: 'flashscore',
    capturedAt: new Date().toISOString(),
    firstCapturedAt: new Date().toISOString(),
    ...overrides,
  };
}

function defaultSeed(extraMeta = {}) {
  return {
    'lab-observations.json': [seedObservation(0), seedObservation(1)],
    'lab-meta.json': { collectedAt: new Date().toISOString(), collectedDays: [dayStr(-1)], workerTick: 0, ...extraMeta },
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
  };
}

function dailyReport(date) {
  const side = (label, odds) => ({
    label, odds: [odds], consensusOdds: odds, openingOdds: odds, bookmaker: 'Book', oddsByBookmaker: { Book: odds },
  });
  return {
    date,
    calls: 4,
    total: 1,
    offset: 0,
    nextOffset: 1,
    complete: true,
    events: 1,
    noOdds: 0,
    skipped: 0,
    warnings: [],
    blocked: false,
    fixtureData: [{ id: 'FX1', date: `${date}T20:00:00.000Z`, league: 'ENGLAND: Premier League', home: 'Gamma', away: 'Delta' }],
    resultData: [{ id: 'FX1', date: `${date}T20:00:00.000Z`, homeScore: 3, awayScore: 1, homeHt: 2, awayHt: 0, scoreVerified: true }],
    oddsData: [{
      fixtureId: 'FX1',
      league: 'ENGLAND: Premier League',
      updatedAt: `${date}T12:00:00.000Z`,
      markets: {
        '1x2': [side('1', 1.8), side('X', 3.8), side('2', 4.5)],
        btts: [side('Oui', 1.9), side('Non', 1.95)],
        'half-time': [side('1', 2.4), side('X', 2.2), side('2', 3.4)],
        'over-under-1-5': [side('Over', 1.35), side('Under', 3.1)],
        'over-under-2-5': [side('Under', 1.85), side('Over', 1.95)],
        'over-under-3-5': [side('Under', 1.5), side('Over', 2.6)],
      },
    }],
  };
}

function fakeClient() {
  const calls = { collectDaily: [], collectResults: [] };
  return {
    enabled: true,
    calls,
    status: () => ({ nom: 'flashscore', active: true, blocked: false, blockedUntil: null, lastStatus: 200, calls: 3 }),
    blocked: () => false,
    async collectDaily(date, opts) {
      calls.collectDaily.push({ date, opts });
      return dailyReport(date);
    },
    async collectResults(date) {
      calls.collectResults.push(date);
      return {
        resultData: [{ id: 'FX9', date: `${date}T20:00:00.000Z`, homeScore: 3, awayScore: 1, homeHt: 2, awayHt: 0, scoreVerified: true }],
        calls: 1,
        blocked: false,
      };
    },
  };
}

function makeApp({ seed, client, env } = {}) {
  const store = new MemoryBlobStore(seed ?? defaultSeed());
  const fake = client ?? fakeClient();
  const app = createWorkerApp({
    env: { ...ENV, ...env },
    store,
    fetchImpl: async () => { throw new Error('réseau interdit en test'); },
    createFlashscoreClientImpl: () => fake,
  });
  return { app, store, client: fake };
}

async function call(app, path, { method = 'GET', token, body, headers = {} } = {}) {
  const req = new Request(`https://worker.example.test${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ctx = { waits: [], waitUntil(p) { this.waits.push(p); } };
  const res = await app.fetch(req, ctx);
  await Promise.allSettled(ctx.waits);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* réponse non-JSON */ }
  return { status: res.status, headers: res.headers, json, text };
}

async function adminToken(app) {
  const res = await call(app, '/api/auth/admin/login', { method: 'POST', body: { passcode: ENV.ADMIN_PASSCODE } });
  assert.equal(res.status, 200);
  return res.json.token;
}

test('worker cfgFromEnv : défauts et bornes du tier gratuit', () => {
  const cfg = cfgFromEnv({ WORKER_BATCH_SIZE: '999', FLASHSCORE_DELAY_MS: '50' });
  assert.equal(cfg.workerBatchSize, 20);
  assert.equal(cfg.flashscoreDelayMs, 200);
  assert.equal(cfg.paymentsEnabled, false);
  assert.equal(cfg.adminPasscode, null);
  assert.equal(cfg.historiqueEnabled, false);
});

test('worker santé : health répond sans magasin, ready signale le stockage inactif', async () => {
  const { app } = makeApp();
  const health = await call(app, '/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.json.sources, ['observatoire']);

  const ready = await call(app, '/api/ready');
  assert.equal(ready.status, 503);
  assert.ok(ready.json.problems.some((p) => p.includes('stockage Supabase inactif')));
});

test('worker lecture : overview masque la source au public, détail pour admin', async () => {
  const { app } = makeApp();
  const pub = await call(app, '/api/observatoire/overview');
  assert.equal(pub.status, 200);
  assert.equal(pub.json.observations, 2);
  assert.equal(pub.json.signatures_completes, 2);
  assert.deepEqual(pub.json.source, { active: true, blocked: false });

  const token = await adminToken(app);
  const adm = await call(app, '/api/observatoire/overview', { token });
  assert.equal(adm.json.source.nom, 'flashscore');
});

test('worker lecture : matchs paginés avec source masquée', async () => {
  const { app } = makeApp();
  const first = await call(app, '/api/observatoire/matches?limit=1&offset=0');
  assert.equal(first.status, 200);
  assert.equal(first.json.total, 2);
  assert.equal(first.json.matchs.length, 1);
  assert.equal(first.json.matchs[0].source, 'observatoire');
  assert.equal(first.json.source, 'observatoire');

  const second = await call(app, '/api/observatoire/matches?limit=1&offset=1');
  assert.equal(second.json.matchs.length, 1);
  assert.notEqual(second.json.matchs[0].fixtureId, first.json.matchs[0].fixtureId);
});

test('worker lecture : configurations, performance et patterns exposent les agrégats', async () => {
  const { app } = makeApp();
  const conf = await call(app, '/api/observatoire/configurations');
  assert.equal(conf.status, 200);
  assert.ok(conf.json.configurations.length >= 1);
  assert.ok(Array.isArray(conf.json.marges));
  assert.ok(Array.isArray(conf.json.catalogue) && conf.json.catalogue.length >= 1);

  const perf = await call(app, '/api/observatoire/performance');
  assert.equal(perf.status, 200);
  assert.ok(perf.json.par_marche['1x2']);

  // Vue app : projection des champs lus, sans les analytiques non lus.
  const leanConf = await call(app, '/api/observatoire/configurations?parts=configurations&view=app');
  assert.equal(leanConf.status, 200);
  assert.ok(leanConf.json.configurations.length >= 1);
  assert.equal(leanConf.json.marges.length, 0);
  const leanEntry = leanConf.json.configurations[0];
  assert.equal(leanEntry.marches['1x2'].roi_indicatif.avertissement, undefined);
  assert.equal(leanEntry.marches['1x2'].calibration, undefined);
  assert.equal(leanEntry.marches['1x2'].intensity, undefined);
  assert.equal(leanEntry.statut, undefined);
  assert.equal(leanEntry.roi_par_marche, undefined);
  assert.ok(leanEntry.marches['1x2'].taux != null);

  const leanMarges = await call(app, '/api/observatoire/configurations?parts=marges&view=app');
  assert.equal(leanMarges.status, 200);
  assert.equal(leanMarges.json.configurations.length, 0);
  assert.ok(leanMarges.json.marges.length >= 1);
  assert.ok(leanMarges.json.marges.some((m) => m.blocsConnus === 3));

  const leanPerf = await call(app, '/api/observatoire/performance?view=app');
  assert.equal(leanPerf.status, 200);
  assert.ok(leanPerf.json.par_marche['1x2'].roi_indicatif);
  assert.equal(leanPerf.json.par_marche['1x2'].roi_indicatif.avertissement, undefined);
  assert.equal(leanPerf.json.par_marche['1x2'].calibration, undefined);
  assert.ok(leanPerf.json.avertissement.includes('ROI indicatif'));

  const patterns = await call(app, '/api/observatoire/patterns');
  assert.equal(patterns.status, 200);
  assert.equal(typeof patterns.json.testsExplored, 'number');

  const detector = await call(app, '/api/observatoire/detector');
  assert.equal(detector.status, 200);
  assert.ok(Array.isArray(detector.json.candidats));
  assert.equal(typeof detector.json.testsExplored, 'number');
});

test('worker anciennes routes Écarts : 410 avec en-tête successor-version', async () => {
  const { app } = makeApp();
  const res = await call(app, '/api/v2/ecarts');
  assert.equal(res.status, 410);
  assert.match(res.json.error, /abandonnée/);
  assert.match(res.headers.get('link') || '', /successor-version/);
});

test('worker auth : mauvais code refusé, claim fermé quand le code env existe', async () => {
  const { app } = makeApp();
  const bad = await call(app, '/api/auth/admin/login', { method: 'POST', body: { passcode: 'mauvais-code' } });
  assert.equal(bad.status, 401);

  const claim = await call(app, '/api/auth/admin/claim', { method: 'POST', body: { passcode: 'nouveau-code-test' } });
  assert.equal(claim.status, 409);
});

test('worker auth : claim unique sans code env, puis login par le hash créé', async () => {
  const { app } = makeApp({ env: { ADMIN_PASSCODE: undefined } });
  const claim = await call(app, '/api/auth/admin/claim', { method: 'POST', body: { passcode: 'claim-pass-123' } });
  assert.equal(claim.status, 201);
  assert.ok(claim.json.token);

  const again = await call(app, '/api/auth/admin/claim', { method: 'POST', body: { passcode: 'autre-code-456' } });
  assert.equal(again.status, 409);

  const login = await call(app, '/api/auth/admin/login', { method: 'POST', body: { passcode: 'claim-pass-123' } });
  assert.equal(login.status, 200);
  assert.equal(login.json.auth.is_admin, true);
});

test('worker cron : secret invalide refusé, secret valide exécute un micro-lot persistant', async () => {
  const { app, store, client } = makeApp();
  const denied = await call(app, '/api/cron/sync', {
    method: 'POST', body: {}, headers: { 'x-cron-secret': 'mauvais' },
  });
  assert.equal(denied.status, 401);

  const ok = await call(app, '/api/cron/sync', {
    method: 'POST', body: {}, headers: { 'x-cron-secret': ENV.CRON_SECRET },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.lab.kind, 'odds');
  assert.equal(client.calls.collectDaily.length, 1);

  const metaAfter = store.getJson('lab-meta.json', {});
  assert.ok(metaAfter.dayIndex, 'index des jours cree par la migration au premier tick');
  const allPersisted = Object.keys(metaAfter.dayIndex).flatMap((d) => store.getJson(`lab-day-${d}.json`, []));
  assert.equal(allPersisted.length, 3);
  assert.ok(allPersisted.some((o) => o.fixtureId === 'FX1'));
  assert.equal(metaAfter.workerTick >= 1, true);
});

test('worker collecte manuelle : admin seul, date forcée honorée', async () => {
  const { app, client } = makeApp();
  const date = dayStr(-2);
  const anon = await call(app, '/api/lab/v2/collect', { method: 'POST', body: { date } });
  assert.equal(anon.status, 401);

  const token = await adminToken(app);
  const res = await call(app, '/api/lab/v2/collect', { method: 'POST', token, body: { date } });
  assert.equal(res.status, 200);
  assert.equal(res.json.date, date);
  assert.equal(client.calls.collectDaily.at(-1).date, date);
});

test('collect tick : lot de cotes persistant, puis branche résultats au 5e tick', async () => {
  const { optionsWith: withOpts } = await import('../src/observatoire.js');
  const labOptions = withOpts({});
  const store = new MemoryBlobStore({});
  const labStore = { observations: [], meta: { workerTick: 0 } };
  const client = fakeClient();
  const date = dayStr(0);

  const tick1 = await runCollectTick({ client, store, labStore, labOptions, forcedDate: date });
  assert.equal(tick1.kind, 'odds');
  assert.equal(tick1.observations, 1);
  assert.equal(labStore.observations.length, 1);
  assert.equal(labStore.observations[0].results.homeScore, 3);
  assert.equal(store.getJson('lab-observations.json', []).length, 1);

  // État sans score, compteur au bord du tick résultats (4 -> 5).
  labStore.observations = [{
    ...seedObservation(0, { fixtureId: 'FX9', results: { homeScore: null, awayScore: null, homeHt: null, awayHt: null, resultVerified: null } }),
  }];
  labStore.meta = { ...labStore.meta, workerTick: 4 };
  const tick5 = await runCollectTick({ client, store, labStore, labOptions });
  assert.equal(tick5.kind, 'results');
  assert.equal(tick5.updated, 1);
  assert.equal(labStore.observations[0].results.homeScore, 3);
});

test('collect tick résultats : la date la plus récente d’abord (mode jours)', async () => {
  const { optionsWith: withOpts } = await import('../src/observatoire.js');
  const labOptions = withOpts({});
  const store = new MemoryBlobStore({});
  const today = dayStr(0);
  const yesterday = dayStr(-1);
  const labStore = {
    observations: [],
    meta: { workerTick: 4, dayIndex: { [yesterday]: { up: 2 }, [today]: { up: 1 } } },
  };
  const client = fakeClient();
  const tick = await runCollectTick({
    client, store, labStore, labOptions, daysMode: true, loadDay: async () => [],
  });
  assert.equal(tick.kind, 'results');
  assert.equal(tick.date, today, 'aujourd’hui avant hier malgré le retard accumulé');
  assert.deepEqual(client.calls.collectResults, [today]);
});

test('computeDayCounters : up/past par horaire de coup d’envoi (grâce 3 h)', () => {
  const now = Date.parse('2026-12-15T18:00:00.000Z');
  const list = [
    { date: '2026-12-15T20:00:00.000Z', league: 'L', results: {}, markets: {}, signature: { complet: true } },
    { date: '2026-12-15T10:00:00.000Z', league: 'L', results: {}, markets: {}, signature: { complet: true } },
    {
      date: '2026-12-15T12:00:00.000Z', league: 'L',
      results: { homeScore: 1, awayScore: 0, resultVerified: true },
      markets: { '1x2': [{ label: '1', probPct: 60 }] }, signature: { complet: true },
    },
  ];
  const c = computeDayCounters(list, now);
  assert.equal(c.up, 1, 'coup d’envoi futur : à venir');
  assert.equal(c.past, 2, 'passé de plus de 3 h sans score + score présent : passés');
  assert.equal(c.scorelessPast, 1, 'seul le passé sans score compte (pas le futur ni le scoré)');
  assert.equal(c.evaluable, 1);
});

test('collect tick résultats : anti-famine entre dates candidates', async () => {
  const { optionsWith: withOpts } = await import('../src/observatoire.js');
  const labOptions = withOpts({});
  const store = new MemoryBlobStore({});
  const today = dayStr(0);
  const yesterday = dayStr(-1);
  const labStore = {
    observations: [],
    meta: {
      workerTick: 4,
      dayIndex: { [yesterday]: { up: 1 }, [today]: { up: 1 } },
      resultsAttempts: { [today]: new Date().toISOString() },
    },
  };
  const client = fakeClient();
  const tick = await runCollectTick({
    client, store, labStore, labOptions, daysMode: true, loadDay: async () => [],
  });
  assert.equal(tick.kind, 'results');
  assert.equal(tick.date, yesterday, 'aujourd’hui vient d’être tenté : c’est hier qui passe');
  assert.deepEqual(client.calls.collectResults, [yesterday]);
  assert.ok(labStore.meta.resultsAttempts[yesterday], 'tentative consignée pour la rotation suivante');
});

test('collect tick résultats : le feed du jour appliqué aussi à la tranche veille', async () => {
  const { optionsWith: withOpts } = await import('../src/observatoire.js');
  const labOptions = withOpts({});
  const store = new MemoryBlobStore({});
  const today = dayStr(0);
  const yesterday = dayStr(-1);
  const obsYesterday = {
    fixtureId: 'Y1', date: `${yesterday}T20:45:00.000Z`, league: 'L', home: 'A', away: 'B',
    results: { homeScore: null, awayScore: null, homeHt: null, awayHt: null, resultVerified: null },
    markets: {}, signature: { complet: true },
  };
  const labStore = {
    observations: [],
    // Veille déjà reclassée « passée » par les compteurs (up=0) et jour
    // courant absent de l'index : ni l'application inter-jours ni le
    // choix du candidat ne doivent dépendre de ces compteurs.
    meta: { workerTick: 4, dayIndex: { [yesterday]: { up: 0, past: 1 } } },
  };
  const client = {
    enabled: true,
    status: () => ({ nom: 'flashscore', active: true, blocked: false }),
    blocked: () => false,
    async collectResults() {
      return {
        resultData: [{ id: 'Y1', homeScore: 0, awayScore: 1, homeHt: null, awayHt: null, scoreVerified: true }],
        calls: 1, blocked: false,
      };
    },
    async collectDaily() { throw new Error('collecte cotes interdite dans ce test'); },
  };
  const tick = await runCollectTick({
    client, store, labStore, labOptions, daysMode: true,
    loadDay: async (d) => (d === yesterday ? [obsYesterday] : []),
  });
  assert.equal(tick.date, today, 'sans tentatives préalables, la plus récente d’abord');
  assert.equal(tick.updated, 1, 'un score appliqué (sur la tranche veille)');
  const persisted = store.getJson(dayKeyOf(yesterday), []);
  assert.equal(persisted[0].results.homeScore, 0);
  assert.equal(persisted[0].results.awayScore, 1);
  assert.equal(store.getJson('lab-meta.json').dayIndex[yesterday].past, 1, 'compteurs de la veille reclassés en passé');
});

test('collect tick résultats : une date up=0 avec scorelessPast reste candidate et se résorbe', async () => {
  const { optionsWith: withOpts } = await import('../src/observatoire.js');
  const labOptions = withOpts({});
  const store = new MemoryBlobStore({});
  const target = dayStr(-2);
  const today = dayStr(0);
  const scoreless = (id, hour) => ({
    fixtureId: id, date: `${target}T${hour}:00:00.000Z`, league: 'L', home: 'A', away: 'B',
    results: { homeScore: null, awayScore: null, homeHt: null, awayHt: null, resultVerified: null },
    markets: {}, signature: { complet: true },
  });
  const dayObs = [scoreless('S1', '15'), scoreless('S2', '18')];
  const labStore = {
    observations: [],
    meta: {
      workerTick: 4,
      dayIndex: {
        [target]: { n: 2, up: 0, past: 2, scorelessPast: 2 },
        [today]: { n: 1, up: 0, past: 1, scorelessPast: 0 },
        [dayStr(-1)]: { n: 0, up: 0, past: 0, scorelessPast: 0 },
        [dayStr(-3)]: { n: 0, up: 0, past: 0, scorelessPast: 0 },
      },
      resultsAttempts: { [today]: new Date().toISOString() },
    },
  };
  const client = {
    enabled: true,
    status: () => ({ nom: 'flashscore', active: true, blocked: false }),
    blocked: () => false,
    async collectResults(date) {
      assert.equal(date, target, 'la date passée sans score est choisie malgré up=0');
      return {
        resultData: [
          { id: 'S1', homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0, scoreVerified: true },
          { id: 'S2', homeScore: 1, awayScore: 1, homeHt: 0, awayHt: 1, scoreVerified: true },
        ],
        calls: 1, blocked: false,
      };
    },
    async collectDaily() { throw new Error('collecte cotes interdite dans ce test'); },
  };
  const tick = await runCollectTick({
    client, store, labStore, labOptions, daysMode: true,
    loadDay: async (d) => (d === target ? dayObs : []),
  });
  assert.equal(tick.kind, 'results');
  assert.equal(tick.date, target);
  assert.equal(tick.updated, 2, 'les deux scores appliqués');
  const persisted = store.getJson(dayKeyOf(target), []);
  assert.deepEqual(persisted.map((o) => o.results.homeScore), [2, 1]);
  const counters = store.getJson('lab-meta.json').dayIndex[target];
  assert.equal(counters.scorelessPast, 0, 'compteurs réécrits : plus aucun passé sans score');
  assert.equal(counters.past, 2);
});

test('collect tick résultats : scorelessPast hors fenêtre tenté au plus toutes les 6 h', async () => {
  const { optionsWith: withOpts } = await import('../src/observatoire.js');
  const labOptions = withOpts({});
  const old = dayStr(-10);
  const makeLab = (attemptAgoMs) => ({
    observations: [],
    meta: {
      workerTick: 4,
      // Toutes les dates de la fenêtre sont inéligibles (closes sans
      // scorelessPast) : seul le throttle sur la date ancienne décide.
      dayIndex: {
        [old]: { n: 1, up: 0, past: 1, scorelessPast: 1 },
        [dayStr(0)]: { n: 0, up: 0, past: 0, scorelessPast: 0 },
        [dayStr(-1)]: { n: 0, up: 0, past: 0, scorelessPast: 0 },
        [dayStr(-2)]: { n: 0, up: 0, past: 0, scorelessPast: 0 },
        [dayStr(-3)]: { n: 0, up: 0, past: 0, scorelessPast: 0 },
      },
      resultsAttempts: { [old]: new Date(Date.now() - attemptAgoMs).toISOString() },
    },
  });
  const makeClient = () => {
    const calls = [];
    return {
      calls,
      enabled: true,
      status: () => ({ nom: 'flashscore', active: true, blocked: false }),
      blocked: () => false,
      async collectResults(date) { calls.push(date); return { resultData: [], calls: 1, blocked: false }; },
      async collectDaily() { throw new Error('collecte cotes interdite dans ce test'); },
    };
  };
  // Tentative récente (< 6 h) : la date hors fenêtre n'est pas retentée.
  {
    const client = makeClient();
    const tick = await runCollectTick({
      client, store: new MemoryBlobStore({}), labStore: makeLab(3600_000), labOptions, daysMode: true, loadDay: async () => [],
    });
    assert.equal(tick.date, dayStr(0), 'throttle : pas de re-tentative hors fenêtre avant 6 h');
    assert.deepEqual(client.calls, [dayStr(0)]);
  }
  // Tentative ancienne (> 6 h) : la date hors fenêtre redevient candidate.
  {
    const client = makeClient();
    const tick = await runCollectTick({
      client, store: new MemoryBlobStore({}), labStore: makeLab(7 * 3600_000), labOptions, daysMode: true, loadDay: async () => [],
    });
    assert.equal(tick.date, old, 'après 6 h : la date sans score est de nouveau tentée');
    assert.deepEqual(client.calls, [old]);
  }
});

test('collect tick cotes : aujourd’hui entre dans la rotation même sans progression préalable', async () => {
  const { optionsWith: withOpts } = await import('../src/observatoire.js');
  const labOptions = withOpts({});
  const pastCollected = [dayStr(-3), dayStr(-2), dayStr(-1)];
  const makeLab = (workerTick, labProgress) => ({
    observations: [],
    meta: { workerTick, collectedDays: [...pastCollected], labProgress: labProgress || {}, dayIndex: {} },
  });

  // Tick pair, aucune progression pour aujourd’hui : aujourd’hui est choisi.
  {
    const store = new MemoryBlobStore({});
    const labStore = makeLab(7);
    const client = fakeClient();
    const tick = await runCollectTick({ client, store, labStore, labOptions, daysMode: true, loadDay: async () => [] });
    assert.equal(tick.kind, 'odds');
    assert.equal(tick.date, dayStr(0), 'tick pair sans progression : aujourd’hui');
  }
  // Tick impair, toujours aucune progression : une date future est choisie.
  {
    const store = new MemoryBlobStore({});
    const labStore = makeLab(8);
    const client = fakeClient();
    const tick = await runCollectTick({ client, store, labStore, labOptions, daysMode: true, loadDay: async () => [] });
    assert.equal(tick.kind, 'odds');
    assert.notEqual(tick.date, dayStr(0), 'tick impair sans progression : futur d’abord');
  }
  // Progression existante pour aujourd’hui : il est terminé en priorité, même tick impair.
  {
    const store = new MemoryBlobStore({});
    const labStore = makeLab(8, { [dayStr(0)]: { offset: 6, total: 20 } });
    const client = fakeClient();
    const tick = await runCollectTick({ client, store, labStore, labOptions, daysMode: true, loadDay: async () => [] });
    assert.equal(tick.date, dayStr(0), 'progression en cours : aujourd’hui d’abord');
  }
});

test('persistLab mode jours : un passage à vide conserve l’index d’un jour déjà compté', () => {
  const store = new MemoryBlobStore({});
  const today = dayStr(0);
  const labStore = {
    observations: [],
    meta: { dayIndex: { [today]: { n: 5, up: 5, past: 0 } } },
  };
  persistLab(store, labStore, {}, { daysMode: true, changedDay: today, dayObservations: [], retentionDays: 365 });
  assert.equal(labStore.meta.dayIndex[today].n, 5, 'entrée conservée malgré la slice vide');
  assert.equal(store.texts.has(dayKeyOf(today)), false, 'aucun fichier vide écrit');

  const fresh = { observations: [], meta: { dayIndex: {} } };
  persistLab(store, fresh, {}, { daysMode: true, changedDay: today, dayObservations: [], retentionDays: 365 });
  assert.equal(today in fresh.meta.dayIndex, false, 'jour inconnu à vide : toujours aucune entrée (comportement historique)');
});

test('worker cache : max-age=0 navigateur, s-maxage edge conservé sur les routes lourdes', async () => {
  const prevCaches = globalThis.caches;
  globalThis.caches = { default: { match: async () => null, put: async () => {} } };
  try {
    const { app } = makeApp();
    const res = await call(app, '/api/lab/v2/configurations?minN=1&parts=configurations&view=app');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=0, s-maxage=300');
  } finally {
    if (prevCaches === undefined) delete globalThis.caches;
    else globalThis.caches = prevCaches;
  }
});

test('worker alertes : activation Mini App seulement avec un chat connu (état seedé)', async () => {
  const alertsState = {
    subs: {
      42: {
        actif: false, chat_id: '999', lang: 'fr',
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        rules: { dailyCap: 10, quietHours: false, observatoire: true, onlyFollowedObservatoire: false, followedObservatoire: [] },
      },
    },
    sent: {}, daily: {},
  };
  const seed = defaultSeed();
  seed['store-meta.json'] = {
    settings: { telegram_alerts_state: JSON.stringify(alertsState) },
    subscriptions: {}, source_heartbeats: {},
  };
  const { app, store } = makeApp({ seed });

  const token42 = signSessionToken({ role: 'user', telegramUserId: '42', isPro: true });
  const token7 = signSessionToken({ role: 'user', telegramUserId: '7', isPro: true });

  const get = await call(app, '/api/v2/alertes', { token: token42 });
  assert.equal(get.status, 200);
  assert.equal(get.json.actif, false);
  assert.equal(get.json.chat_id_connu, true);

  const noChat = await call(app, '/api/v2/alertes', { method: 'POST', token: token7, body: { actif: true } });
  assert.equal(noChat.status, 409);

  const on = await call(app, '/api/v2/alertes', { method: 'POST', token: token42, body: { actif: true } });
  assert.equal(on.status, 200);
  assert.equal(on.json.actif, true);

  const persisted = JSON.parse(new MiniSettings(store).getSetting('telegram_alerts_state'));
  assert.equal(persisted.subs['42'].actif, true);
});

test('worker webhook : secret invalide refusé, message ordinaire ignoré sans paiement', async () => {
  const { app } = makeApp();
  const bad = await call(app, '/api/billing/telegram-webhook', {
    method: 'POST', body: { message: { text: 'bonjour' } }, headers: { 'x-telegram-bot-api-secret-token': 'mauvais' },
  });
  assert.equal(bad.status, 401);

  const ok = await call(app, '/api/billing/telegram-webhook', {
    method: 'POST',
    body: { message: { from: { id: 42 }, chat: { id: 999 }, text: 'bonjour' } },
    headers: { 'x-telegram-bot-api-secret-token': ENV.TELEGRAM_WEBHOOK_SECRET },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ignored, true);
});

test('SupabaseBlobStore : charge les seules clés du magasin, ne réenvoie que le modifié', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (options.method === 'POST') return { ok: true, status: 201, json: async () => null };
    return {
      ok: true,
      status: 200,
      json: async () => [
        { key: 'lab-meta.json', raw: '{"a":1}' },
        { key: 'historique-meta.json', raw: '{}' },
        { key: 'lab-observations.json', raw: '[]' },
      ],
    };
  };
  const store = new SupabaseBlobStore(
    { SUPABASE_URL: 'https://proj.supabase.co/', SUPABASE_SECRET_KEY: 'eyJtest' },
    fetchImpl,
  );
  const loaded = await store.load();
  assert.deepEqual(loaded.loaded.sort(), ['lab-meta.json', 'lab-observations.json']);
  assert.deepEqual(store.getJson('lab-meta.json', null), { a: 1 });
  assert.equal(calls[0].options.headers.apikey, 'eyJtest');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer eyJtest');

  store.setJson('lab-meta.json', { a: 1 });
  const clean = await store.flush();
  assert.deepEqual(clean.saved, []);

  store.setJson('lab-meta.json', { a: 2 });
  const dirty = await store.flush();
  assert.deepEqual(dirty.saved, ['lab-meta.json']);
  const post = calls.at(-1);
  assert.equal(post.options.method, 'POST');
  const body = JSON.parse(post.options.body);
  assert.equal(body.key, 'lab-meta.json');
  assert.deepEqual(body.value, { a: 2 });
  assert.equal(body.raw, '{"a":2}');
});

test('MiniSettings : claim unique et abonnement actif/expiré (grâce 3 j incluse)', () => {
  const store = new MemoryBlobStore({});
  const settings = new MiniSettings(store);
  assert.equal(settings.claimSettingOnce('k', 'v1'), true);
  assert.equal(settings.claimSettingOnce('k', 'v2'), false);
  assert.equal(settings.getSetting('k'), 'v1');

  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 86_400_000).toISOString();
  const pastGrace = new Date(Date.now() - 4 * 86_400_000).toISOString();
  assert.equal(settings.upsertSubscription({ telegramUserId: '42', expiresAt: future }).active, true);
  assert.equal(settings.upsertSubscription({ telegramUserId: '42', expiresAt: past }).active, true, 'expiré hier : période de grâce');
  assert.equal(settings.upsertSubscription({ telegramUserId: '42', expiresAt: pastGrace }).active, false, 'expiré depuis 4 j : au-delà de la grâce');
  assert.equal(settings.getSubscription('inconnu'), null);
});

test('worker pages légales, fichiers de découverte et 404 API', async () => {
  const { app } = makeApp();
  const about = await call(app, '/about');
  assert.equal(about.status, 200);
  assert.match(about.text, /Truevalue/);
  assert.match(about.headers.get('content-type') || '', /text\/html/);

  const llms = await call(app, '/llms.txt');
  assert.equal(llms.status, 200);
  assert.match(llms.text, /Truevalue/);

  const unknownApi = await call(app, '/api/introuvable');
  assert.equal(unknownApi.status, 404);
  assert.equal(unknownApi.json.ok, false);

  const unknownPage = await call(app, '/page-introuvable');
  assert.equal(unknownPage.status, 404);
});

test('worker chargement paresseux : les routes auth ne parsent pas les observations, le Lab oui', async () => {
  const { app, store } = makeApp();
  assert.equal(store.parsed.has('lab-observations.json'), false);

  const status = await call(app, '/api/auth/status');
  assert.equal(status.status, 200);
  assert.equal(store.parsed.has('lab-observations.json'), false);

  const overview = await call(app, '/api/observatoire/overview');
  assert.equal(overview.status, 200);
  assert.equal(store.parsed.has('lab-observations.json'), true);
});

test('SupabaseBlobStore : le fetch global par defaut passe par le wrapper (contexte Workers)', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => [{ key: 'lab-meta.json', raw: '{"a":1}' }],
    };
  };
  try {
    const store = new SupabaseBlobStore(
      { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'eyJtest' },
    );
    const loaded = await store.load();
    assert.deepEqual(loaded.loaded, ['lab-meta.json']);
    // Deux phases : meta+reglages, puis legacy (pas de dayIndex dans la meta factice).
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = original;
  }
});

function migratedSeed() {
  const obs = [seedObservation(0), seedObservation(1)];
  const buckets = {};
  for (const o of obs) {
    const d = o.date.slice(0, 10);
    if (!buckets[d]) buckets[d] = [];
    buckets[d].push(o);
  }
  const seed = {
    'lab-meta.json': {
      collectedAt: new Date().toISOString(),
      collectedDays: [dayStr(-1)],
      workerTick: 0,
      dayIndex: {},
      dayIndexDedupeV3: true,
    },
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
  };
  for (const [d, list] of Object.entries(buckets)) {
    seed[dayKeyOf(d)] = list;
    seed['lab-meta.json'].dayIndex[d] = computeDayCounters(list);
  }
  return seed;
}

test('mode jours : doublons inter-jours dédupliqués (overview, performance, matches cohérents)', async () => {
  const d1 = dayStr(-2);
  const d2 = dayStr(-1);
  const played = seedObservation(0, { fixtureId: 'DUP', date: d2 });
  const upcoming = seedObservation(1, { fixtureId: 'UNIQ', date: dayStr(0) });
  // Le même match (DUP|d2) vit dans deux fichiers-jours voisins (date de
  // coup d'envoi ≠ jour de collecte) : il ne doit compter qu'une fois.
  const buckets = { [d1]: [played], [d2]: [played, upcoming] };
  const dayIndex = Object.fromEntries(Object.entries(buckets).map(([d, list]) => [d, computeDayCounters(list)]));
  const seed = {
    'lab-meta.json': {
      collectedAt: '2026-12-20T08:00:00.000Z',
      collectedDays: [d1, d2],
      workerTick: 0,
      dayIndex,
    },
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
    ...Object.fromEntries(Object.entries(buckets).map(([d, list]) => [dayKeyOf(d), list])),
  };
  const { app, store } = makeApp({ seed });
  const token = await adminToken(app);

  const ov = await call(app, '/api/observatoire/overview', { token });
  assert.equal(ov.json.observations, 2, 'un seul exemplaire du doublon dans l’overview');
  assert.equal(ov.json.derniere_collecte, '2026-12-20T08:00:00.000Z');
  assert.deepEqual(ov.json.periode_jouee, { min: d2, max: d2 });

  const perf = await call(app, '/api/observatoire/performance?view=app', { token });
  const conf = await call(app, '/api/observatoire/configurations?minN=1&view=app', { token });
  const matches = await call(app, '/api/observatoire/matches?limit=10', { token });
  assert.equal(perf.json.par_marche['1x2'].n, 1);
  assert.ok(perf.json.par_marche['1x2'].n <= ov.json.observations);
  assert.ok(Math.max(...conf.json.configurations.map((c) => c.n)) <= ov.json.observations);
  assert.equal(matches.json.total, 2);

  // Un tick admin déclenche le recalcul des compteurs : le drapeau
  // signale les doublons inter-jours et les chemins rapides restent désactivés.
  const tick = await call(app, '/api/lab/v2/collect', { method: 'POST', token, body: { date: d1 } });
  assert.equal(tick.status, 200);
  const meta = store.getJson('lab-meta.json', {});
  assert.equal(meta.dayIndexDedupeV3, true);
  assert.equal(meta.dayIndexCrossDayDupes, true);
  const ov2 = await call(app, '/api/observatoire/overview', { token });
  const matches2 = await call(app, '/api/observatoire/matches?limit=10', { token });
  assert.equal(ov2.json.observations, 3, 'deux matchs uniques + le match collecté');
  assert.equal(matches2.json.total, 3);
});

test('mode jours : overview servi par les compteurs sans parser les observations', async () => {
  const { app, store } = makeApp({ seed: migratedSeed() });
  const res = await call(app, '/api/observatoire/overview');
  assert.equal(res.status, 200);
  assert.equal(res.json.observations, 2);
  assert.equal(res.json.signatures_completes, 2);
  assert.deepEqual(res.json.periode, { min: dayStr(-1), max: dayStr(0) });
  assert.deepEqual(res.json.source, { active: true, blocked: false });
  assert.equal(store.parsed.has(dayKeyOf(dayStr(0))), false);
  assert.equal(store.parsed.has(dayKeyOf(dayStr(-1))), false);
});

test('mode jours : matches paresseux (compteurs + seul jour utile charge)', async () => {
  const { app, store } = makeApp({ seed: migratedSeed() });
  const first = await call(app, '/api/observatoire/matches?limit=1');
  assert.equal(first.status, 200);
  assert.equal(first.json.total, 2);
  assert.equal(first.json.counts.total, 2);
  assert.equal(first.json.counts.past, 1);
  assert.equal(first.json.counts.up, 1);
  assert.equal(first.json.matchs.length, 1);
  assert.equal(first.json.matchs[0].date, dayStr(0));
  assert.equal(store.parsed.has(dayKeyOf(dayStr(0))), true);
  assert.equal(store.parsed.has(dayKeyOf(dayStr(-1))), false);

  const past = await call(app, '/api/observatoire/matches?when=past&limit=10');
  assert.equal(past.status, 200);
  assert.equal(past.json.total, 1);
  assert.equal(past.json.matchs[0].date, dayStr(-1));

  const byLeague = await call(app, '/api/observatoire/matches?league=' + encodeURIComponent('ENGLAND: Premier League'));
  assert.equal(byLeague.status, 200);
  assert.equal(byLeague.json.total, 2);
});

test('mode jours : parite configurations avec le mode legacy', async () => {
  const legacy = makeApp();
  const migrated = makeApp({ seed: migratedSeed() });
  const a = await call(legacy.app, '/api/observatoire/configurations?minN=1');
  const b = await call(migrated.app, '/api/observatoire/configurations?minN=1');
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(JSON.stringify(b.json.configurations), JSON.stringify(a.json.configurations));
  assert.equal(JSON.stringify(b.json.marges), JSON.stringify(a.json.marges));
});

test('mode jours : configurations en flux libere les fichiers-jours apres agregation', async () => {
  const obs = [seedObservation(0), seedObservation(1)];
  const buckets = {};
  for (const o of obs) {
    const d = o.date.slice(0, 10);
    if (!buckets[d]) buckets[d] = [];
    buckets[d].push(o);
  }
  const dayIndex = {};
  for (const [d, list] of Object.entries(buckets)) dayIndex[d] = computeDayCounters(list);
  const remote = new Map(Object.entries({
    'lab-meta.json': { collectedAt: new Date().toISOString(), collectedDays: [dayStr(-1)], workerTick: 0, dayIndex },
    'store-meta.json': { settings: {}, subscriptions: {}, source_heartbeats: {} },
    ...Object.fromEntries(Object.entries(buckets).map(([d, list]) => [dayKeyOf(d), list])),
  }).map(([k, v]) => [k, JSON.stringify(v)]));
  const fakeFetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (!init?.method || init.method === 'GET') {
      const keyParam = u.searchParams.get('key') || '';
      let keys = [];
      if (keyParam.startsWith('in.(')) keys = keyParam.slice(4, -1).split(',').map((k) => decodeURIComponent(k));
      else if (keyParam.startsWith('eq.')) keys = [decodeURIComponent(keyParam.slice(3))];
      const rows = keys.filter((k) => remote.has(k)).map((k) => ({ key: k, raw: remote.get(k) }));
      return { ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) };
    }
    const body = JSON.parse(init.body);
    remote.set(body.key, body.raw);
    return { ok: true, status: 201, json: async () => ({}), text: async () => '' };
  };
  const store = new SupabaseBlobStore(
    { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'sb_test' },
    fakeFetch,
  );
  const app = createWorkerApp({
    env: { ...ENV, SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'sb_test' },
    store,
    fetchImpl: fakeFetch,
    createFlashscoreClientImpl: () => fakeClient(),
  });
  const res = await call(app, '/api/observatoire/configurations?minN=1&parts=configurations&view=app');
  assert.equal(res.status, 200);
  assert.ok((res.json.configurations || []).length >= 1, 'configurations agrégées depuis les jours');
  for (const d of Object.keys(buckets)) {
    assert.equal(store.texts.has(dayKeyOf(d)), false, `texte libéré après agrégation (${d})`);
    assert.equal(store.parsed.has(dayKeyOf(d)), false, `copie parsée libérée après agrégation (${d})`);
  }
  // Deuxième appel : les jours sont rechargés du distant, mêmes résultats.
  const res2 = await call(app, '/api/observatoire/configurations?minN=1&parts=configurations&view=app');
  assert.equal(res2.status, 200);
  assert.equal(JSON.stringify(res2.json.configurations), JSON.stringify(res.json.configurations));
});

test('mode jours : un tick manuel n\'ecrit que le jour touche', async () => {
  const { app, store } = makeApp({ seed: migratedSeed() });
  const yesterdayKey = dayKeyOf(dayStr(-1));
  const before = store.texts.get(yesterdayKey);
  const token = await adminToken(app);
  const date = dayStr(-2);
  const res = await call(app, '/api/lab/v2/collect', { method: 'POST', token, body: { date } });
  assert.equal(res.status, 200);
  assert.equal(res.json.date, date);
  assert.equal(store.texts.get(yesterdayKey), before);
  const newDay = store.getJson(dayKeyOf(date), []);
  assert.equal(newDay.length, 1);
  assert.equal(newDay[0].fixtureId, 'FX1');
  const meta = store.getJson('lab-meta.json', {});
  assert.equal(meta.dayIndex[date].n, 1);
  const overview = await call(app, '/api/observatoire/overview');
  assert.equal(overview.json.observations, 3);
});

test('SupabaseBlobStore jours : loadDays charge les cles, deleteKey supprime, flush met la meta en dernier', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (options.method === 'POST') return { ok: true, status: 201, json: async () => null };
    if (options.method === 'DELETE') return { ok: true, status: 204, json: async () => null };
    return {
      ok: true,
      status: 200,
      json: async () => [{ key: 'lab-day-2026-12-09.json', raw: '[]' }],
    };
  };
  const store = new SupabaseBlobStore(
    { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'eyJtest' },
    fetchImpl,
  );
  const loaded = await store.loadDays(['2026-12-09']);
  assert.deepEqual(loaded.loaded, ['lab-day-2026-12-09.json']);
  assert.equal(calls[0].url.includes('lab-day-2026-12-09.json'), true);

  store.setJson('lab-observations.json', []);
  store.setJson('lab-day-2026-12-10.json', []);
  store.setJson('lab-meta.json', { workerTick: 1 });
  const flushed = await store.flush();
  assert.equal(flushed.saved.at(-1), 'lab-meta.json');
  assert.deepEqual(new Set(flushed.saved), new Set(['lab-observations.json', 'lab-day-2026-12-10.json', 'lab-meta.json']));

  const del = await store.deleteKey('lab-day-2026-12-09.json');
  assert.equal(del.deleted, true);
  assert.equal(store.texts.has('lab-day-2026-12-09.json'), false);
  const deleteCall = calls.find((c) => c.options.method === 'DELETE');
  assert.ok(deleteCall.url.includes('key=eq.lab-day-2026-12-09.json'));
});

test('SupabaseBlobStore : avec dayIndex, le legacy n\'est jamais telecharge', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => [
        { key: 'lab-meta.json', raw: JSON.stringify({ dayIndex: { '2026-12-09': { n: 3 } } }) },
        { key: 'store-meta.json', raw: '{"settings":{}}' },
        { key: 'lab-observations.json', raw: '[]' },
      ],
    };
  };
  const store = new SupabaseBlobStore(
    { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'eyJtest' },
    fetchImpl,
  );
  const loaded = await store.load();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].includes('lab-observations.json'), false);
  assert.deepEqual(loaded.loaded.sort(), ['lab-meta.json', 'store-meta.json']);
  assert.equal(store.getJson('lab-observations.json', null), null);
  assert.deepEqual(store.getJson('lab-meta.json', null).dayIndex, { '2026-12-09': { n: 3 } });
});

test('robustesse : un premier chargement en echec est retente avec succes', async () => {
  const { app, store } = makeApp({ seed: migratedSeed() });
  // Isolat froid simulé : les textes des jours ne sont pas en cache,
  // le flux par jour doit appeler loadDays (et retenter le 1er échec).
  for (const key of [...store.texts.keys()]) if (key.startsWith('lab-day-')) store.texts.delete(key);
  let attempts = 0;
  const originalLoadDays = store.loadDays.bind(store);
  store.loadDays = async (days) => {
    attempts += 1;
    if (attempts === 1) throw new Error('stall reseau simule');
    return originalLoadDays(days);
  };
  const res = await call(app, '/api/observatoire/configurations?minN=1');
  assert.equal(res.status, 200);
  assert.ok(attempts >= 2, 'un réessai après l’échec initial (chargement par jour)');
});

test('robustesse : double echec de chargement -> 503 propre, pas d\'exception', async () => {
  const { app, store } = makeApp({ seed: migratedSeed() });
  for (const key of [...store.texts.keys()]) if (key.startsWith('lab-day-')) store.texts.delete(key);
  store.loadDays = async () => { throw new Error('Supabase injoignable simule'); };
  const res = await call(app, '/api/observatoire/configurations?minN=1');
  assert.equal(res.status, 503);
  assert.equal(res.json.ok, false);
  assert.match(res.json.error, /Stockage/);
});

test('cache : les orthographes equivalentes de configurations servent le meme payload', async () => {
  const { app } = makeApp();
  const a = await call(app, '/api/observatoire/configurations');
  const b = await call(app, '/api/observatoire/configurations?source=flashscore&minN=1');
  const c = await call(app, '/api/observatoire/configurations?source=observatoire&minN=1&intensity=all&market=all');
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(c.status, 200);
  assert.equal(JSON.stringify(b.json), JSON.stringify(a.json));
  assert.equal(JSON.stringify(c.json), JSON.stringify(a.json));
});

test('concurrence : assemblage unique partage entre requetes simultanees', async () => {
  const { app, store } = makeApp({ seed: migratedSeed() });
  // Isolat froid simulé : les jours ne sont pas en cache, les requêtes
  // simultanées doivent partager le même chargement par jour.
  for (const key of [...store.texts.keys()]) if (key.startsWith('lab-day-')) store.texts.delete(key);
  let calls = 0;
  const original = store.loadDays.bind(store);
  store.loadDays = async (days) => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 30));
    return original(days);
  };
  const results = await Promise.all([
    call(app, '/api/observatoire/configurations?minN=1'),
    call(app, '/api/observatoire/configurations?source=flashscore'),
    call(app, '/api/observatoire/configurations'),
    call(app, '/api/observatoire/performance'),
    call(app, '/api/observatoire/patterns'),
  ]);
  assert.ok(results.every((r) => r.status === 200), results.map((r) => r.status).join(','));
  assert.equal(calls, 2, 'un chargement par jour partagé entre les requêtes simultanées');
});

test('concurrence : meme jour charge une seule fois pour des matches simultanes', async () => {
  const { app, store } = makeApp({ seed: migratedSeed() });
  // Force le chemin loadDays : sans les textes, chaque requete doit charger le jour.
  const savedTexts = new Map(store.texts);
  store.dropText(dayKeyOf(dayStr(0)));
  store.dropText(dayKeyOf(dayStr(-1)));
  const seen = [];
  store.loadDays = async (days) => {
    seen.push([...days]);
    await new Promise((r) => setTimeout(r, 20));
    // Simule le retour des lignes Supabase : les textes reviennent.
    for (const d of days) {
      const k = dayKeyOf(d);
      if (savedTexts.has(k)) store.texts.set(k, savedTexts.get(k));
    }
    return { loaded: days.map((d) => dayKeyOf(d)) };
  };
  const results = await Promise.all([
    call(app, '/api/observatoire/matches?when=up&limit=5'),
    call(app, '/api/observatoire/matches?when=up&limit=5&tri=date-asc'),
    call(app, '/api/observatoire/matches?when=up&limit=2&offset=1'),
  ]);
  assert.ok(results.every((r) => r.status === 200), results.map((r) => r.status).join(','));
  const todayCalls = seen.filter((days) => days.includes(dayStr(0)));
  assert.equal(todayCalls.length, 1);
});

test('collect tick : dates futures en rotation quand aujourd’hui est terminé (couverture alertes)', async () => {
  const { optionsWith: withOpts } = await import('../src/observatoire.js');
  const labOptions = withOpts({});
  const store = new MemoryBlobStore({});
  const client = fakeClient();
  // Passé de la fenêtre entièrement collecté, aucun lot en cours aujourd’hui :
  // le tick interne 9 (branche cotes) choisit la rotation +1 jour ([1,2,3][9 % 3]).
  const labStore = { observations: [], meta: { workerTick: 8, collectedDays: [dayStr(-1), dayStr(-2), dayStr(-3)] } };
  const tick = await runCollectTick({ client, store, labStore, labOptions, windowDays: 3 });
  assert.equal(tick.kind, 'odds');
  assert.equal(client.calls.collectDaily.at(-1).date, dayStr(1));
});

test('fusion état d’alertes avant flush : union des marques, abonnements du distant', () => {
  const { app } = makeApp();
  const { mergeAlertStates } = app._internals;
  const remote = {
    subs: { u1: { actif: true }, u2: { actif: true } },
    sent: { '2026-12-20': { 'u1|observatoire::1::2026-12-20': true } },
    daily: { 'u1|2026-12-14': 3 },
    deferred: { u1: [{ key: 'u1|observatoire::2::2026-12-20', text: 'x', ts: 1 }] },
    retryAfter: { u2: 5000 },
    lastSent: { u1: { at: '2026-12-14T10:00:00Z', fixtureId: 1 } },
    updates: [1, 2],
  };
  const local = {
    subs: { u1: { actif: true }, u3: { actif: true } }, // u3 supposé supprimé côté distant : ne doit pas revenir
    sent: { '2026-12-20': { 'u1|observatoire::9::2026-12-20': true }, '2026-12-21': { 'u1|observatoire::3::2026-12-21': true } },
    daily: { 'u1|2026-12-14': 5 },
    deferred: { u3: [{ key: 'u3|observatoire::4::2026-12-20', text: 'y', ts: 2 }] },
    retryAfter: { u1: 9000 },
    lastSent: { u1: { at: '2026-12-14T09:00:00Z', fixtureId: 9 } },
    updates: [2, 3],
  };
  const merged = mergeAlertStates(local, remote);
  assert.deepEqual(Object.keys(merged.subs).sort(), ['u1', 'u2'], 'abonnements = distant (pas de résurrection)');
  assert.ok(merged.sent['2026-12-20']['u1|observatoire::1::2026-12-20'], 'marque distante conservée');
  assert.ok(merged.sent['2026-12-20']['u1|observatoire::9::2026-12-20'], 'marque locale conservée');
  assert.ok(merged.sent['2026-12-21']['u1|observatoire::3::2026-12-21']);
  assert.equal(merged.daily['u1|2026-12-14'], 5, 'daily = max');
  assert.equal(merged.deferred.u3, undefined, 'différés d’un abonné supprimé écartés');
  assert.equal(merged.deferred.u1.length, 1);
  assert.equal(merged.lastSent.u1.fixtureId, 1, 'lastSent le plus récent gagne');
  assert.deepEqual(merged.updates, [1, 2, 3]);
});

test('SupabaseBlobStore : dropText sur un fichier sale ne casse pas le flush (PGRST102)', async () => {
  const bodies = [];
  const store = new SupabaseBlobStore(
    { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'sb_test' },
    async (url, init) => { bodies.push(init.body); return { ok: true, status: 201, text: async () => '' }; },
  );
  store.setJson('lab-day-2026-12-15.json', [{ fixtureId: 'X', results: { homeScore: null } }]);
  store.dropText('lab-day-2026-12-15.json');
  assert.equal(store.texts.has('lab-day-2026-12-15.json'), true, 'texte conservé tant que le fichier est sale');
  const res = await store.flush();
  assert.deepEqual(res.saved, ['lab-day-2026-12-15.json']);
  const parsed = JSON.parse(bodies[0]);
  assert.deepEqual(parsed.value, [{ fixtureId: 'X', results: { homeScore: null } }]);
  assert.equal(parsed.key, 'lab-day-2026-12-15.json');
});

test('MiniSettings multi-isolat : le flush fusionne store-meta au lieu d ecraser les ecritures du pair', async () => {
  const remote = new Map();
  remote.set('store-meta.json', JSON.stringify({
    settings: { base: '1' },
    subscriptions: { u0: { telegram_user_id: 'u0', status: 'active', plan: 'owner', expires_at: '2035-01-01T00:00:00.000Z' } },
    source_heartbeats: {},
  }));
  const fakeFetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (!init?.method || init.method === 'GET') {
      const keyParam = u.searchParams.get('key') || '';
      let keys = [];
      if (keyParam.startsWith('in.(')) keys = keyParam.slice(4, -1).split(',').map((k) => decodeURIComponent(k));
      else if (keyParam.startsWith('eq.')) keys = [decodeURIComponent(keyParam.slice(3))];
      const rows = keys.filter((k) => remote.has(k)).map((k) => ({ key: k, raw: remote.get(k) }));
      return { ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) };
    }
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      remote.set(body.key, body.raw);
      return { ok: true, status: 201, json: async () => ({}), text: async () => '' };
    }
    return { ok: false, status: 405, json: async () => ({}), text: async () => '' };
  };
  const envArg = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SECRET_KEY: 'sb_test' };
  const storeA = new SupabaseBlobStore(envArg, fakeFetch);
  await storeA.load();
  const storeB = new SupabaseBlobStore(envArg, fakeFetch);
  await storeB.load();
  const setA = new MiniSettings(storeA);
  const setB = new MiniSettings(storeB);

  // Isolat A : abonnement + redemption promo, puis flush.
  setA.upsertSubscription({ telegramUserId: 'u1', plan: 'promo', expiresAt: '2026-12-20T00:00:00.000Z' });
  setA.setSetting('promo_redemptions', JSON.stringify({ FREE1: [{ userId: 'u1' }] }));
  await setA.flush();

  // Isolat B, chargé avant les écritures de A : écriture sans rapport, flush.
  // Sans merge, ce flush écraserait store-meta et perdrait A.
  setB.setSetting('alert_tick_lease', JSON.stringify({ id: 'b' }));
  await setB.flush();

  let merged = JSON.parse(remote.get('store-meta.json'));
  assert.equal(merged.subscriptions.u0.plan, 'owner', 'seed conserve');
  assert.equal(merged.subscriptions.u1.plan, 'promo', 'abonnement du pair conserve');
  assert.ok(merged.settings.promo_redemptions.includes('u1'), 'redemption du pair conservee');
  assert.ok(merged.settings.alert_tick_lease.includes('"b"'), 'ecriture locale conservee');
  assert.equal(merged.settings.base, '1');

  // Conflit sur la même clé : dernier flush gagne pour cette clé, le reste survit.
  setA.setSetting('shared', 'A');
  await setA.flush();
  setB.setSetting('shared', 'B');
  await setB.flush();
  merged = JSON.parse(remote.get('store-meta.json'));
  assert.equal(merged.settings.shared, 'B', 'dernier flush gagne sur la cle en conflit');
  assert.ok(merged.subscriptions.u1, 'abonnement toujours present apres conflit');
  assert.ok(merged.settings.alert_tick_lease.includes('"b"'), 'lease toujours present apres conflit');
});

test('limiteur sensible : les lectures ne saturent plus le bucket, les POST login restent bornes (meme IP)', async () => {
  const { app } = makeApp();
  const headers = { 'cf-connecting-ip': '203.0.113.50' };
  // 25 lectures du statut meme IP : au-dela du plafond sensible de 20,
  // mais les GET sont exclus du bucket -> aucun 429.
  for (let i = 0; i < 25; i += 1) {
    const r = await call(app, '/api/auth/status', { headers });
    assert.equal(r.status, 200, `lecture ${i + 1} sans 429`);
  }
  // Les POST login mauvais passcode comptent toujours : 21e -> 429.
  let last = null;
  for (let i = 0; i < 21; i += 1) {
    last = await call(app, '/api/auth/admin/login', { method: 'POST', body: { passcode: 'mauvais-code' }, headers });
  }
  assert.equal(last.status, 429, '21e POST sensible meme IP borne');
  assert.equal(last.json?.ok, false);
});
