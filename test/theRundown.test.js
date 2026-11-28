import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createTheRundownClient, normalizeRundownEvent, sidesFromMarket } from '../src/theRundown.js';

function event() {
  const team = (id, name, home) => ({ team_id: id, name, is_home: home, is_away: !home });
  const price = (p) => ({ price: p, is_main_line: true, updated_at: '2026-11-27T19:00:00Z' });
  return {
    event_id: 'r1',
    event_date: '2026-11-27T20:00:00Z',
    sport_id: 11,
    teams: [team(2, 'Away FC', false), team(1, 'Home FC', true)],
    schedule: { league_name: 'Premier League', event_name: 'Home FC vs Away FC' },
    score: {
      event_status: 'STATUS_FINAL',
      score_home: 2,
      score_away: 1,
      score_home_by_period: [1],
      score_away_by_period: [0],
      updated_at: '2026-11-27T21:55:00Z',
    },
    markets: [
      {
        market_id: 1,
        period_id: 0,
        participants: [
          { id: 1, type: 'TYPE_TEAM', name: 'Home FC', lines: [{ value: '', prices: { 19: price(150), 3: price(140) } }] },
          { id: 2, type: 'TYPE_TEAM', name: 'Away FC', lines: [{ value: '', prices: { 19: price(280), 3: price(260) } }] },
          { id: 0, type: 'TYPE_RESULT', name: 'Draw', lines: [{ value: '', prices: { 19: price(250), 3: price(240) } }] },
        ],
      },
      {
        market_id: 4,
        period_id: 0,
        participants: [
          { id: 1, type: 'TYPE_TEAM', name: 'Home FC', lines: [{ value: '', prices: { 19: price(130) } }] },
          { id: 2, type: 'TYPE_TEAM', name: 'Away FC', lines: [{ value: '', prices: { 19: price(300) } }] },
          { id: 0, type: 'TYPE_RESULT', name: 'Draw', lines: [{ value: '', prices: { 19: price(260) } }] },
        ],
      },
      {
        market_id: 3,
        period_id: 0,
        participants: [
          { id: 0, type: 'TYPE_RESULT', name: 'Over', lines: [{ value: '2.5', prices: { 19: price(-120) } }, { value: '1.5', prices: { 19: price(-200) } }] },
          { id: 1, type: 'TYPE_RESULT', name: 'Under', lines: [{ value: '2.5', prices: { 19: price(100) } }, { value: '1.5', prices: { 19: price(160) } }] },
        ],
      },
    ],
  };
}

test('TheRundown : désactivé sans clé', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-rd-'));
  const client = createTheRundownClient({ cfg: {}, dataDir: dir, delayMs: 0 });
  assert.equal(client.enabled, false);
  await assert.rejects(() => client.events('2026-11-27', 11), /THERUNDOWN_API_KEY/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('TheRundown : normalisation 1X2, mi-temps, O/U et scores', () => {
  const n = normalizeRundownEvent(event());
  assert.equal(n.home, 'Home FC');
  assert.equal(n.away, 'Away FC');
  assert.equal(n.homeScore, 2);
  assert.equal(n.homeHt, 1);
  assert.deepEqual(n.markets['1x2'].map((s) => s.label).sort(), ['1', '2', 'X']);
  assert.deepEqual(n.markets['half-time'].map((s) => s.label).sort(), ['1', '2', 'X']);
  assert.equal(n.markets['over-under-2-5'][0].label, 'Over');
  assert.equal(n.markets['over-under-1-5'][0].oddsByBookmaker['19'], 1.5);
  assert.equal(n.markets.btts, undefined);
});

test('TheRundown : sentinelles hors-jeu ignorées', () => {
  const ev = event();
  ev.markets[0].participants[0].lines[0].prices['19'].price = 0.0001;
  ev.markets[0].participants[0].lines[0].prices['3'].price = 0.0001;
  const sides = sidesFromMarket(ev, 1, (p) => (p.name === 'Home FC' ? '1' : null));
  assert.deepEqual(sides, []);
});

test('TheRundown : collecte quotidienne et quota', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-rd-'));
  const headers = new Map([
    ['x-datapoints-remaining', '18000'],
    ['x-datapoints-used', '2000'],
    ['x-datapoints-limit', '20000'],
    ['x-datapoints-period', 'day'],
  ]);
  const fetchImpl = async () => ({ ok: true, status: 200, headers, json: async () => ({ events: [event()] }) });
  const client = createTheRundownClient({
    cfg: { theRundownKey: 'cle-test', theRundownSports: [11] },
    dataDir: dir,
    fetchImpl,
    delayMs: 0,
  });
  const report = await client.collectDaily('2026-11-27');
  assert.equal(report.events, 1);
  assert.equal(report.withOdds, 1);
  assert.equal(report.oddsData[0].markets['1x2'].length, 3);
  assert.equal(report.quota.remaining, 18000);
  assert.equal(report.calls, 1);
  assert.deepEqual(report.warnings, []);
  fs.rmSync(dir, { recursive: true, force: true });
});
