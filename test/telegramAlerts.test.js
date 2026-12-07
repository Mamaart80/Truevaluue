import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server.js';
import { signSessionToken } from '../src/auth.js';
import { CalibrationStore } from '../src/calibration.js';
import { TelegramAlerts } from '../src/telegramAlerts.js';

const NOW = Date.parse('2026-11-25T12:00:00Z');

function makeCalibration() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-alerts-'));
  return { dir, calibration: new CalibrationStore(path.join(dir, 'observations.json')) };
}

function card(overrides = {}) {
  return {
    id: 'a-b::1x2::1',
    type: 'net',
    match: { home: 'A', away: 'B', kickoff: '2026-11-25T19:00:00Z' },
    marche: '1X2',
    issue: 'Victoire A',
    betfair_pct: 62,
    polymarket_pct: 55,
    valeur_nette_pts: 5,
    liquidite_polymarket_usd: 9000,
    fraicheur: { betfair_age_s: 120, polymarket_age_s: 240 },
    ...overrides,
  };
}

const sourcesOk = { sources: [{ nom: 'betfair', etat: 'ok' }, { nom: 'polymarket', etat: 'ok' }] };

test('5.1 la règle exige écart net, liquidité, fraîcheur et coup d’envoi à venir', () => {
  const { dir, calibration } = makeCalibration();
  try {
    const a = new TelegramAlerts({ cfg: {}, calibration });
    assert.equal(a.isEligible(card(), sourcesOk, NOW), true);
    assert.equal(a.isEligible(card({ valeur_nette_pts: 3.9 }), sourcesOk, NOW), false);
    assert.equal(a.isEligible(card({ liquidite_polymarket_usd: 4999 }), sourcesOk, NOW), false);
    assert.equal(a.isEligible(card({ fraicheur: { betfair_age_s: 120, polymarket_age_s: 900 } }), sourcesOk, NOW), false);
    assert.equal(
      a.isEligible(card({ match: { home: 'A', away: 'B', kickoff: '2026-11-25T11:00:00Z' } }), sourcesOk, NOW),
      false
    );
    assert.equal(
      a.isEligible(card(), { sources: [{ nom: 'betfair', etat: 'panne' }] }, NOW),
      false
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5.2 anti-spam : un envoi par couple match+issue et plafond quotidien', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({
      cfg: { alertDailyCap: 2 },
      calibration,
      sendMessage: async (m) => sent.push(m),
    });
    a.subscribe('u1', 'chat1');
    const first = await a.evaluateAndSend({ ecarts: [card(), card()], sourcesStatus: sourcesOk, nowMs: NOW });
    assert.equal(first.envoyees, 1);
    const second = await a.evaluateAndSend({ ecarts: [card()], sourcesStatus: sourcesOk, nowMs: NOW });
    assert.equal(second.envoyees, 0);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].text.includes('18+'));
    assert.ok(!sent[0].text.includes('garanti de gain'));

    const more = await a.evaluateAndSend({
      ecarts: [card({ id: 'x', issue: 'Autre issue' }), card({ id: 'y', issue: 'Troisième' })],
      sourcesStatus: sourcesOk,
      nowMs: NOW,
    });
    assert.equal(more.envoyees, 1); // plafond quotidien de 2 atteint
    assert.equal(sent.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5.2 anti-spam par abonné : chaque destinataire reçoit la même alerte', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m.chat_id) });
    a.subscribe('u1', 'chat1');
    a.subscribe('u2', 'chat2');
    const first = await a.evaluateAndSend({ ecarts: [card()], sourcesStatus: sourcesOk, nowMs: NOW });
    assert.equal(first.envoyees, 2);
    assert.deepEqual(sent.slice().sort(), ['chat1', 'chat2']);
    const second = await a.evaluateAndSend({ ecarts: [card()], sourcesStatus: sourcesOk, nowMs: NOW });
    assert.equal(second.envoyees, 0);
    assert.equal(sent.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5.1 les sources de score ne bloquent pas une alerte Betfair × Polymarket', () => {
  const { dir, calibration } = makeCalibration();
  try {
    const a = new TelegramAlerts({ cfg: {}, calibration });
    const status = {
      sources: [
        { nom: 'betfair', etat: 'ok' },
        { nom: 'polymarket', etat: 'ok' },
        { nom: 'espn', etat: 'panne' },
        { nom: 'sportscore', etat: 'panne' },
      ],
    };
    assert.equal(a.isEligible(card(), status, NOW), true);
    assert.equal(a.isEligible(card({ fixture_key: 'a-b' }), sourcesOk, NOW), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5.3 et 5.4 commandes webhook avec secret, désabonnement immédiat', async () => {
  const { dir, calibration } = makeCalibration();
  const messages = [];
  const cfg = {
    port: 0,
    adminPasscode: 'test-admin-secret-123',
    paymentsEnabled: 0,
    telegramWebhookSecret: 'secret-test',
    telegramBotToken: '',
  };
  const alerts = new TelegramAlerts({ cfg, calibration, sendMessage: async (m) => messages.push(m) });
  const app = createApp({
    cfg,
    calibration,
    alerts,
    scraper: { fetch: async () => ({ rows: [], error: null, ageSeconds: 0 }), cached: () => null },
    polymarket: { quote: async () => null, cache: new Map() },
    espn: { many: async () => ({ events: [] }) },
    sportscore: { many: async () => ({ events: [] }) },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (text, secret = 'secret-test') =>
    fetch(`${base}/api/billing/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': secret },
      body: JSON.stringify({ message: { text, from: { id: 42 }, chat: { id: 99 } } }),
    });

  try {
    const bad = await post('/start', 'mauvais-secret');
    assert.equal(bad.status, 401);
    const start = await post('/start');
    assert.equal(start.status, 200);
    assert.equal((await start.json()).command, '/start');
    assert.ok(messages[0].text.includes('18+'));

    const on = await post('/alertes');
    assert.equal((await on.json()).command, '/alertes');
    assert.equal(alerts.getSubscription('42').actif, true);
    assert.ok(messages.at(-1).text.includes('aucun gain garanti'));

    const off = await post('/stop');
    assert.equal((await off.json()).command, '/stop');
    assert.equal(alerts.getSubscription('42'), null);

    const unauthorized = await fetch(`${base}/api/v2/alertes`).then((r) => r.json());
    assert.equal(unauthorized.ok, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('règles par abonné : seuil personnel appliqué, valeurs invalides bornées, kickoff illisible rejeté', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.subscribe('u2', 'chat2', { netMinPp: 6, dailyCap: 'abc' });
    assert.equal(a.rulesFor(a.getSubscription('u2')).dailyCap, 10, 'dailyCap invalide -> défaut');
    assert.equal(a.isEligible(card({ match: { home: 'A', away: 'B', kickoff: 'pas-une-date' } }), sourcesOk, NOW), false);
    const r = await a.evaluateAndSend({ ecarts: [card()], sourcesStatus: sourcesOk, nowMs: NOW });
    assert.equal(r.envoyees, 1, 'seul u1 (seuil 4) reçoit, u2 exige 6');
    assert.deepEqual(sent.map((m) => m.chat_id), ['chat1']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('heures calmes : aucun envoi entre 22 h et 8 h (Europe/Paris) pour l’abonné concerné', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1', { quietHours: true });
    a.subscribe('u2', 'chat2');
    const night = Date.parse('2026-11-25T22:30:00Z'); // 23 h 30 à Paris
    const c = card({ match: { home: 'A', away: 'B', kickoff: '2026-11-26T19:00:00Z' } });
    const r = await a.evaluateAndSend({ ecarts: [c], sourcesStatus: sourcesOk, nowMs: night });
    assert.equal(r.envoyees, 1);
    assert.deepEqual(sent.map((m) => m.chat_id), ['chat2']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('échec 403 Telegram : l’abonné est désactivé, les autres continuent', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({
      cfg: {},
      calibration,
      sendMessage: async (m) => {
        if (m.chat_id === 'chat-bad') {
          throw Object.assign(new Error('Forbidden: bot was blocked by the user'), { status: 403 });
        }
        sent.push(m);
      },
    });
    a.subscribe('bad', 'chat-bad');
    a.subscribe('good', 'chat-good');
    const r = await a.evaluateAndSend({ ecarts: [card()], sourcesStatus: sourcesOk, nowMs: NOW });
    assert.equal(r.envoyees, 1);
    assert.equal(a.getSubscription('bad').actif, false);
    assert.equal(a.getSubscription('good').actif, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('race tick/webhook : un /stop pendant les envois n’est pas écrasé par la sauvegarde du tick', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    let a;
    const sendMessage = async () => {
      a.unsubscribe('u2');
    };
    a = new TelegramAlerts({ cfg: {}, calibration, sendMessage });
    a.subscribe('u1', 'chat1');
    a.subscribe('u2', 'chat2');
    await a.evaluateAndSend({ ecarts: [card()], sourcesStatus: sourcesOk, nowMs: NOW });
    assert.equal(a.getSubscription('u2'), null, 'u2 désabonné pendant le tick doit le rester');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ledger : les jours anciens de sent/daily sont purgés à chaque tick', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    calibration.setSetting(
      'telegram_alerts_state',
      JSON.stringify({
        subs: { u1: { actif: true, chat_id: 'chat1', rules: {} } },
        sent: { '2020-01-01': { 'u1|ancien': true } },
        daily: { 'u1|2020-01-01': 3 },
      })
    );
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async () => {} });
    await a.evaluateAndSend({ ecarts: [], sourcesStatus: sourcesOk, nowMs: NOW });
    const state = JSON.parse(calibration.getSetting('telegram_alerts_state'));
    assert.equal(state.sent['2020-01-01'], undefined);
    assert.equal(state.daily['u1|2020-01-01'], undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function labObs(overrides = {}) {
  return {
    fixtureId: 42,
    date: '2026-11-25',
    league: 'Ligue A',
    home: 'Home',
    away: 'Away',
    intensity: 'forte',
    signature: { code: '1 | Oui | ? | G2', complet: true },
    markets: { '1x2': [{ label: '1', probPct: 62 }, { label: 'X', probPct: 24 }, { label: '2', probPct: 14 }] },
    results: { homeScore: null, awayScore: null },
    firstCapturedAt: '2026-11-25T11:00:00Z',
    capturedAt: '2026-11-25T11:00:00Z',
    source: 'flashscore',
    ...overrides,
  };
}

test('alertes Observatoire : nouveauté forte du jour livrée une fois, opt-out et anciens ignorés', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.subscribe('u2', 'chat2', { observatoire: false });
    const obs = [
      labObs(),
      labObs({ fixtureId: 43, firstCapturedAt: '2026-11-24T11:00:00Z', capturedAt: '2026-11-25T11:30:00Z' }),
      labObs({ fixtureId: 44, intensity: 'faible' }),
    ];
    const first = await a.evaluateLabAndSend({ observations: obs, nowMs: NOW });
    assert.equal(first.envoyees, 1, 'seule la nouveauté forte et récente, et seul u1');
    assert.ok(sent[0].text.includes('Observatoire'));
    const second = await a.evaluateLabAndSend({ observations: obs, nowMs: NOW });
    assert.equal(second.envoyees, 0, 'déduplication par fixture');
    assert.equal(sent.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('API alertes : chat_id client ignoré, 409 sans chat connu, réglages seuls sans désactivation', async () => {
  const { dir, calibration } = makeCalibration();
  const cfg = {
    port: 0,
    adminPasscode: 'test-admin-secret-123',
    paymentsEnabled: 0,
    telegramBotToken: '',
    flashscoreEnabled: false,
    historiqueEnabled: false,
  };
  const alerts = new TelegramAlerts({ cfg, calibration, sendMessage: async () => {} });
  const app = createApp({
    cfg,
    calibration,
    alerts,
    scraper: { fetch: async () => ({ rows: [], error: null, ageSeconds: 0 }), cached: () => null },
    polymarket: { quote: async () => null, cache: new Map() },
    espn: { many: async () => ({ events: [] }) },
    sportscore: { many: async () => ({ events: [] }) },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = signSessionToken({ role: 'user', telegramUserId: '42', lang: 'en' });
  const post = (body) =>
    fetch(`${base}/api/v2/alertes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  try {
    const sansChat = await post({ actif: true, chat_id: '999999' });
    assert.equal(sansChat.status, 409, 'aucun chat connu -> activation refusée explicitement');

    alerts.subscribe('42', 'real-chat', {}, 'en');
    const ok = await post({ actif: true, chat_id: '999999' });
    assert.equal(ok.status, 200);
    assert.equal(alerts.getSubscription('42').chat_id, 'real-chat', 'le chat_id client est ignoré');

    const regles = await post({ regles: { dailyCap: 5, netMinPp: 99 } });
    assert.equal(regles.status, 200);
    const reglesBody = await regles.json();
    assert.equal(reglesBody.actif, true, 'réglages seuls ne désactivent pas');
    assert.equal(reglesBody.regles.dailyCap, 5);
    assert.equal(reglesBody.regles.netMinPp, 4, 'netMinPp hors bornes ignoré');

    const get = await fetch(`${base}/api/v2/alertes`, { headers: { Authorization: `Bearer ${token}` } });
    const getBody = await get.json();
    assert.equal(getBody.chat_id_connu, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
