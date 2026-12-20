// Accès public retardé de 48 h : un visiteur non abonné (paiements actifs)
// voit les observations terminées depuis au moins 48 h ; le temps réel et
// les alertes Telegram restent réservés aux abonnés Pro (et à l'admin).

import assert from 'node:assert/strict';
import test from 'node:test';
import { signSessionToken } from '../src/auth.js';
import {
  PUBLIC_DELAY_HOURS,
  isPubliclyVisible,
  observationStart,
  publicCutoff,
} from '../src/publicDelay.js';
import { createWorkerApp } from '../worker/index.js';
import { MemoryBlobStore } from '../worker/store.js';

process.env.SESSION_SECRET = 'test-session-secret-public-delay-0123456789';

const HOUR = 3600_000;
const DAY = 86_400_000;
const now = Date.now();

test('publicDelay : seuil 48 h, date seule prudente, date invalide masquée', () => {
  assert.equal(PUBLIC_DELAY_HOURS, 48);
  assert.equal(isPubliclyVisible({ date: new Date(now - 49 * HOUR).toISOString() }, now), true);
  assert.equal(isPubliclyVisible({ date: new Date(now - 47 * HOUR).toISOString() }, now), false);
  assert.equal(isPubliclyVisible({ date: new Date(now - 2 * HOUR).toISOString() }, now), false);
  assert.equal(isPubliclyVisible({ date: new Date(now + DAY).toISOString() }, now), false, 'match à venir masqué');
  // Date seule : comptée en fin de journée UTC (jamais visible avant 48 h pleines).
  const today = new Date(now).toISOString().slice(0, 10);
  assert.equal(isPubliclyVisible({ date: today }, now), false);
  const oldDay = new Date(now - 4 * DAY).toISOString().slice(0, 10);
  assert.equal(isPubliclyVisible({ date: oldDay }, now), true);
  assert.equal(isPubliclyVisible({ date: 'pas-une-date' }, now), false);
  assert.equal(isPubliclyVisible({}, now), false);
  assert.equal(observationStart({ date: '2026-01-02' }), Date.parse('2026-01-02T23:59:59.999Z'));
  assert.equal(publicCutoff(now).getTime(), now - 48 * HOUR);
});

function obs(index, hoursAgo, played = true) {
  const side = (label, probPct, odds) => ({ label, probPct, odds: [odds], consensusOdds: odds, bookmaker: 'Book' });
  return {
    fixtureId: `D${index}`,
    date: new Date(now - hoursAgo * HOUR).toISOString(),
    league: 'Ligue Délai',
    home: `Home${index}`,
    away: `Away${index}`,
    results: played
      ? { homeScore: 1, awayScore: 0, homeHt: 0, awayHt: 0, resultVerified: true }
      : { homeScore: null, awayScore: null, homeHt: null, awayHt: null, resultVerified: null },
    markets: {
      '1x2': [side('1', 55, 1.8), side('X', 25, 3.9), side('2', 20, 4.8)],
      btts: [side('Oui', 60, 1.7), side('Non', 40, 2.1)],
      'half-time': [side('1', 40, 2.4), side('X', 35, 2.2), side('2', 25, 3.4)],
      'over-under-2-5': [side('Under', 55, 1.85), side('Over', 45, 1.95)],
    },
    signature: { code: '1 | Oui | 1 | G2', complet: true, flags: { ft: false, btts: false, ht: false, goals: false }, version: 'lab-v2:test' },
    intensity: 'forte',
    concordance: { convergences: 1, neutrals: 0, contradictions: 1, unavailable: 0 },
    snapshots: [],
    source: 'flashscore',
    capturedAt: new Date(now - hoursAgo * HOUR).toISOString(),
    firstCapturedAt: new Date(now - hoursAgo * HOUR).toISOString(),
  };
}

function makeApp({ subscriptions = {} } = {}) {
  const observations = [
    obs(1, 50), // visible publiquement
    obs(2, 47), // trop récent
    obs(3, -6, false), // à venir
  ];
  const store = new MemoryBlobStore({
    'lab-observations.json': observations,
    'lab-meta.json': { collectedAt: new Date().toISOString(), collectedDays: [new Date(now - 2 * DAY).toISOString().slice(0, 10)], workerTick: 0 },
    'store-meta.json': { settings: {}, source_heartbeats: {}, subscriptions },
  });
  return createWorkerApp({
    env: {
      ADMIN_PASSCODE: 'admin-pass-delay-test',
      SESSION_SECRET: 'test-session-secret-public-delay-0123456789',
      TELEGRAM_BOT_TOKEN: 'token-test',
      TELEGRAM_WEBHOOK_SECRET: 'wh-secret-test',
      PAYMENTS_ENABLED: '1',
    },
    store,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    createFlashscoreClientImpl: () => ({
      enabled: true,
      status: () => ({ nom: 'flashscore', active: true, blocked: false }),
      blocked: () => false,
      collectDaily: async () => { throw new Error('interdit en test'); },
      collectResults: async () => { throw new Error('interdit en test'); },
    }),
  });
}

