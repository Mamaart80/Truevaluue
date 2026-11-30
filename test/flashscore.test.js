import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LAB_REQUIRED_MARKETS,
  createFlashscoreClient,
  hasLabMarkets,
  normalizeOddsPayload,
  parseFeed,
  parseHalfTimeScore,
} from '../src/flashscore.js';

const FEED = [
  'ZA÷ENGLAND: Premier League¬ZEE÷abc',
  'AA÷evt1¬AD÷1796000000¬AB÷3¬AE÷Home FC¬AF÷Away FC¬AG÷2¬AH÷1',
  'AA÷evt3¬AD÷1796007200¬AB÷1¬AE÷Future¬AF÷Later¬AG÷0¬AH÷0',
  'ZA÷BRAZIL: Serie A¬ZEE÷xyz',
  'AA÷evt2¬AD÷1796003600¬AB÷3¬AE÷Botafogo¬AF÷Flamengo¬AG÷1¬AH÷1',
].join('~') + '~';

const SUI = 'AC÷1st Half¬IG÷1¬IH÷0¬~AC÷2nd Half¬IG÷1¬IH÷1¬~';

function item(value, extra = {}) {
  return {
    value: String(value),
    opening: String(value),
    active: true,
    handicap: { value: '' },
    selection: null,
    bothTeamsToScore: null,
    winner: null,
    score: null,
    eventParticipantId: null,
    result: null,
    ...extra,
  };
}

function payload() {
  const hda = (bookmakerId, scope, home, draw, away) => ({
    bookmakerId,
    bettingType: 'HOME_DRAW_AWAY',
    bettingScope: scope,
    odds: [
      item(home, { eventParticipantId: 'H' }),
      item(away, { eventParticipantId: 'A' }),
      item(draw),
    ],
  });
  return {
    data: {
      findOddsByEventId: {
        eventId: 'evt1',
        settings: {
          bookmakers: [
            { bookmaker: { id: 141, name: 'Betclic.fr' } },
            { bookmaker: { id: 264, name: 'Winamax' } },
          ],
        },
        odds: [
          hda(141, 'FULL_TIME', 2.0, 3.2, 4.0),
          hda(264, 'FULL_TIME', 1.9, 3.5, 4.4),
          hda(141, 'FIRST_HALF', 2.6, 2.1, 4.2),
          hda(264, 'FIRST_HALF', 2.7, 2.05, 4.0),
          {
            bookmakerId: 141,
            bettingType: 'BOTH_TEAMS_TO_SCORE',
            bettingScope: 'FULL_TIME',
            odds: [item(1.8, { bothTeamsToScore: true }), item(2.0, { bothTeamsToScore: false })],
          },
          {
            bookmakerId: 141,
            bettingType: 'OVER_UNDER',
            bettingScope: 'FULL_TIME',
            odds: [1.5, 2.5, 3.5].flatMap((line) => [
              item(1.8, { selection: 'OVER', handicap: { value: String(line) } }),
              item(2.0, { selection: 'UNDER', handicap: { value: String(line) } }),
            ]),
          },
        ],
      },
    },
  };
}

function response(body, status = 200, headers = {}) {
  return {
    status,
    ok: status === 200,
    headers: { get: (name) => headers[String(name).toLowerCase()] ?? null },
    text: async () => body,
  };
}

function fakeFetch({ statusPlan = [] } = {}) {
  const calls = [];
  let oddsAttempts = 0;
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/f_1_')) return response(FEED);
    if (url.includes('df_sui')) return response(SUI);
    if (url.includes('pq_graphql')) {
      oddsAttempts += 1;
      const planned = statusPlan[oddsAttempts - 1];
      if (planned && planned !== 200) return response('', planned, { 'retry-after': '0' });
      return response(JSON.stringify(payload()));
    }
    return response('', 404);
  };
  return { fetchImpl, calls, oddsAttempts: () => oddsAttempts };
}

const baseCfg = {
  flashscoreEnabled: true,
  flashscoreDelayMs: 0,
  flashscoreRetryBaseMs: 0,
};

