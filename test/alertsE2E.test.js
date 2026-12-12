// Bout en bout alertes reconstruites de zéro : flux utilisateur complet
// Mini App (auth session) -> activation refusée sans chat -> commande bot
// /alertes (webhook, seul détenteur du chat_id) -> activation Mini App ->
// synchronisation des suivis -> envoi par le tick (cron) -> anti-doublon,
// plafond, heures calmes, /stop. Aucun réseau réel : sendMessage injecté,
// serveur local sur port éphémère.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server.js';
import { signSessionToken } from '../src/auth.js';
import { CalibrationStore } from '../src/calibration.js';
import { TelegramAlerts } from '../src/telegramAlerts.js';

const NOW = Date.parse('2026-11-25T12:00:00Z'); // midi Paris (hiver UTC+1 -> 13h)

function obs(over = {}) {
  const d = new Date(NOW);
  const iso = d.toISOString();
  return {
    fixtureId: 777, date: iso.slice(0, 10), league: 'FRANCE: Ligue 1',
    home: 'Paris FC', away: 'Lens', intensity: 'forte',
    signature: { code: '1 | Oui | 1 | G3', complet: true },
    markets: { '1x2': [{ label: '1', probPct: 61 }, { label: 'X', probPct: 25 }, { label: '2', probPct: 14 }] },
    results: { homeScore: null, awayScore: null },
    firstCapturedAt: new Date(NOW - 30 * 60000).toISOString(),
    ...over,
  };
}

async function boot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-alerts-e2e-'));
  const calibration = new CalibrationStore(path.join(dir, 'observations.json'));
  const sent = [];
  const alerts = new TelegramAlerts({
    cfg: { telegramBotUsername: 'truvaluebot', alertDailyCap: 10 },
    calibration,
    sendMessage: async (m) => { sent.push(m); },
  });
  const app = createApp({
    cfg: { port: 0, adminPasscode: 'test-admin-secret-123', paymentsEnabled: 0, telegramBotToken: '', telegramBotUsername: 'truvaluebot', flashscoreEnabled: false, historiqueEnabled: false },
    calibration, alerts,
  });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const tokenFor = (uid) => signSessionToken({ role: 'user', telegramUserId: uid, lang: 'fr' });
  const api = (uid, method, body) => fetch(`${base}/api/v2/alertes`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenFor(uid)}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const botCommand = (uid, chatId, text) => alerts.handleUpdate({
    message: { text, from: { id: uid, language_code: 'fr' }, chat: { id: chatId } },
  });
  return { alerts, sent, api, botCommand, base };
}

test('E2E alertes : du /alertes bot à l’alerte reçue une seule fois', async (t) => {
  const { alerts, sent, api, botCommand } = await boot(t);

  // 1. Sans /alertes au bot : la Mini App ne peut pas activer (pas de chat connu).
  let res = await api('42', 'POST', { actif: true });
  assert.equal(res.status, 409);

  // 2. L'utilisateur parle au bot : /alertes lie le chat ET active.
  const cmd = await botCommand(42, 424242, '/alertes');
  assert.equal(cmd.handled, true);
  assert.equal(alerts.getSubscription('42')?.chat_id, '424242');
  assert.equal(alerts.getSubscription('42')?.actif, true);
  assert.equal(sent.length, 1, 'message de confirmation bot');
  assert.match(sent[0].text, /Alertes activées/);

  // 3. La Mini App lit le statut : chat connu, lien bot présent.
  res = await api('42', 'GET');
  const st = await res.json();
  assert.equal(st.chat_id_connu, true);
  assert.equal(st.actif, true);
  assert.equal(st.bot_url, 'https://t.me/truvaluebot');

  // 4. Suivi synchronisé depuis la Mini App (onlyFollowed + périmètre).
  res = await api('42', 'POST', { regles: { onlyFollowedObservatoire: true, followedObservatoire: [{ cfg: '1 | Oui | 1 | G3', min: 'all' }] } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).actif, true, 'sync des suivis ne désactive pas');

  // 5. Tick cron : la nouveauté éligible et suivie part une fois.
  sent.length = 0;
  const r1 = await alerts.evaluateLabAndSend({ observations: [obs()], nowMs: NOW });
  assert.equal(r1.envoyees, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, '424242');
  assert.match(sent[0].text, /Paris FC/);
  assert.match(sent[0].text, /Aucun gain garanti|18\+/);

  // 6. Deuxième tick : aucun doublon.
  const r2 = await alerts.evaluateLabAndSend({ observations: [obs()], nowMs: NOW });
  assert.equal(r2.envoyees, 0);
  assert.equal(sent.length, 1);

  // 7. Hors périmètre suivi : rien.
  const r3 = await alerts.evaluateLabAndSend({ observations: [obs({ fixtureId: 778, home: 'Autre', signature: { code: '2 | Non | X | G2', complet: true } })], nowMs: NOW });
  assert.equal(r3.envoyees, 0);

  // 8. /stop coupe tout, immédiatement et pour les ticks suivants.
  await botCommand(42, 424242, '/stop');
  assert.equal(alerts.getSubscription('42'), null);
  const r4 = await alerts.evaluateLabAndSend({ observations: [obs({ fixtureId: 779, home: 'Tardif' })], nowMs: NOW });
  assert.equal(r4.envoyees, 0);
});