async function call(app, pathName, token) {
  const req = new Request(`https://worker.example.test${pathName}`, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const ctx = { waitUntil() {} };
  const res = await app.fetch(req, ctx);
  return { status: res.status, json: await res.json().catch(() => null) };
}

test('worker : visiteur non-Pro = données retardées sur toutes les lectures, Pro = temps réel', async () => {
  const app = makeApp({
    subscriptions: {
      77: { telegram_user_id: '77', status: 'active', plan: 'monthly', expires_at: new Date(now + 10 * DAY).toISOString(), charge_id: 'seed' },
    },
  });
  const proToken = signSessionToken({ role: 'user', telegramUserId: '77', isPro: true });
  const nonProToken = signSessionToken({ role: 'user', telegramUserId: '78', isPro: false });

  // Invité
  const ov = await call(app, '/api/observatoire/overview');
  assert.equal(ov.status, 200);
  assert.equal(ov.json.retard?.actif, true);
  assert.equal(ov.json.observations, 1, 'seule l’observation de plus de 48 h est comptée');
  assert.equal(ov.json.retard?.observations_masquees, 2, 'compteur public des observations récentes masquées');

  const cfg = await call(app, '/api/observatoire/configurations');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.retard?.actif, true);
  assert.equal(cfg.json.configurations.reduce((s, c) => s + c.n, 0), 1, 'configurations publiques filtrées');

  const perf = await call(app, '/api/observatoire/performance');
  assert.equal(perf.status, 200);
  assert.equal(perf.json.retard?.actif, true);
  assert.equal(perf.json.n_observations, 4, 'performance publique : seuls les records de l’observation >48 h');

  const matches = await call(app, '/api/observatoire/matches?limit=50');
  assert.equal(matches.status, 200);
  assert.equal(matches.json.retard?.actif, true);
  assert.deepEqual(matches.json.matchs.map((m) => m.fixtureId), ['D1']);

  const movements = await call(app, '/api/observatoire/movements');
  assert.equal(movements.status, 200);
  assert.equal(movements.json.retard?.actif, true);

  const odds = await call(app, '/api/observatoire/odds');
  assert.equal(odds.status, 200);
  assert.equal(odds.json.retard?.actif, true);
  assert.equal(odds.json.n_observations, 1, 'cotes publiques : seule l’observation >48 h est comptée');
  assert.ok(odds.json.cotes && odds.json.calibration);

  const compare = await call(app, '/api/observatoire/compare?codes=1%20%7C%20Oui%20%7C%201%20%7C%20G2');
  assert.equal(compare.status, 200);
  assert.equal(compare.json.retard?.actif, true);
  assert.equal(compare.json.comparaison[0].n, 1);

  // Même token non-Pro : retard toujours actif.
  const nonProOv = await call(app, '/api/observatoire/overview', nonProToken);
  assert.equal(nonProOv.status, 200);
  assert.equal(nonProOv.json.retard?.actif, true);
  assert.equal(nonProOv.json.observations, 1);

  // Abonné Pro : temps réel, trois observations, aucun marqueur de retard.
  const proOv = await call(app, '/api/observatoire/overview', proToken);
  assert.equal(proOv.status, 200);
  assert.equal(proOv.json.retard, undefined);
  assert.equal(proOv.json.observations, 3);

  const proMatches = await call(app, '/api/observatoire/matches?limit=50', proToken);
  assert.equal(proMatches.json.retard, undefined);
  assert.equal(proMatches.json.total, 3, 'Pro voit aussi les matchs récents et à venir');

  const proOdds = await call(app, '/api/observatoire/odds', proToken);
  assert.equal(proOdds.status, 200);
  assert.equal(proOdds.json.retard, undefined);
  assert.equal(proOdds.json.n_observations, 3, 'Pro voit toutes les observations dans les cotes');
});

test('worker : alertes Telegram réservées aux abonnés Pro', async () => {
  const app = makeApp({
    subscriptions: {
      77: { telegram_user_id: '77', status: 'active', plan: 'monthly', expires_at: new Date(now + 10 * DAY).toISOString(), charge_id: 'seed' },
    },
  });
  const nonProToken = signSessionToken({ role: 'user', telegramUserId: '78', isPro: false });
  const proToken = signSessionToken({ role: 'user', telegramUserId: '77', isPro: false });

  const guest = await call(app, '/api/v2/alertes');
  assert.equal(guest.status, 401, 'invité : authentification Telegram requise');

  const denied = await call(app, '/api/v2/alertes', nonProToken);
  assert.equal(denied.status, 403, 'non-abonné : alertes verrouillées');
  assert.match(denied.json.error, /Pro/);

  const allowed = await call(app, '/api/v2/alertes', proToken);
  assert.equal(allowed.status, 200, 'abonné Pro actif : alertes accessibles');
  assert.equal(allowed.json.ok, true);
});