test('Flashscore : parseur du feed (compétition, statuts, scores)', () => {
  const matches = parseFeed(FEED);
  assert.equal(matches.length, 3);
  const [first, upcoming, brazil] = matches;
  assert.equal(first.league, 'ENGLAND: Premier League');
  assert.equal(first.home, 'Home FC');
  assert.equal(first.homeScore, 2);
  assert.equal(first.awayScore, 1);
  assert.equal(upcoming.status, '1');
  assert.equal(upcoming.homeScore, null, 'les 0-0 à venir ne sont pas des résultats');
  assert.equal(brazil.league, 'BRAZIL: Serie A');
  assert.equal(brazil.homeScore, 1);
});

test('Flashscore : score mi-temps lu sur la 1re période', () => {
  assert.deepEqual(parseHalfTimeScore(SUI), { home: 1, away: 0 });
  assert.equal(parseHalfTimeScore('AC÷2nd Half¬IG÷1¬IH÷1'), null);
});

test('Flashscore : un match doit couvrir les six marchés Lab', () => {
  const complete = normalizeOddsPayload(payload()).markets;
  assert.equal(hasLabMarkets(complete), true);
  assert.deepEqual(Object.keys(complete).sort(), [...LAB_REQUIRED_MARKETS].sort());

  const partial = normalizeOddsPayload(payload()).markets;
  delete partial['over-under-3-5'];
  assert.equal(hasLabMarkets(partial), false);
  assert.equal(hasLabMarkets({}), false);
});

test('Flashscore : agrégation des bookmakers en une cote par issue', () => {
  const { markets, bookmakers, entries } = normalizeOddsPayload(payload());
  assert.equal(entries, 6);
  assert.deepEqual(bookmakers, ['Betclic.fr', 'Winamax']);

  const oneXtwo = markets['1x2'];
  assert.deepEqual(oneXtwo.map((s) => s.label), ['1', 'X', '2']);
  assert.equal(oneXtwo[0].consensusOdds, 1.95);
  assert.equal(oneXtwo[1].consensusOdds, 3.35);
  assert.equal(oneXtwo[2].consensusOdds, 4.2);
  assert.deepEqual(oneXtwo[0].oddsByBookmaker, { 'Betclic.fr': 2, Winamax: 1.9 });

  assert.equal(markets['half-time'][0].consensusOdds, 2.65);
  assert.deepEqual(markets.btts.map((s) => s.label), ['Oui', 'Non']);
  assert.deepEqual(markets['over-under-2-5'].map((s) => s.label), ['Over', 'Under']);
  assert.equal(markets['over-under-1-5'].length, 2);
  assert.equal(markets['over-under-3-5'].length, 2);
});

test('Flashscore : désactivé sans opt-in explicite', async () => {
  const client = createFlashscoreClient({ cfg: { flashscoreEnabled: false } });
  assert.equal(client.enabled, false);
  await assert.rejects(() => client.collectDaily('2026-11-30'), /FLASHSCORE_ENABLED/);
});

test('Flashscore : collecte J-1 avec cotes, score final et mi-temps', async () => {
  const { fetchImpl, calls } = fakeFetch();
  const client = createFlashscoreClient({ cfg: baseCfg, fetchImpl });
  const report = await client.collectDaily('2026-11-30');

  assert.equal(report.matches, 3);
  assert.equal(report.events, 3, 'plus de filtre de compétition : le match brésilien est inclus');
  assert.equal(report.withOdds, 3);
  assert.equal(report.skipped, 0);
  assert.equal(report.calls, 6, 'feed + 3 cotes + 2 scores mi-temps');
  assert.deepEqual(report.warnings, []);
  assert.equal(calls.filter((url) => url.includes('df_sui')).length, 2);
  assert.equal(calls.filter((url) => url.includes('geoIpCode=FR')).length, 3);

  const finished = report.fixtureData.find((f) => f.id === 'evt1');
  assert.equal(finished.homeScore, 2);
  assert.equal(finished.awayScore, 1);
  assert.equal(finished.homeHt, 1);
  assert.equal(finished.awayHt, 0);

  const upcoming = report.fixtureData.find((f) => f.id === 'evt3');
  assert.equal(upcoming.homeScore, null);
  assert.equal(upcoming.homeHt, null);

  const odds = report.oddsData.find((o) => o.fixtureId === 'evt1');
  assert.equal(odds.markets['1x2'].length, 3);
  assert.equal(odds.markets['half-time'].length, 3);
  assert.equal(odds.markets.btts.length, 2);
  assert.equal(odds.markets['over-under-3-5'].length, 2);
  assert.ok(report.oddsData.some((o) => o.fixtureId === 'evt2'), 'aucun plafond de matchs');
});

