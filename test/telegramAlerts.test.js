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

test('éligibilité Observatoire : signature complète, intensité forte, nouveauté récente, match non joué', () => {
  const { dir, calibration } = makeCalibration();
  try {
    const a = new TelegramAlerts({ cfg: {}, calibration });
    assert.equal(a._labEligible(labObs(), NOW), true);
    assert.equal(a._labEligible(labObs({ intensity: 'extreme' }), NOW), true);
    assert.equal(a._labEligible(labObs({ intensity: 'faible' }), NOW), false);
    assert.equal(a._labEligible(labObs({ signature: { code: '?', complet: false } }), NOW), false);
    assert.equal(a._labEligible(labObs({ firstCapturedAt: '2026-11-25T05:00:00Z' }), NOW), false, 'capturé il y a plus de 6 h');
    assert.equal(a._labEligible(labObs({ results: { homeScore: 1, awayScore: 0 } }), NOW), false, 'match déjà terminé');
    assert.equal(a._labEligible(labObs({ date: '2026-11-24', firstCapturedAt: '2026-11-25T11:00:00Z' }), NOW), false, 'pas aujourd’hui');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('anti-spam Observatoire : une fois par fixture et plafond quotidien', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({
      cfg: { alertDailyCap: 2 },
      calibration,
      sendMessage: async (m) => sent.push(m),
    });
    a.subscribe('u1', 'chat1');
    const first = await a.evaluateLabAndSend({ observations: [labObs(), labObs()], nowMs: NOW });
    assert.equal(first.envoyees, 1);
    const second = await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW });
    assert.equal(second.envoyees, 0);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].text.includes('Observatoire'));
    assert.ok(sent[0].text.includes('18+'));
    assert.ok(!sent[0].text.includes('garanti de gain'));

    const more = await a.evaluateLabAndSend({
      observations: [labObs({ fixtureId: 43 }), labObs({ fixtureId: 44 })],
      nowMs: NOW,
    });
    assert.equal(more.envoyees, 1, 'plafond quotidien de 2 atteint');
    assert.equal(sent.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('anti-spam par abonné : chaque destinataire reçoit la même alerte Observatoire', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m.chat_id) });
    a.subscribe('u1', 'chat1');
    a.subscribe('u2', 'chat2');
    const first = await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW });
    assert.equal(first.envoyees, 2);
    assert.deepEqual(sent.slice().sort(), ['chat1', 'chat2']);
    const second = await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW });
    assert.equal(second.envoyees, 0);
    assert.equal(sent.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('suivi de zone : les alertes ne partent que pour les ligues de la zone suivie', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.updateRules('u1', { onlyFollowedObservatoire: true, followedObservatoire: [{ zone: 'FRANCE' }] });
    const fr = await a.evaluateLabAndSend({
      observations: [labObs({ fixtureId: 51, league: 'FRANCE: Ligue 1' })],
      nowMs: NOW,
    });
    assert.equal(fr.envoyees, 1, 'ligue de la zone suivie : alerte envoyée');
    const es = await a.evaluateLabAndSend({
      observations: [labObs({ fixtureId: 52, league: 'SPAIN: LaLiga' })],
      nowMs: NOW,
    });
    assert.equal(es.envoyees, 0, 'hors zone suivie : aucune alerte');
    assert.equal(sent.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('suivi combiné : configuration + marché + ligue doivent tous correspondre', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.updateRules('u1', {
      onlyFollowedObservatoire: true,
      followedObservatoire: [{ cfg: '1 | Oui | ? | G2', mk: 'btts', lg: 'Ligue A', min: 'all' }],
    });
    const mkObs = (fix, over = {}) => labObs({
      fixtureId: fix,
      markets: { btts: [{ label: 'Oui', probPct: 65 }, { label: 'Non', probPct: 35 }] },
      ...over,
    });
    const ok = await a.evaluateLabAndSend({ observations: [mkObs(61)], nowMs: NOW });
    assert.equal(ok.envoyees, 1, 'les trois critères correspondent : alerte envoyée');
    const wrongLeague = await a.evaluateLabAndSend({ observations: [mkObs(62, { league: 'Ligue B' })], nowMs: NOW });
    assert.equal(wrongLeague.envoyees, 0, 'mauvaise ligue : aucune alerte');
    const noMarket = await a.evaluateLabAndSend({ observations: [labObs({ fixtureId: 63 })], nowMs: NOW });
    assert.equal(noMarket.envoyees, 0, 'marché suivi absent de l’observation : aucune alerte');
    assert.equal(sent.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('seuil d’intensité par suivi : modérée/faible ne déclenchent que sur leur périmètre', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.updateRules('u1', {
      onlyFollowedObservatoire: true,
      followedObservatoire: [{ lg: 'Ligue A', min: 'mid' }],
    });
    const mod = await a.evaluateLabAndSend({ observations: [labObs({ fixtureId: 71, intensity: 'moderee' })], nowMs: NOW });
    assert.equal(mod.envoyees, 1, 'suivi modérée et + : une modérée déclenche');
    const faible = await a.evaluateLabAndSend({ observations: [labObs({ fixtureId: 72, intensity: 'faible' })], nowMs: NOW });
    assert.equal(faible.envoyees, 0, 'une faible reste sous le seuil modérée');
    a.updateRules('u1', {
      onlyFollowedObservatoire: true,
      followedObservatoire: [{ lg: 'Ligue A', min: 'low' }],
    });
    const low = await a.evaluateLabAndSend({ observations: [labObs({ fixtureId: 72, intensity: 'faible' })], nowMs: NOW });
    assert.equal(low.envoyees, 1, 'suivi faible et + : la même faible déclenche');
    a.updateRules('u1', { onlyFollowedObservatoire: false, followedObservatoire: [] });
    const libre = await a.evaluateLabAndSend({ observations: [labObs({ fixtureId: 73, intensity: 'moderee' })], nowMs: NOW });
    assert.equal(libre.envoyees, 0, 'sans périmètre suivi, une modérée ne déclenche toujours pas');
    assert.equal(sent.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('commandes webhook avec secret, désabonnement immédiat', async () => {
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
  const app = createApp({ cfg, calibration, alerts });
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

test('règles par abonné : opt-out Observatoire appliqué, valeurs invalides bornées', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.subscribe('u2', 'chat2', { observatoire: false, dailyCap: 'abc' });
    assert.equal(a.rulesFor(a.getSubscription('u2')).dailyCap, 10, 'dailyCap invalide -> défaut');
    const r = await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW });
    assert.equal(r.envoyees, 1, 'seul u1 reçoit, u2 a désactivé l’Observatoire');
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
    const obs = labObs({ firstCapturedAt: '2026-11-25T20:00:00Z', capturedAt: '2026-11-25T20:00:00Z' });
    const r = await a.evaluateLabAndSend({ observations: [obs], nowMs: night });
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
    const r = await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW });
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
    await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW });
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
    await a.evaluateLabAndSend({ observations: [], nowMs: NOW });
    const state = JSON.parse(calibration.getSetting('telegram_alerts_state'));
    assert.equal(state.sent['2020-01-01'], undefined);
    assert.equal(state.daily['u1|2020-01-01'], undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('notifyAdmin : sans chat configuré aucun envoi, avec chat le bot délivre', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sansChat = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async () => { throw new Error('ne doit pas être appelé'); } });
    assert.deepEqual(await sansChat.notifyAdmin('test'), { sent: false, reason: 'TELEGRAM_ADMIN_CHAT_ID non configuré' });

    const sent = [];
    const avecChat = new TelegramAlerts({
      cfg: { telegramAdminChatId: '424242' },
      calibration,
      sendMessage: async (m) => sent.push(m),
    });
    const res = await avecChat.notifyAdmin('Collecte interrompue (blocage)');
    assert.equal(res.ok, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chat_id, '424242');
    assert.match(sent[0].text, /blocage/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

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
    telegramBotUsername: 'truvaluebot',
    flashscoreEnabled: false,
    historiqueEnabled: false,
  };
  const alerts = new TelegramAlerts({ cfg, calibration, sendMessage: async () => {} });
  const app = createApp({ cfg, calibration, alerts });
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

    const regles = await post({ regles: { dailyCap: 5, observatoire: 'pas-un-bool' } });
    assert.equal(regles.status, 200);
    const reglesBody = await regles.json();
    assert.equal(reglesBody.actif, true, 'réglages seuls ne désactivent pas');
    assert.equal(reglesBody.regles.dailyCap, 5);
    assert.equal(reglesBody.regles.observatoire, true, 'observatoire invalide ignoré');

    const get = await fetch(`${base}/api/v2/alertes`, { headers: { Authorization: `Bearer ${token}` } });
    const getBody = await get.json();
    assert.equal(getBody.chat_id_connu, true);
    assert.equal(getBody.bot_url, 'https://t.me/truvaluebot', 'lien bot exposé depuis la config serveur');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('budget de tick : maxAttempts borne les envois, le solde part au tick suivant sans doublon', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({
      cfg: {},
      calibration,
      sendMessage: async (m) => sent.push(m),
    });
    for (let i = 0; i < 30; i += 1) a.subscribe(`u${i}`, `chat${i}`);
    const observations = [0, 1, 2].map((k) => labObs({ fixtureId: 100 + k, home: `Home${k}` }));

    const first = await a.evaluateLabAndSend({ observations, nowMs: NOW, maxAttempts: 25 });
    assert.equal(first.envoyees, 25);
    assert.equal(sent.length, 25);

    const second = await a.evaluateLabAndSend({ observations, nowMs: NOW, maxAttempts: 25 });
    assert.equal(second.envoyees, 25);
    assert.equal(sent.length, 50);

    const pairs = sent.map((m) => `${m.chat_id}|${/Home\d/.exec(m.text)?.[0]}`);
    assert.equal(new Set(pairs).size, pairs.length, 'aucun destinataire ne reçoit deux fois la même nouveauté');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('suivi marginal : le motif * reçoit les nouveautés conformes, le ? reste exact', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.updateRules('u1', {
      onlyFollowedObservatoire: true,
      followedObservatoire: [{ cfg: '* | Oui | * | *', lg: 'FRANCE: Ligue 1', min: 'all' }],
    });
    // Observation complète conforme au motif marginal (même ligue).
    const ok = await a.evaluateLabAndSend({
      observations: [labObs({ fixtureId: 201, league: 'FRANCE: Ligue 1' })],
      nowMs: NOW,
    });
    assert.equal(ok.envoyees, 1, 'la marge suivie reçoit la nouveauté conforme');
    // Même motif, bloc BTTS différent : aucun envoi.
    const no = await a.evaluateLabAndSend({
      observations: [labObs({ fixtureId: 202, league: 'FRANCE: Ligue 1', signature: { code: '1 | Non | 1 | G3', complet: true } })],
      nowMs: NOW,
    });
    assert.equal(no.envoyees, 0, 'le bloc connu de la marge reste exact');
    assert.equal(sent.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('toggle Mini App : deactivate conserve chat et règles, /stop supprime toujours', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async () => {} });
    a.subscribe('u1', 'chat1', {}, 'fr');
    a.updateRules('u1', { onlyFollowedObservatoire: true, followedObservatoire: [{ lg: 'Ligue A', min: 'mid' }] });
    const off = a.deactivate('u1');
    assert.equal(off.actif, false);
    assert.equal(off.chat_id, 'chat1', 'le chat connu survit au toggle off');
    assert.deepEqual(a.rulesFor(a.getSubscription('u1')).followedObservatoire, [{ cfg: null, mk: null, lg: 'Ligue A', zone: null, min: 'mid' }]);
    const on = a.subscribe('u1', null, {}, 'fr');
    assert.equal(on.actif, true);
    assert.equal(a.rulesFor(a.getSubscription('u1')).onlyFollowedObservatoire, true, 'le périmètre survit au off/on');
    a.unsubscribe('u1');
    assert.equal(a.getSubscription('u1'), null, '/stop continue de supprimer');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('message : favori du marché suivi et date/heure du match', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.updateRules('u1', { onlyFollowedObservatoire: true, followedObservatoire: [{ mk: 'btts', min: 'all' }] });
    const r = await a.evaluateLabAndSend({
      observations: [labObs({
        date: '2026-11-25T20:00:00Z',
        markets: {
          '1x2': [{ label: '1', probPct: 61 }, { label: 'X', probPct: 25 }, { label: '2', probPct: 14 }],
          btts: [{ label: 'Non', probPct: 70 }, { label: 'Oui', probPct: 30 }],
        },
      })],
      nowMs: NOW,
    });
    assert.equal(r.envoyees, 1);
    assert.ok(sent[0].text.includes('Favori BTTS : Non 70'), 'le message annonce le favori du marché suivi');
    assert.ok(sent[0].text.includes('21:00'), 'date/heure convertie à Paris (hiver UTC+1)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('message Mi-temps / fin : libellé du marché suivi et issue MT/FT du favori', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.updateRules('u1', { onlyFollowedObservatoire: true, followedObservatoire: [{ mk: 'half-full-time', min: 'all' }] });
    const sides = [
      ['1/1', 42], ['1/X', 11], ['1/2', 3], ['X/1', 10], ['X/X', 10],
      ['X/2', 4], ['2/1', 3], ['2/X', 5], ['2/2', 12],
    ].map(([label, probPct]) => ({ label, probPct }));
    const r = await a.evaluateLabAndSend({
      observations: [labObs({ fixtureId: 2101, markets: { 'half-full-time': sides } })],
      nowMs: NOW,
    });
    assert.equal(r.envoyees, 1);
    assert.ok(sent[0].text.includes('Favori Mi-temps / fin : 1/1 42'), `libellé et issue : ${sent[0].text}`);
    assert.ok(sent[0].text.includes('MT/FT 1/1·42%'), 'ligne marchés en forme courte MT/FT');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('message Score exact : libellé du marché suivi et issue du favori', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    a.updateRules('u1', { onlyFollowedObservatoire: true, followedObservatoire: [{ mk: 'correct-score', min: 'all' }] });
    const sides = [
      { label: '0:0', probPct: 8 }, { label: '1:0', probPct: 11 },
      { label: '2:1', probPct: 18 }, { label: '2:0', probPct: 12 },
    ];
    const r = await a.evaluateLabAndSend({
      observations: [labObs({ fixtureId: 2102, markets: { 'correct-score': sides } })],
      nowMs: NOW,
    });
    assert.equal(r.envoyees, 1);
    assert.ok(sent[0].text.includes('Favori Score exact : 2:1 18'), `libellé et issue : ${sent[0].text}`);
    assert.ok(sent[0].text.includes('Score exact 2:1·18%'), 'ligne marchés avec le favori score exact');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('heures calmes : la nouveauté de nuit part en digest le matin', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1', { quietHours: true });
    const night = Date.parse('2026-11-25T22:30:00Z');
    const morning = Date.parse('2026-11-26T07:00:00Z'); // 8 h à Paris
    await a.evaluateLabAndSend({ observations: [labObs({ firstCapturedAt: '2026-11-25T20:00:00Z' })], nowMs: night });
    assert.equal(sent.length, 0, 'rien pendant les heures calmes');
    const deferred = JSON.parse(calibration.getSetting('telegram_alerts_state')).deferred;
    assert.equal(deferred.u1?.length, 1, 'la nouveauté est différée, pas perdue');
    const digest = await a.evaluateLabAndSend({ observations: [], nowMs: morning });
    assert.equal(digest.envoyees, 1, 'digest envoyé le matin, même sans l’observation au tick');
    assert.equal(sent.length, 1);
    const again = await a.evaluateLabAndSend({ observations: [], nowMs: morning });
    assert.equal(again.envoyees, 0, 'pas de double digest');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('signature partielle : reçue par un suivi ligue, jamais en mode général', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('general', 'chat-g');
    a.subscribe('suivi', 'chat-s');
    a.updateRules('suivi', { onlyFollowedObservatoire: true, followedObservatoire: [{ lg: 'Ligue A', min: 'low' }] });
    const r = await a.evaluateLabAndSend({
      observations: [labObs({ fixtureId: 301, intensity: 'faible', signature: { code: '1 | Oui | ? | G2', complet: false } })],
      nowMs: NOW,
    });
    assert.equal(r.envoyees, 1);
    assert.deepEqual(sent.map((m) => m.chat_id), ['chat-s']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('échecs Telegram : 400 générique espacé sans désactivation, chat introuvable désactive', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    let calls = 0;
    const a = new TelegramAlerts({
      cfg: {}, calibration,
      sendMessage: async () => { calls += 1; throw Object.assign(new Error('Bad Request: message is too long'), { status: 400 }); },
    });
    a.subscribe('u1', 'chat1');
    await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW });
    assert.equal(a.getSubscription('u1').actif, true, 'un 400 générique ne coupe pas l’abonnement');
    await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW });
    assert.equal(calls, 1, 'retryAfter espace le second essai');
    await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW + 6 * 60_000 });
    assert.equal(calls, 2, 'nouvel essai après le délai');

    const b = new TelegramAlerts({
      cfg: {}, calibration,
      sendMessage: async () => { throw Object.assign(new Error('Bad Request: chat not found'), { status: 400 }); },
    });
    b.subscribe('u2', 'chat2');
    await b.evaluateLabAndSend({ observations: [labObs({ fixtureId: 302 })], nowMs: NOW });
    assert.equal(b.getSubscription('u2').actif, false, 'chat introuvable : désactivation');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dernier envoi mémorisé pour le statut Alertes', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async () => {} });
    a.subscribe('u1', 'chat1');
    await a.evaluateLabAndSend({ observations: [labObs()], nowMs: NOW });
    const state = JSON.parse(calibration.getSetting('telegram_alerts_state'));
    assert.equal(state.lastSent.u1.fixtureId, 42);
    assert.ok(state.lastSent.u1.at);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('webhook durci : édition ignorée, groupe ignoré, doublon dédupliqué, message test', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    const upd = (over) => ({ update_id: 555, message: { text: '/alertes', from: { id: 7, language_code: 'fr' }, chat: { id: 70, type: 'private' } }, ...over });
    const edited = await a.handleUpdate({ update_id: 556, edited_message: { text: '/stop', from: { id: 7 }, chat: { id: 70, type: 'private' } } });
    assert.equal(edited.handled, false, 'edited_message ne déclenche rien');
    const group = await a.handleUpdate(upd({ message: { text: '/alertes', from: { id: 7 }, chat: { id: -100, type: 'group' } } }));
    assert.equal(group.ignored, 'chat non privé');
    assert.equal(a.getSubscription('7'), null, 'un groupe ne devient pas destinataire');
    const first = await a.handleUpdate(upd());
    assert.equal(first.handled, true);
    assert.equal(a.getSubscription('7')?.chat_id, '70');
    const dup = await a.handleUpdate(upd());
    assert.equal(dup.duplicate, true, 'même update_id : ignoré');
    await a.handleUpdate({ update_id: 557, message: { text: '/stop', from: { id: 7 }, chat: { id: 70, type: 'private' } } });
    assert.equal(a.getSubscription('7'), null, '/stop reste effectif');

    a.subscribe('9', 'chat9', {}, 'fr');
    const testRes = await a.sendTestMessage('9');
    assert.equal(testRes.ok, true);
    assert.ok(sent.at(-1).text.includes('Message test'));
    const noChat = await a.sendTestMessage('inconnu');
    assert.equal(noChat.ok, false, 'pas de chat connu : pas d’envoi simulé');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lot 3 : bucket jour du match — pas de ré-alerte après minuit Paris', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('nuit', 'chat-nuit');
    const obs = labObs({ fixtureId: 77, date: '2026-11-26', firstCapturedAt: '2026-11-25T21:30:00Z', capturedAt: '2026-11-25T21:30:00Z' });
    const t1 = await a.evaluateLabAndSend({ observations: [obs], nowMs: Date.parse('2026-11-25T22:30:00Z') }); // 23h30 Paris
    const t2 = await a.evaluateLabAndSend({ observations: [obs], nowMs: Date.parse('2026-11-25T23:30:00Z') }); // 00h30 Paris le 26
    assert.equal(t1.envoyees, 1);
    assert.equal(t2.envoyees, 0, 'même fixture, nouveau jour d’envoi : pas de doublon');
    assert.equal(sent.length, 1);
    const state = JSON.parse(calibration.getSetting('telegram_alerts_state'));
    assert.ok(state.sent['2026-11-26'], 'marque rangée sous le jour du match');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lot 6 : un suivi reçoit un match à venir vu il y a plus de 6 h ; le mode général non', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('suivi', 'chat-suivi');
    a.subscribe('general', 'chat-general');
    a.updateRules('suivi', { onlyFollowedObservatoire: true, followedObservatoire: [{ lg: 'Ligue A', min: 'all' }] });
    const obs = labObs({ fixtureId: 78, firstCapturedAt: '2026-11-25T01:00:00Z', capturedAt: '2026-11-25T01:00:00Z' }); // vu 11 h avant NOW
    const r = await a.evaluateLabAndSend({ observations: [obs], nowMs: NOW });
    assert.equal(r.envoyees, 1);
    assert.equal(sent[0].chat_id, 'chat-suivi');
    assert.equal(a._labEligible(obs, NOW), false, 'helper historique inchangé (fenêtre 6 h)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lot 4 : doublons intra-tick (même instant, formats de date différents) → 1 envoi', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    const base = labObs({ fixtureId: 79, date: '2026-11-26T00:30:00.000Z' });
    const dup = labObs({ fixtureId: 79, date: '2026-11-25T19:30:00-05:00' }); // même instant, autre jour affiché
    const r = await a.evaluateLabAndSend({ observations: [base, dup], nowMs: NOW });
    assert.equal(r.envoyees, 1);
    assert.equal(sent.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lot 2 : flush après chaque envoi — une instance neuve ne renvoie pas', async () => {
  const persisted = { map: new Map() };
  const mkCal = () => {
    const local = new Map(persisted.map);
    const state = { flushes: 0 };
    return {
      _state: state,
      getSetting: (k) => (local.has(k) ? local.get(k) : null),
      setSetting: (k, v) => { local.set(String(k), String(v)); return true; },
      flush: async () => { state.flushes += 1; persisted.map = new Map(local); return { saved: [] }; },
    };
  };
  const sent = [];
  const calA = mkCal();
  const a = new TelegramAlerts({ cfg: {}, calibration: calA, sendMessage: async (m) => sent.push(m) });
  a.subscribe('u1', 'chat1');
  await calA.flush(); // persiste l’abonnement (comme le flush de fin de requête du Worker)
  const r = await a.evaluateLabAndSend({ observations: [labObs({ fixtureId: 80 })], nowMs: NOW });
  assert.equal(r.envoyees, 1);
  assert.ok(calA._state.flushes >= 3, 'flushs intermédiaires (bail, envoi, libération)');
  const calB = mkCal(); // « crash » : on repart du seul état persisté
  const b = new TelegramAlerts({ cfg: {}, calibration: calB, sendMessage: async (m) => sent.push(m) });
  const r2 = await b.evaluateLabAndSend({ observations: [labObs({ fixtureId: 80 })], nowMs: NOW + 60_000 });
  assert.equal(r2.envoyees, 0);
  assert.equal(sent.length, 1);
});

test('lot 1 : bail — un second tick concurrent sur le même magasin ne renvoie rien', async () => {
  const mem = new Map();
  const calibration = {
    getSetting: (k) => (mem.has(k) ? mem.get(k) : null),
    setSetting: (k, v) => { mem.set(String(k), String(v)); return true; },
    flush: async () => {},
  };
  const sent = [];
  let releaseSend;
  const gate = new Promise((resolve) => { releaseSend = resolve; });
  const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => { sent.push(m); await gate; } });
  const b = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
  a.subscribe('u1', 'chat1');
  const pA = a.evaluateLabAndSend({ observations: [labObs({ fixtureId: 81 })], nowMs: NOW });
  await new Promise((resolve) => setTimeout(resolve, 20)); // A a posé le bail et est en cours d’envoi
  const rB = await b.evaluateLabAndSend({ observations: [labObs({ fixtureId: 81 })], nowMs: NOW });
  assert.equal(rB.envoyees, 0);
  assert.match(String(rB.raison || ''), /bail/);
  releaseSend();
  const rA = await pA;
  assert.equal(rA.envoyees, 1);
  assert.equal(sent.length, 1);
});

test('menu chat : /start et /alertes répondent avec des boutons, /stop propose la réactivation', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    const cmd = (id, text) => ({ update_id: id, message: { text, from: { id: 42, language_code: 'fr' }, chat: { id: 4242, type: 'private' } } });
    await a.handleUpdate(cmd(1, '/start'));
    assert.ok(sent[0].text.includes('Bienvenue'), 'accueil /start');
    assert.ok(sent[0].text.includes('18+'), 'mention 18+ conservée');
    const kb0 = sent[0].reply_markup.inline_keyboard.flat();
    assert.ok(kb0.some((b) => b.callback_data === 'tv:tog'), 'bouton activation présent');
    assert.equal(a.getSubscription('42').actif, false, '/start n’active toujours pas');

    await a.handleUpdate(cmd(2, '/alertes'));
    assert.equal(a.getSubscription('42').actif, true);
    assert.ok(sent[1].text.includes('Alertes activées'));
    const kb1 = sent[1].reply_markup.inline_keyboard.flat();
    assert.ok(kb1.some((b) => b.callback_data === 'tv:follows'));
    assert.ok(kb1.some((b) => b.callback_data === 'tv:set'));
    assert.ok(kb1.some((b) => b.callback_data === 'tv:test'));

    await a.handleUpdate(cmd(3, '/stop'));
    assert.equal(a.getSubscription('42'), null, '/stop supprime toujours');
    const kb2 = sent[2].reply_markup.inline_keyboard.flat();
    assert.ok(kb2.some((b) => b.callback_data === 'tv:tog' && b.text.includes('Activer')), 'réactivation en un tap après /stop');

    // Lien profond ?start=alertes : lie le chat et active en un seul message.
    await a.handleUpdate(cmd(4, '/start alertes'));
    const deepSub = a.getSubscription('42');
    assert.equal(deepSub.actif, true, 'start=alertes active les alertes');
    assert.equal(deepSub.chat_id, '4242', 'start=alertes lie le chat');
    assert.ok(sent[3].text.includes('Alertes activées'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('menu chat : bascule activation par bouton en conservant les réglages', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('42', '4242', {}, 'fr');
    a.updateRules('42', { dailyCap: 20, followedObservatoire: [{ lg: 'Ligue A', min: 'all' }] });
    const cb = (id, data) => ({ update_id: id, callback_query: { id: `cb${id}`, data, from: { id: 42 }, message: { message_id: 900, chat: { id: 4242, type: 'private' } } } });
    const edits = () => sent.filter((m) => m.method === 'editMessageText');
    const answers = () => sent.filter((m) => m.method === 'answerCallbackQuery');

    await a.handleUpdate(cb(10, 'tv:tog'));
    assert.equal(a.getSubscription('42').actif, false, 'tap couper');
    assert.ok(answers().at(-1).text.includes('coupées'));
    assert.ok(edits().at(-1).text.includes('Alertes coupées'));

    await a.handleUpdate(cb(11, 'tv:tog'));
    const sub = a.getSubscription('42');
    assert.equal(sub.actif, true, 'tap activer');
    assert.equal(a.rulesFor(sub).dailyCap, 20, 'plafond conservé');
    assert.equal(a.rulesFor(sub).followedObservatoire.length, 1, 'suivis conservés');
    assert.ok(edits().at(-1).text.includes('Suivis : 1'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('menu chat : liste des suivis, détail, confirmation de retrait, index invalide', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('42', '4242', {}, 'fr');
    a.updateRules('42', {
      followedObservatoire: [
        { lg: 'ANGLETERRE : Premier League', min: 'all' },
        { cfg: '1 | Oui | 1 | G2', mk: 'btts', min: 'mid' },
      ],
    });
    const cb = (id, data) => ({ update_id: id, callback_query: { id: `cb${id}`, data, from: { id: 42 }, message: { message_id: 901, chat: { id: 4242, type: 'private' } } } });
    const edits = () => sent.filter((m) => m.method === 'editMessageText');

    await a.handleUpdate(cb(20, 'tv:follows'));
    let kb = edits().at(-1).reply_markup.inline_keyboard.flat();
    assert.ok(kb.some((b) => b.callback_data === 'tv:det:0' && b.text.includes('Premier League')));
    assert.ok(kb.some((b) => b.callback_data === 'tv:det:1' && b.text.includes('BTTS')));

    await a.handleUpdate(cb(21, 'tv:det:1'));
    assert.ok(edits().at(-1).text.includes('Modérée et +'), 'détail avec intensité du suivi');
    kb = edits().at(-1).reply_markup.inline_keyboard.flat();
    assert.ok(kb.some((b) => b.callback_data === 'tv:rm:1'));

    await a.handleUpdate(cb(22, 'tv:det:9'));
    assert.ok(edits().at(-1).text.includes('Mes suivis'), 'index invalide → retour liste');
    assert.equal(a.rulesFor(a.getSubscription('42')).followedObservatoire.length, 2, 'rien retiré');

    await a.handleUpdate(cb(23, 'tv:rm:0'));
    kb = edits().at(-1).reply_markup.inline_keyboard.flat();
    assert.ok(kb.some((b) => b.callback_data === 'tv:rmok:0'), 'confirmation en deux temps');

    await a.handleUpdate(cb(24, 'tv:rmok:0'));
    const restants = a.rulesFor(a.getSubscription('42')).followedObservatoire;
    assert.equal(restants.length, 1);
    assert.equal(restants[0].cfg, '1 | Oui | 1 | G2', 'le second suivi survit');
    assert.ok(sent.filter((m) => m.method === 'answerCallbackQuery').at(-1).text.includes('retiré'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('menu chat : réglages (mode suivis, heures calmes, plafond cyclique) et message test', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('42', '4242', {}, 'fr');
    const cb = (id, data) => ({ update_id: id, callback_query: { id: `cb${id}`, data, from: { id: 42 }, message: { message_id: 902, chat: { id: 4242, type: 'private' } } } });
    const rules = () => a.rulesFor(a.getSubscription('42'));

    await a.handleUpdate(cb(30, 'tv:setonly'));
    assert.equal(rules().onlyFollowedObservatoire, true);
    await a.handleUpdate(cb(31, 'tv:setonly'));
    assert.equal(rules().onlyFollowedObservatoire, false);
    await a.handleUpdate(cb(32, 'tv:setquiet'));
    assert.equal(rules().quietHours, true);
    await a.handleUpdate(cb(33, 'tv:setobs'));
    assert.equal(rules().observatoire, false);
    await a.handleUpdate(cb(34, 'tv:setcap'));
    assert.equal(rules().dailyCap, 20, 'cycle 10 → 20');
    await a.handleUpdate(cb(35, 'tv:setcap'));
    assert.equal(rules().dailyCap, 50);
    await a.handleUpdate(cb(36, 'tv:setcap'));
    assert.equal(rules().dailyCap, 5, 'cycle bouclé');

    const before = sent.length;
    await a.handleUpdate(cb(37, 'tv:test'));
    const news = sent.slice(before);
    assert.ok(news.some((m) => m.text && m.text.includes('Message test')), 'message de test réellement envoyé');
    assert.ok(news.some((m) => m.method === 'answerCallbackQuery' && m.text.includes('envoyé')), 'accusé bouton');
    assert.equal(news.filter((m) => m.method === 'editMessageText').length, 0, 'le menu ne se ferme pas sur le test');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('menu chat : groupe ignoré, update_id dupliqué ignoré, abonné inconnu renvoyé au menu', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('42', '4242', {}, 'fr');
    const cbGroup = { update_id: 40, callback_query: { id: 'cbg', data: 'tv:tog', from: { id: 42 }, message: { message_id: 5, chat: { id: -100, type: 'group' } } } };
    const rG = await a.handleUpdate(cbGroup);
    assert.equal(rG.ignored, 'chat non privé');
    assert.equal(a.getSubscription('42').actif, true, 'aucun toggle en groupe');
    assert.equal(sent.filter((m) => m.method === 'editMessageText').length, 0);

    const cb = (id, data, fromId = 42) => ({ update_id: id, callback_query: { id: `cb${id}`, data, from: { id: fromId }, message: { message_id: 903, chat: { id: 4242, type: 'private' } } } });
    await a.handleUpdate(cb(41, 'tv:tog'));
    assert.equal(a.getSubscription('42').actif, false);
    const dup = await a.handleUpdate(cb(41, 'tv:tog'));
    assert.equal(dup.duplicate, true, 'même update_id : ignoré');
    assert.equal(a.getSubscription('42').actif, false);

    const stranger = await a.handleUpdate(cb(42, 'tv:follows', 777));
    assert.equal(stranger.handled, true);
    assert.equal(a.getSubscription('777'), null, 'aucun abonné créé par un tap de consultation');
    const lastEdit = sent.filter((m) => m.method === 'editMessageText').at(-1);
    assert.ok(lastEdit.text.includes('Bienvenue'), 'écran d’accueil invitation');
    assert.ok(lastEdit.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'tv:tog'), 'bouton d’activation proposé');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stats d’alerte : agrégats configuration/ligue/marchés depuis les matchs joués', async () => {
  const { aggregateAlertStats } = await import('../src/telegramAlerts.js');
  const past = (fixtureId, hs, as, hHt, aHt) => labObs({
    fixtureId,
    date: '2026-11-20',
    results: { homeScore: hs, awayScore: as, homeHt: hHt, awayHt: aHt },
    markets: {
      '1x2': [
        { label: '1', probPct: 60, consensusOdds: 1.7 },
        { label: 'X', probPct: 25, consensusOdds: 4 },
        { label: '2', probPct: 15, consensusOdds: 6 },
      ],
      btts: [
        { label: 'Oui', probPct: 60, consensusOdds: 1.6 },
        { label: 'Non', probPct: 40, consensusOdds: 2.2 },
      ],
    },
  });
  const agg = aggregateAlertStats([
    past(901, 2, 0, 1, 0), // 1X2 favori 1 ✓, BTTS Oui ✗
    past(902, 1, 1, 0, 0), // 1X2 favori 1 ✗ (X), BTTS Oui ✓
    past(903, 0, 2, 0, 1), // 1X2 favori 1 ✗ (2), BTTS Oui ✗
    labObs({ fixtureId: 904 }), // à venir : ignoré
  ]);
  const cfg = agg.byConfig['1 | Oui | ? | G2'];
  assert.equal(cfg.n, 3);
  assert.equal(cfg.h, 1, 'un seul favori 1X2 confirmé (2-0)');
  assert.ok(Math.abs(cfg.brierSum - 0.88) < 1e-9, `Brier cumulé ${cfg.brierSum}`);
  assert.equal(agg.byLeague['Ligue A'].n, 3);
  assert.equal(agg.byLeague['Ligue A'].h, 1);
  assert.deepEqual(agg.byMarket['1x2'], { n: 3, h: 1 });
  assert.deepEqual(agg.byMarket.btts, { n: 3, h: 1 });
  assert.deepEqual(cfg.roiByMarket['1x2'], { staked: 3, profit: -1.3 });
  assert.deepEqual(cfg.roiByMarket.btts, { staked: 3, profit: -1.4 });
});

test('stats d’alerte : le message joint configuration, ligue, marchés, concordance et intensité', async () => {
  const { aggregateAlertStats } = await import('../src/telegramAlerts.js');
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    const history = Array.from({ length: 20 }, (_, i) => labObs({
      fixtureId: 1000 + i,
      date: '2026-11-20',
      results: { homeScore: i < 15 ? 2 : 0, awayScore: i < 15 ? 0 : 1, homeHt: 1, awayHt: 0 },
    }));
    const stats = aggregateAlertStats(history);
    const upcoming = labObs({
      fixtureId: 2000,
      concordance: { convergences: 4, neutrals: 1, contradictions: 1, unavailable: 0 },
      markets: {
        '1x2': [{ label: '1', probPct: 62 }, { label: 'X', probPct: 24 }, { label: '2', probPct: 14 }],
        btts: [{ label: 'Oui', probPct: 65 }, { label: 'Non', probPct: 35 }],
        'half-time': [{ label: '1', probPct: 50 }, { label: 'X', probPct: 30 }, { label: '2', probPct: 20 }],
        'over-under-1-5': [{ label: 'Over', probPct: 70 }, { label: 'Under', probPct: 30 }],
        'over-under-2-5': [{ label: 'Under', probPct: 55 }, { label: 'Over', probPct: 45 }],
        'over-under-3-5': [{ label: 'Under', probPct: 75 }, { label: 'Over', probPct: 25 }],
      },
    });
    const r = await a.evaluateLabAndSend({ observations: [upcoming], nowMs: NOW, stats });
    assert.equal(r.envoyees, 1);
    const text = sent[0].text;
    assert.ok(text.includes('Statistiques'), 'bloc stats présent');
    assert.ok(text.includes('Configuration : taux 75 % (20 joués)'), `ligne configuration: ${text}`);
    assert.ok(text.includes('Ligue : taux 75 % (20 joués)'));
    assert.ok(text.includes('Marchés :'), 'favoris des six marchés');
    assert.ok(text.includes('1X2 1·62%'));
    assert.ok(text.includes('BTTS Oui·65%'));
    assert.ok(text.includes('+2,5 Under·55%'));
    assert.ok(text.includes('Concordance : 4 convergences · 1 neutre · 1 contradiction'));
    assert.ok(text.includes('Intensité : forte'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stats d’alerte : sans instantané, le bloc marché/concordance reste et rien n’est inventé', async () => {
  const { dir, calibration } = makeCalibration();
  try {
    const sent = [];
    const a = new TelegramAlerts({ cfg: {}, calibration, sendMessage: async (m) => sent.push(m) });
    a.subscribe('u1', 'chat1');
    const upcoming = labObs({ fixtureId: 2001, concordance: { convergences: 2, neutrals: 1, contradictions: 0, unavailable: 0 } });
    await a.evaluateLabAndSend({ observations: [upcoming], nowMs: NOW });
    assert.equal(sent.length, 1);
    assert.ok(sent[0].text.includes('Marchés :'));
    assert.ok(sent[0].text.includes('Concordance'));
    assert.ok(!sent[0].text.includes('Configuration : taux'), 'pas d’historique inventé sans instantané');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
