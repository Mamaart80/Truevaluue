import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LAB_REQUIRED_MARKETS,
  createFlashscoreClient,
  discoverFeedSign,
  discoverOddsHash,
  discoverSourceConfig,
  extractSourceConfig,
  extractFeedSign,
  extractOddsComparisonHash,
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

const HALF_FULL = ['1/1', '1/X', '1/2', 'X/1', 'X/X', 'X/2', '2/1', '2/X', '2/2'];
function halfFullEntry(bookmakerId, values) {
  return {
    bookmakerId,
    bettingType: 'HALF_FULL_TIME',
    bettingScope: 'FULL_TIME',
    odds: HALF_FULL.map((winner, i) => item(values[i], { winner })),
  };
}

const CORRECT_SCORE = Array.from({ length: 5 }, (_, h) => Array.from({ length: 5 }, (_, a) => `${h}:${a}`)).flat();
function correctScoreEntry(bookmakerId, values, { inactive = new Set(), tail = false } = {}) {
  const odds = CORRECT_SCORE.map((score, i) => item(values[i], { score, active: !inactive.has(score) }));
  if (tail) odds.push(item(50, { score: '5:0' }));
  return { bookmakerId, bettingType: 'CORRECT_SCORE', bettingScope: 'FULL_TIME', odds };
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
          halfFullEntry(141, [5, 7, 30, 14, 6, 13, 25, 6, 60]),
          halfFullEntry(264, [6, 8, 28, 15, 5.5, 12, 24, 6.5, 55]),
          correctScoreEntry(141, CORRECT_SCORE.map((_, i) => 8 + i * 3)),
          correctScoreEntry(264, CORRECT_SCORE.map((_, i) => 9 + i * 3)),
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

test('Flashscore : un match est accepté dès trois marchés Lab (signature partielle conservée)', () => {
  const complete = normalizeOddsPayload(payload()).markets;
  assert.equal(hasLabMarkets(complete), true);
  assert.deepEqual(Object.keys(complete).sort(), [...LAB_REQUIRED_MARKETS].sort());

  const five = normalizeOddsPayload(payload()).markets;
  delete five['over-under-3-5'];
  delete five['half-full-time'];
  delete five['over-under-1-5'];
  assert.equal(hasLabMarkets(five), true, '5 marchés sur 8 : accepté');

  const three = normalizeOddsPayload(payload()).markets;
  delete three['over-under-3-5'];
  delete three['over-under-1-5'];
  delete three['half-time'];
  delete three['half-full-time'];
  delete three['btts'];
  assert.equal(hasLabMarkets(three), true, 'exactement 3 marchés sur 8 : accepté');

  const two = normalizeOddsPayload(payload()).markets;
  delete two['over-under-3-5'];
  delete two['over-under-1-5'];
  delete two['half-time'];
  delete two['btts'];
  delete two['half-full-time'];
  delete two['over-under-2-5'];
  assert.equal(hasLabMarkets(two), false, '2 marchés sur 8 : sous le seuil, écarté');
  assert.equal(hasLabMarkets({}), false);
});

test('Flashscore : agrégation des bookmakers en une cote par issue', () => {
  const { markets, bookmakers, entries } = normalizeOddsPayload(payload());
  assert.equal(entries, 10);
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
  assert.deepEqual(markets['half-full-time'].map((s) => s.label), HALF_FULL);
  assert.equal(markets['half-full-time'][0].consensusOdds, 5.5, 'médiane des 2 bookmakers sur 1/1');
  assert.deepEqual(markets['half-full-time'][0].oddsByBookmaker, { 'Betclic.fr': 5, Winamax: 6 });
  assert.deepEqual(markets['correct-score'].map((s) => s.label), CORRECT_SCORE);
  assert.equal(markets['correct-score'][0].consensusOdds, 8.5, 'médiane des 2 bookmakers sur 0:0');
  assert.deepEqual(markets['correct-score'][0].oddsByBookmaker, { 'Betclic.fr': 8, Winamax: 9 });
});

test('Flashscore : score exact, book incomplet écarté et scores hors grille ignorés', () => {
  const csPayload = {
    data: {
      findOddsByEventId: {
        settings: {
          bookmakers: [
            { bookmaker: { id: 141, name: 'Betclic.fr' } },
            { bookmaker: { id: 264, name: 'Winamax' } },
          ],
        },
        odds: [
          correctScoreEntry(141, CORRECT_SCORE.map((_, i) => 8 + i * 3), { tail: true }),
          correctScoreEntry(264, CORRECT_SCORE.map((_, i) => 20 + i * 3), { inactive: new Set(['4:4']) }),
        ],
      },
    },
  };
  const m = normalizeOddsPayload(csPayload).markets['correct-score'];
  assert.equal(m.length, 25);
  assert.equal(m[0].bookmakers, 1, 'seul le book complet sur la grille 0:0–4:4 compte');
  assert.deepEqual(Object.keys(m[0].oddsByBookmaker), ['Betclic.fr']);
  assert.ok(!m.some((s) => s.label === '5:0'), 'le score hors grille du book complet est ignoré');
});

test('Flashscore : domicile par vote majoritaire, un bookmaker inversé ne mélange pas les issues', () => {
  const item = (pid, value) => ({ value: String(value), opening: String(value), active: true, eventParticipantId: pid });
  const entry = (bookmakerId, home, away, draw, reversed = false) => ({
    bookmakerId,
    bettingType: 'HOME_DRAW_AWAY',
    bettingScope: 'FULL_TIME',
    odds: reversed
      ? [item('AWAYID', away), item('HOMEID', home), item(null, draw)]
      : [item('HOMEID', home), item('AWAYID', away), item(null, draw)],
  });
  const payloadVote = {
    data: {
      findOddsByEventId: {
        settings: {
          bookmakers: [
            { bookmaker: { id: 1, name: 'BookA' } },
            { bookmaker: { id: 2, name: 'BookB' } },
            { bookmaker: { id: 3, name: 'BookC' } },
          ],
        },
        odds: [entry(1, 2.0, 3.4, 3.4), entry(2, 2.4, 2.8, 3.3, true), entry(3, 2.2, 3.2, 3.5)],
      },
    },
  };
  const m = normalizeOddsPayload(payloadVote).markets['1x2'];
  assert.equal(m.find((s) => s.label === '1').consensusOdds, 2.2, 'médiane des cotes domicile (2.0, 2.4, 2.2), pas un mélange');
  assert.equal(m.find((s) => s.label === '2').consensusOdds, 3.2, 'médiane des cotes extérieur (3.4, 2.8, 3.2)');
  assert.equal(m.find((s) => s.label === '1').oddsByBookmaker.BookB, 2.4, 'le book inversé est rattaché par identifiant');
});

test('Flashscore : consensus restreint aux books proposant toutes les issues', () => {
  const item = (pid, value) => ({ value: String(value), opening: String(value), active: true, eventParticipantId: pid });
  const completeBook = {
    bookmakerId: 1,
    bettingType: 'HOME_DRAW_AWAY',
    bettingScope: 'FULL_TIME',
    odds: [item('HOMEID', 2.0), item('AWAYID', 3.0), item(null, 3.4)],
  };
  const partialBook = {
    bookmakerId: 2,
    bettingType: 'HOME_DRAW_AWAY',
    bettingScope: 'FULL_TIME',
    // Cote domicile à 1.0 : filtrée par decimal() -> book incomplet.
    odds: [item('HOMEID', 1.0), item('AWAYID', 9.9), item(null, 3.3)],
  };
  const payloadPartial = {
    data: {
      findOddsByEventId: {
        settings: { bookmakers: [{ bookmaker: { id: 1, name: 'BookA' } }, { bookmaker: { id: 2, name: 'BookB' } }] },
        odds: [completeBook, partialBook],
      },
    },
  };
  const m = normalizeOddsPayload(payloadPartial).markets['1x2'];
  assert.equal(m.find((s) => s.label === '2').consensusOdds, 3.0, 'le book incomplet ne pollue pas la médiane extérieur');
  assert.deepEqual(Object.keys(m.find((s) => s.label === '1').oddsByBookmaker), ['BookA']);
});

test('Flashscore : votes domicile à égalité parfaite -> marché rejeté plutôt que deviné', () => {
  const item = (pid, value) => ({ value: String(value), opening: String(value), active: true, eventParticipantId: pid });
  const entry = (bookmakerId, reversed) => ({
    bookmakerId,
    bettingType: 'HOME_DRAW_AWAY',
    bettingScope: 'FULL_TIME',
    odds: reversed
      ? [item('AWAYID', 3.0), item('HOMEID', 2.0), item(null, 3.4)]
      : [item('HOMEID', 2.0), item('AWAYID', 3.0), item(null, 3.4)],
  });
  const tiePayload = {
    data: {
      findOddsByEventId: {
        settings: { bookmakers: [{ bookmaker: { id: 1, name: 'BookA' } }, { bookmaker: { id: 2, name: 'BookB' } }] },
        odds: [entry(1, false), entry(2, true)],
      },
    },
  };
  assert.equal(normalizeOddsPayload(tiePayload).markets['1x2'], undefined, 'égalité 1-1 : aucune issue 1/2 publiée');
});

test('Flashscore : aucun book complet -> marché abandonné, pas de consensus asymétrique', () => {
  const item = (pid, value) => ({ value: String(value), opening: String(value), active: true, eventParticipantId: pid });
  const partialOnly = {
    data: {
      findOddsByEventId: {
        settings: { bookmakers: [{ bookmaker: { id: 1, name: 'BookA' } }] },
        odds: [{
          bookmakerId: 1,
          bettingType: 'HOME_DRAW_AWAY',
          bettingScope: 'FULL_TIME',
          odds: [item('HOMEID', 1.0), item('AWAYID', 3.0), item(null, 3.4)],
        }],
      },
    },
  };
  assert.equal(normalizeOddsPayload(partialOnly).markets['1x2'], undefined);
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
  // La somme des périodes (1-0 puis 1-1) confirme evt1 (2-1) mais pas evt2 (1-1).
  assert.deepEqual(report.warnings, ['evt2 : score feed et somme des périodes divergents']);
  assert.equal(calls.filter((url) => url.includes('df_sui')).length, 2);
  assert.equal(calls.filter((url) => url.includes('geoIpCode=FR')).length, 3);

  const finished = report.fixtureData.find((f) => f.id === 'evt1');
  assert.equal(finished.homeScore, 2);
  assert.equal(finished.awayScore, 1);
  assert.equal(finished.homeHt, 1);
  assert.equal(finished.awayHt, 0);
  assert.equal(finished.scoreVerified, true, 'les deux périodes redonnent le score du feed');
  assert.equal(report.fixtureData.find((f) => f.id === 'evt2').scoreVerified, false);

  const upcoming = report.fixtureData.find((f) => f.id === 'evt3');
  assert.equal(upcoming.homeScore, null);
  assert.equal(upcoming.homeHt, null);

  const odds = report.oddsData.find((o) => o.fixtureId === 'evt1');
  assert.equal(odds.markets['1x2'].length, 3);
  assert.equal(odds.markets['half-time'].length, 3);
  assert.equal(odds.markets.btts.length, 2);
  assert.equal(odds.markets['over-under-3-5'].length, 2);
  assert.equal(odds.markets['half-full-time'].length, 9);
  assert.equal(odds.markets['correct-score'].length, 25);
  assert.ok(report.oddsData.some((o) => o.fixtureId === 'evt2'), 'aucun plafond de matchs');
});

test('Flashscore : collectResults ne demande que le feed et renvoie les scores', async () => {
  const { fetchImpl, calls } = fakeFetch();
  const client = createFlashscoreClient({ cfg: baseCfg, fetchImpl });
  const report = await client.collectResults('2026-11-30');

  assert.equal(report.calls, 1);
  assert.equal(calls.length, 1, 'aucune cote ni score mi-temps demandé');
  assert.ok(calls[0].includes('/f_1_'));
  assert.deepEqual(
    report.resultData.map((f) => [f.id, f.homeScore, f.awayScore]).sort(),
    [['evt1', 2, 1], ['evt2', 1, 1]],
    'seuls les matchs terminés avec un score sont renvoyés'
  );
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

test('Flashscore : statut 2 (en direct) connu du parseur mais jamais collecté', async () => {
  const feed = [
    'ZA÷ENGLAND: Premier League¬ZEE÷abc',
    'AA÷upcoming¬AD÷1796000000¬AB÷1¬AE÷Home¬AF÷Away¬AG÷0¬AH÷0',
    'AA÷live¬AD÷1796003600¬AB÷2¬AE÷Live H¬AF÷Live A¬AG÷2¬AH÷1',
    'AA÷done¬AD÷1796007200¬AB÷3¬AE÷Done H¬AF÷Done A¬AG÷3¬AH÷0',
  ].join('~') + '~';
  const parsed = parseFeed(feed);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[1].status, '2');
  assert.equal(parsed[1].homeScore, null, 'un score en direct jamais considéré comme définitif');

  const fetchImpl = async (url) => {
    if (url.includes('/f_1_')) return response(feed);
    if (url.includes('df_sui')) return response(SUI);
    if (url.includes('pq_graphql')) return response(JSON.stringify(payload()));
    return response('', 404);
  };
  const report = await createFlashscoreClient({ cfg: baseCfg, fetchImpl }).collectDaily('2026-11-30');
  assert.equal(report.total, 2, 'le match en direct est exclu de la collecte');
  assert.equal(report.events, 2);
  assert.deepEqual(report.oddsData.map((o) => o.fixtureId).sort(), ['done', 'upcoming']);
});

test('Flashscore : feed vide et feed sans match à venir/terminé', async () => {
  const empty = await createFlashscoreClient({
    cfg: baseCfg,
    fetchImpl: async (url) => (url.includes('/f_1_') ? response('') : response('', 404)),
  }).collectDaily('2026-11-30');
  assert.match(empty.warnings[0], /feed vide/);
  assert.equal(empty.events, 0);

  const liveOnly = await createFlashscoreClient({
    cfg: baseCfg,
    fetchImpl: async (url) =>
      url.includes('/f_1_')
        ? response('ZA÷LIVE¬ZEE÷x~AA÷live¬AB÷2¬AE÷H¬AF÷A~')
        : response('', 404),
  }).collectDaily('2026-11-30');
  assert.match(liveOnly.warnings[0], /aucun match à venir ou terminé/);
  assert.equal(liveOnly.events, 0);
});

test('Flashscore : 401 immédiat, 5xx réessayé puis exception réseau', async () => {
  const unauthorized = createFlashscoreClient({
    cfg: baseCfg,
    fetchImpl: async () => response('', 401),
  });
  await assert.rejects(() => unauthorized.collectDaily('2026-11-30'), /401/);
  assert.equal(unauthorized.status().lastStatus, 401);

  let feedAttempts = 0;
  const flaky = createFlashscoreClient({
    cfg: baseCfg,
    fetchImpl: async (url) => {
      if (url.includes('/f_1_')) {
        feedAttempts += 1;
        if (feedAttempts < 3) return response('', 500);
        return response(FEED);
      }
      if (url.includes('df_sui')) return response(SUI);
      if (url.includes('pq_graphql')) return response(JSON.stringify(payload()));
      return response('', 404);
    },
  });
  const report = await flaky.collectDaily('2026-11-30');
  assert.equal(feedAttempts, 3, 'deux 5xx puis une réponse 200');
  assert.equal(report.withOdds, 3);
  assert.equal(flaky.status().calls, 8, '3 feed + 3 cotes + 2 mi-temps');

  let attempts = 0;
  const offline = createFlashscoreClient({
    cfg: baseCfg,
    fetchImpl: async () => {
      attempts += 1;
      throw new Error('ECONNRESET');
    },
  });
  await assert.rejects(() => offline.collectDaily('2026-11-30'), /réseau/);
  assert.equal(attempts, 3, 'trois tentatives avant d’abandonner');
});

test('Flashscore : fetchHalfTime=false ne demande aucun score de mi-temps', async () => {
  const { fetchImpl, calls } = fakeFetch();
  const client = createFlashscoreClient({
    cfg: { ...baseCfg, flashscoreFetchHalfTime: false },
    fetchImpl,
  });
  const report = await client.collectDaily('2026-11-30');
  assert.equal(calls.filter((url) => url.includes('df_sui')).length, 0);
  assert.equal(report.calls, 4, 'feed + 3 cotes uniquement');
  assert.equal(report.fixtureData.find((f) => f.id === 'evt1').homeHt, null);
  assert.deepEqual(report.warnings, []);
});

test('Flashscore : offset et limite bornés aux matchs réellement disponibles', async () => {
  const { fetchImpl } = fakeFetch();
  const client = createFlashscoreClient({ cfg: baseCfg, fetchImpl });

  const negative = await client.collectDaily('2026-11-30', { offset: -12, limit: 2 });
  assert.equal(negative.offset, 0);
  assert.equal(negative.events, 2);

  const beyond = await client.collectDaily('2026-11-30', { offset: 99, limit: 5 });
  assert.equal(beyond.offset, 3, 'le curseur est ramené à la fin du feed');
  assert.equal(beyond.events, 0);
  assert.equal(beyond.complete, true);
  assert.equal(beyond.nextOffset, 3);
});

test('Flashscore : le journal de warnings plafonne à 50 entrées', async () => {
  const chunks = ['ZA÷LEAGUE¬ZEE÷lg'];
  for (let i = 0; i < 55; i += 1) {
    chunks.push(`AA÷evt${i}¬AD÷${1796000000 + i}¬AB÷3¬AE÷H${i}¬AF÷A${i}¬AG÷1¬AH÷0`);
  }
  const feed = chunks.join('~') + '~';
  const fetchImpl = async (url) => {
    if (url.includes('/f_1_')) return response(feed);
    if (url.includes('pq_graphql')) return response('', 400);
    return response(SUI);
  };
  const report = await createFlashscoreClient({ cfg: baseCfg, fetchImpl }).collectDaily('2026-11-30');
  assert.equal(report.events, 55);
  assert.equal(report.noOdds, 55);
  assert.equal(report.warnings.length, 50);
  assert.equal(report.warningsOmitted, 5);
});

test('Flashscore : une cote inactive retire le marché, le match reste accepté dès 3 marchés', async () => {
  const sparse = payload();
  for (const entry of sparse.data.findOddsByEventId.odds) {
    if (entry.bettingType !== 'HOME_DRAW_AWAY' || entry.bettingScope !== 'FULL_TIME') continue;
    for (const item of entry.odds) if (item.eventParticipantId) item.active = false;
  }
  const fetchImpl = async (url) => {
    if (url.includes('/f_1_')) return response(FEED);
    if (url.includes('pq_graphql')) return response(JSON.stringify(sparse));
    return response(SUI);
  };
  const report = await createFlashscoreClient({ cfg: baseCfg, fetchImpl }).collectDaily('2026-11-30');
  assert.equal(report.skipped, 0, '7 marchés restants sur 8 >= seuil 3 : plus d’écartement');
  assert.equal(report.withOdds, 3);
  assert.equal(report.oddsData.length, 3);
  assert.equal(report.oddsData[0].markets['1x2'], undefined, 'le marché 1X2 retiré par les cotes inactives');
  assert.ok(report.oddsData[0].markets['btts'], 'les autres marchés sont conservés');
});

test('Flashscore : médiane sur un nombre impair de bookmakers', () => {
  const third = payload();
  const data = third.data.findOddsByEventId;
  data.settings.bookmakers.push({ bookmaker: { id: 999, name: 'Third' } });
  for (const [type, scope, values] of [
    ['HOME_DRAW_AWAY', 'FULL_TIME', [2.4, 3.9, 5.0]],
    ['HOME_DRAW_AWAY', 'FIRST_HALF', [2.8, 2.3, 4.4]],
  ]) {
    data.odds.push({
      bookmakerId: 999,
      bettingType: type,
      bettingScope: scope,
      odds: [
        item(values[0], { eventParticipantId: 'H' }),
        item(values[2], { eventParticipantId: 'A' }),
        item(values[1]),
      ],
    });
  }
  data.odds.push({
    bookmakerId: 999,
    bettingType: 'BOTH_TEAMS_TO_SCORE',
    bettingScope: 'FULL_TIME',
    odds: [item(1.9, { bothTeamsToScore: true }), item(2.1, { bothTeamsToScore: false })],
  });
  for (const line of [1.5, 2.5, 3.5]) {
    data.odds.push({
      bookmakerId: 999,
      bettingType: 'OVER_UNDER',
      bettingScope: 'FULL_TIME',
      odds: [
        item(1.9, { selection: 'OVER', handicap: { value: String(line) } }),
        item(2.1, { selection: 'UNDER', handicap: { value: String(line) } }),
      ],
    });
  }
  const markets = normalizeOddsPayload(third).markets;
  assert.equal(hasLabMarkets(markets), true);
  assert.deepEqual(markets['1x2'].map((s) => s.label), ['1', 'X', '2']);
  assert.equal(markets['1x2'][0].bookmakers, 3);
  assert.equal(markets['1x2'][0].consensusOdds, 2, 'médiane de 2.0, 1.9 et 2.4');
  assert.equal(markets['1x2'][1].consensusOdds, 3.5, 'médiane de 3.2, 3.5 et 3.9');
});

test('Flashscore : date invalide et score mi-temps absent', async () => {
  const client = createFlashscoreClient({ cfg: baseCfg, fetchImpl: async () => response(FEED) });
  await assert.rejects(() => client.collectDaily('2026-99-99'), /date invalide/);
  await assert.rejects(() => client.collectDaily('hier'), /date invalide/);
  assert.equal(parseHalfTimeScore(''), null);
  assert.equal(parseHalfTimeScore('AC÷1st Half¬IG÷1'), null);
  assert.equal(parseHalfTimeScore('AC÷1st Half¬IH÷0'), null);
  assert.equal(parseHalfTimeScore('AC÷2nd Half¬IG÷1¬IH÷1'), null);
});

test('Flashscore : domicile/extérieur explicites malgré un ordre inversé', () => {
  const reversed = () => {
    const p = payload();
    const data = p.data.findOddsByEventId;
    data.eventParticipants = [
      { id: 'A', away: true },
      { id: 'H', home: true },
    ];
    for (const entry of data.odds) {
      if (entry.bettingType !== 'HOME_DRAW_AWAY' || entry.bettingScope !== 'FULL_TIME') continue;
      // Ordre inversé : extérieur, nul, domicile.
      entry.odds = [
        item(entry.bookmakerId === 141 ? 4.0 : 4.4, { eventParticipantId: 'A' }),
        item(entry.bookmakerId === 141 ? 3.2 : 3.5),
        item(entry.bookmakerId === 141 ? 2.0 : 1.9, { eventParticipantId: 'H' }),
      ];
    }
    return p;
  };
  const { markets } = normalizeOddsPayload(reversed());
  assert.deepEqual(markets['1x2'].map((s) => s.label), ['1', 'X', '2']);
  assert.equal(markets['1x2'][0].consensusOdds, 1.95, 'le domicile reste le libellé 1');
  assert.equal(markets['1x2'][2].consensusOdds, 4.2, 'l’extérieur reste le libellé 2');

  const byRole = reversed();
  byRole.data.findOddsByEventId.eventParticipants = [
    { participantId: 'A', role: 'away' },
    { participantId: 'H', role: 'home' },
  ];
  assert.equal(normalizeOddsPayload(byRole).markets['1x2'][0].consensusOdds, 1.95);
});

test('Flashscore : un match sans aucun marché est écarté sans appel mi-temps', async () => {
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
  assert.match(report.warnings[0], /marchés Lab insuffisants \(0\/8, minimum 3\)/);
});

test('découverte du hash : extraction directe et chaîne bundles complète', async () => {
  assert.equal(extractOddsComparisonHash('e.ODDS_EVENT_COMPARISON="zz9",e.X="a"'), 'zz9');
  assert.equal(extractOddsComparisonHash('aucun hash ici'), null);

  const routes = new Map([
    ['https://www.flashscore.com/football/', '<script src="https://static.example/a.js"></script><script src="https://static.example/b.js"></script>'],
    ['https://static.example/a.js', 'import{t}from"./FindOddsByEventId.X1.js";'],
    ['https://static.example/b.js', 'rien à voir'],
    ['https://static.example/FindOddsByEventId.X1.js', 'import{t}from"./HashQueries.Y2.js";const h=t.ODDS_EVENT_COMPARISON;'],
    ['https://static.example/HashQueries.Y2.js', 'e.ODDS_EVENT_COMPARISON="zz9";'],
  ]);
  const fetchImpl = async (url) => {
    const body = routes.get(String(url));
    return body === undefined ? response('', 404) : response(body);
  };
  assert.equal(await discoverOddsHash({ fetchImpl, throttle: null }), 'zz9');
  assert.equal(await discoverOddsHash({ fetchImpl: async () => response('', 500), throttle: null }), null);
});

test('auto-réparation : un 404 de hash retiré redécouvre le hash et rejoue la requête', async () => {
  const calls = [];
  const discovered = [];
  let oddsAttempts = 0;
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (url.includes('/f_1_')) return response(FEED);
    if (url.includes('df_sui')) return response(SUI);
    if (url.includes('pq_graphql')) {
      oddsAttempts += 1;
      return oddsAttempts === 1 ? response('Query not stored', 404) : response(JSON.stringify(payload()));
    }
    if (url.includes('www.flashscore.com/football/')) return response('<script src="https://static.example/a.js"></script>');
    if (url.endsWith('/a.js')) return response('import{t}from"./FindOddsByEventId.X1.js";');
    if (url.includes('FindOddsByEventId')) return response('import{t}from"./HashQueries.Y2.js";');
    if (url.includes('HashQueries')) return response('e.ODDS_EVENT_COMPARISON="zz9";');
    return response('', 404);
  };
  const client = createFlashscoreClient({
    cfg: { ...baseCfg, flashscoreDiscoveredHash: 'ancien', onOddsHashDiscovered: (h) => discovered.push(h) },
    fetchImpl,
  });
  const report = await client.collectDaily('2026-11-30', { limit: 1 });
  assert.equal(report.withOdds, 1, 'le match est collecté après réparation du hash');
  assert.deepEqual(discovered, ['zz9'], 'hash découvert notifié au persistant');
  const oddsUrls = calls.filter((u) => u.includes('pq_graphql'));
  assert.ok(oddsUrls[0].includes('_hash=ancien'), oddsUrls[0]);
  assert.ok(oddsUrls[1].includes('_hash=zz9'), oddsUrls[1]);
  assert.equal(client.status().oddsHash, 'zz9');
});

test('découverte du x-fsign : extraction directe depuis un bundle', async () => {
  assert.equal(extractFeedSign("var feed_sign = 'zzsign';"), 'zzsign');
  assert.equal(extractFeedSign('rien'), null);
  const routes = new Map([
    ['https://www.flashscore.com/football/', '<script src="https://static.example/a.js"></script>'],
    ['https://static.example/a.js', "var feed_sign = 'zzsign';"],
  ]);
  const fetchImpl = async (url) => {
    const body = routes.get(String(url));
    return body === undefined ? response('', 404) : response(body);
  };
  assert.equal(await discoverFeedSign({ fetchImpl, throttle: null }), 'zzsign');
});

test('auto-réparation x-fsign : un 401 du feed redécouvre le secret et rejoue', async () => {
  const discovered = [];
  const feedSigns = [];
  let feedAttempts = 0;
  const fetchImpl = async (url, options = {}) => {
    const u = String(url);
    if (u.includes('/f_1_')) {
      feedAttempts += 1;
      feedSigns.push(options.headers?.['x-fsign']);
      return feedAttempts === 1 ? response('', 401) : response(FEED);
    }
    if (u.includes('df_sui')) return response(SUI);
    if (u.includes('pq_graphql')) return response(JSON.stringify(payload()));
    if (u.includes('www.flashscore.com/football/')) return response('<script src="https://static.example/a.js"></script>');
    if (u.endsWith('/a.js')) return response("var feed_sign = 'zzsign';");
    return response('', 404);
  };
  const client = createFlashscoreClient({
    cfg: { ...baseCfg, flashscoreDiscoveredFsign: 'ancien-sign', onFsignDiscovered: (sgn) => discovered.push(sgn) },
    fetchImpl,
  });
  const report = await client.collectDaily('2026-11-30', { limit: 1 });
  assert.equal(report.withOdds, 1, 'collecte réussie après réparation du x-fsign');
  assert.deepEqual(feedSigns, ['ancien-sign', 'zzsign']);
  assert.deepEqual(discovered, ['zzsign']);
  assert.equal(client.status().feedSign, 'zzsign');
});

test('extractSourceConfig : hash, x-fsign et URL des cotes (JSON échappé des bundles)', () => {
  const text = '"odds":"https:\\/\\/new.example\\/pq_graphql" var feed_sign = \'zzsign\'; e.ODDS_EVENT_COMPARISON="zz9";';
  assert.deepEqual(extractSourceConfig(text), {
    oddsHash: 'zz9',
    feedSign: 'zzsign',
    oddsUrl: 'https://new.example/pq_graphql',
  });
});

test('discoverSourceConfig : un seul passage collecte les trois constantes', async () => {
  const routes = new Map([
    ['https://www.flashscore.com/football/', '<script src="https://static.example/a.js"></script><script src="https://static.example/b.js"></script>'],
    ['https://static.example/a.js', 'var feed_sign = \'zzsign\'; "odds":"https:\\/\\/new.example\\/pq_graphql"'],
    ['https://static.example/b.js', 'import{t}from"./FindOddsByEventId.X1.js";'],
    ['https://static.example/FindOddsByEventId.X1.js', 'import{t}from"./HashQueries.Y2.js";'],
    ['https://static.example/HashQueries.Y2.js', 'e.ODDS_EVENT_COMPARISON="zz9";'],
  ]);
  const fetchImpl = async (url) => {
    const body = routes.get(String(url));
    return body === undefined ? response('', 404) : response(body);
  };
  assert.deepEqual(await discoverSourceConfig({ fetchImpl, throttle: null }), {
    oddsHash: 'zz9',
    feedSign: 'zzsign',
    oddsUrl: 'https://new.example/pq_graphql',
  });
});

test('auto-réparation URL des cotes : hôte injoignable, découverte puis rejeu', async () => {
  const discovered = [];
  const oddsUrls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/f_1_')) return response(FEED);
    if (u.includes('df_sui')) return response(SUI);
    if (u.includes('old.example')) { oddsUrls.push(u); throw new TypeError('fetch failed'); }
    if (u.includes('new.example')) { oddsUrls.push(u); return response(JSON.stringify(payload())); }
    if (u.includes('www.flashscore.com/football/')) return response('<script src="https://static.example/a.js"></script>');
    if (u.endsWith('/a.js')) return response('"odds":"https:\\/\\/new.example\\/pq_graphql"');
    return response('', 404);
  };
  const client = createFlashscoreClient({
    cfg: { ...baseCfg, flashscoreDiscoveredOddsUrl: 'https://old.example/pq_graphql', onOddsUrlDiscovered: (u) => discovered.push(u) },
    fetchImpl,
  });
  const report = await client.collectDaily('2026-11-30', { limit: 1 });
  assert.equal(report.withOdds, 1, 'collecte réussie après réparation de l’URL');
  assert.deepEqual(discovered, ['https://new.example/pq_graphql']);
  assert.ok(oddsUrls.some((u) => u.includes('new.example')), 'rejoué sur le nouvel hôte');
  assert.equal(client.status().oddsUrl, 'https://new.example/pq_graphql');
});