test('Flashscore : collecte par lots avec curseur', async () => {
  const { fetchImpl } = fakeFetch();
  const cfg = { ...baseCfg, random: () => 0.5 };
  const client = createFlashscoreClient({ cfg, fetchImpl });

  const first = await client.collectDaily('2026-11-30', { offset: 0, limit: 2 });
  assert.equal(first.total, 3);
  assert.equal(first.events, 2);
  assert.equal(first.offset, 0);
  assert.equal(first.nextOffset, 2);
  assert.equal(first.complete, false);

  const second = await client.collectDaily('2026-11-30', { offset: 2, limit: 2 });
  assert.equal(second.events, 1);
  assert.equal(second.nextOffset, 3);
  assert.equal(second.complete, true);

  const ids = [...first.oddsData, ...second.oddsData].map((o) => o.fixtureId).sort();
  assert.deepEqual(ids, ['evt1', 'evt2', 'evt3'], 'les lots se complètent sans doublon ni trou');

  const beyond = await client.collectDaily('2026-11-30', { offset: 3, limit: 5 });
  assert.equal(beyond.events, 0);
  assert.equal(beyond.complete, true, 'un curseur en fin de feed clôt la journée');
});

test('Flashscore : un 429 est réessayé, un 403 coupe la collecte 30 min', async () => {
  const retried = fakeFetch({ statusPlan: [429, 200] });
  const client = createFlashscoreClient({ cfg: baseCfg, fetchImpl: retried.fetchImpl });
  const report = await client.collectDaily('2026-11-30');
  assert.equal(retried.oddsAttempts(), 4, '1er match réessayé puis 2 autres matchs');
  assert.equal(report.withOdds, 3);

  const blocked = createFlashscoreClient({
    cfg: baseCfg,
    fetchImpl: async () => response('', 403),
  });
  await assert.rejects(() => blocked.collectDaily('2026-11-30'), /403/);
  assert.equal(blocked.status().blocked, true);
  await assert.rejects(() => blocked.collectDaily('2026-11-30'), /suspendue/);
});

test('Flashscore : une cote rejetée est signalée sans interrompre la date', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('/f_1_')) return response(FEED);
    if (url.includes('pq_graphql')) return response('', 400);
    return response(SUI);
  };
  const client = createFlashscoreClient({ cfg: baseCfg, fetchImpl });
  const report = await client.collectDaily('2026-11-30');
  assert.equal(report.withOdds, 0);
  assert.equal(report.noOdds, 3);
  assert.equal(report.warnings.length, 3);
  assert.match(report.warnings[0], /HTTP 400/);
});

test('Flashscore : un match sans les six marchés est écarté sans appel mi-temps', async () => {
  const sparse = payload();
  delete sparse.data.findOddsByEventId.odds;
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/f_1_')) return response(FEED);
    if (url.includes('pq_graphql')) return response(JSON.stringify(sparse));
    return response(SUI);
  };
  const client = createFlashscoreClient({ cfg: baseCfg, fetchImpl });
  const report = await client.collectDaily('2026-11-30');
  assert.equal(report.events, 3);
  assert.equal(report.skipped, 3);
  assert.equal(report.withOdds, 0);
  assert.equal(report.calls, 4, 'feed + 3 cotes, aucun df_sui');
  assert.equal(calls.filter((url) => url.includes('df_sui')).length, 0);
  assert.match(report.warnings[0], /marchés Lab incomplets/);
});