test('E2E alertes : plafond quotidien, heures calmes et opt-out', async (t) => {
  const { alerts, sent, botCommand } = await boot(t);
  await botCommand(7, 7007, '/alertes');
  sent.length = 0;

  // Plafond 1/jour : deux nouveautés, un seul envoi.
  alerts.updateRules('7', { dailyCap: 1, quietHours: false });
  const many = [obs({ fixtureId: 1, home: 'A' }), obs({ fixtureId: 2, home: 'B' })];
  const r = await alerts.evaluateLabAndSend({ observations: many, nowMs: NOW });
  assert.equal(r.envoyees, 1);
  assert.equal(sent.length, 1);

  // Heures calmes : à 23 h Paris, plafond relevé, nouvel abonné -> rien.
  await botCommand(8, 8008, '/alertes');
  alerts.updateRules('8', { dailyCap: 10, quietHours: true });
  sent.length = 0;
  const night = Date.parse('2026-11-25T22:30:00Z'); // 23h30 Paris
  const rn = await alerts.evaluateLabAndSend({ observations: [obs({ fixtureId: 3, home: 'Nuit', firstCapturedAt: new Date(night - 60000).toISOString(), date: '2026-11-25' })], nowMs: night });
  assert.equal(rn.envoyees, 0, 'aucun envoi pendant les heures calmes');
  assert.equal(sent.length, 0);

  // Opt-out Observatoire.
  alerts.updateRules('8', { quietHours: false, observatoire: false });
  const ro = await alerts.evaluateLabAndSend({ observations: [obs({ fixtureId: 4, home: 'OptOut' })], nowMs: NOW });
  assert.equal(ro.envoyees, 0);
});

test('E2E alertes : /start sans activer, activation Mini App ensuite', async (t) => {
  const { alerts, sent, api, botCommand } = await boot(t);
  await botCommand(99, 9909, '/start');
  const sub = alerts.getSubscription('99');
  assert.equal(sub?.chat_id, '9909');
  assert.equal(sub?.actif, false, '/start lie le chat sans activer');

  // Tick : inactif -> rien.
  const r0 = await alerts.evaluateLabAndSend({ observations: [obs()], nowMs: NOW });
  assert.equal(r0.envoyees, 0);

  // Activation via Mini App (chat connu).
  const res = await api('99', 'POST', { actif: true });
  assert.equal(res.status, 200);
  sent.length = 0;
  const r1 = await alerts.evaluateLabAndSend({ observations: [obs()], nowMs: NOW });
  assert.equal(r1.envoyees, 1);
});

test('E2E alertes : webhook sans secret est rejeté par le worker', async (t) => {
  // Le worker exige le secret partagé sur /api/billing/telegram-webhook.
  const { base } = await boot(t);
  const res = await fetch(`${base}/api/billing/telegram-webhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: { text: '/alertes' } }),
  });
  assert.ok([401, 403, 404, 503].includes(res.status), `webhook sans secret configuré refusé (reçu ${res.status})`);
});
