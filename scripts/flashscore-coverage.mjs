// Mesure de couverture des marchés candidats (D — élargissement des marchés).
// Lecture seule : échantillon de matchs d'une date, cotes par événement,
// délai entre appels (≥ 200 ms, défaut 800 ms) pour ne pas marteler le feed.
//
// Usage :
//   node scripts/flashscore-coverage.mjs
//   node scripts/flashscore-coverage.mjs --date 2026-12-20 --limit 20 --geo FR
//   node scripts/flashscore-coverage.mjs --events AX5TMmkL,QG6oc3AT
/* global process, console, fetch, AbortSignal, URL, Buffer */

import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const FEED_HOST = (process.env.FLASHSCORE_FEED_HOST || 'https://local-global.flashscore.ninja/2/x/feed').replace(/\/+$/, '');
const ODDS_URL = process.env.FLASHSCORE_ODDS_URL || 'https://global.ds.lsapp.eu/odds/pq_graphql';
const ODDS_HASH = process.env.FLASHSCORE_ODDS_HASH || 'oce';
const PROJECT_ID = process.env.FLASHSCORE_PROJECT_ID || '2';
const DEFAULT_GEO = process.env.FLASHSCORE_GEO || 'FR';
const FSIGN = process.env.FLASHSCORE_FSIGN || 'SW9D1eZo';
const UA = process.env.FLASHSCORE_UA
  || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const { values: args } = parseArgs({
  options: {
    date: { type: 'string' },
    geo: { type: 'string', default: DEFAULT_GEO },
    subdivision: { type: 'string' },
    limit: { type: 'string', default: '20' },
    delay: { type: 'string', default: '800' },
    events: { type: 'string' },
  },
});

const subdivision = args.subdivision || args.geo;
const delayMs = Math.max(200, Number(args.delay) || 800);
const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
const date = args.date || new Date().toISOString().slice(0, 10);

function dayOffset(value) {
  const today = new Date();
  const utc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const target = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(target.getTime())) throw new Error(`date invalide : ${value}`);
  return Math.round((target.getTime() - utc) / 86_400_000);
}

async function fetchText(url, headers = {}) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: '*/*',
      'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
      Referer: 'https://www.flashscore.com/',
      ...headers,
    },
    signal: AbortSignal.timeout(20_000),
  });
  return { status: res.status, text: await res.text() };
}

function parseFeed(text) {
  const matches = [];
  let league = null;
  let current = null;
  for (const chunk of text.split('~')) {
    if (!chunk) continue;
    const fields = {};
    for (const part of chunk.split('¬')) {
      const i = part.indexOf('÷');
      if (i > 0) fields[part.slice(0, i)] = part.slice(i + 1);
    }
    if (fields.ZA) {
      league = fields.ZA.trim() || league;
      if (!fields.AA) { current = null; continue; }
    }
    if (fields.AA) {
      current = { id: fields.AA, league, home: null, away: null, status: fields.AB || null };
      matches.push(current);
    }
    if (!current) continue;
    if (fields.AE) current.home = fields.AE;
    if (fields.AF) current.away = fields.AF;
    if (fields.AB) current.status = fields.AB;
  }
  return matches;
}

// Un match par compétition d'abord, pour couvrir des ligues différentes.
function pickSample(matches, max) {
  const byLeague = new Map();
  for (const m of matches) {
    const key = m.league || '?';
    if (!byLeague.has(key)) byLeague.set(key, []);
    byLeague.get(key).push(m);
  }
  const picked = [];
  const leagues = [...byLeague.values()];
  for (let round = 0; picked.length < max && round < 50; round += 1) {
    for (const list of leagues) {
      if (list[round]) picked.push(list[round]);
      if (picked.length >= max) break;
    }
  }
  return picked;
}

const emptyStats = () => ({
  matches: 0,
  bookmakers: 0,
  lines: 0,
  items: 0,
  activeItems: 0,
  openingItems: 0,
  fullTime: 0,
});
const stats = new Map();
const scopesSeen = new Map();
const record = (type) => {
  if (!stats.has(type)) stats.set(type, emptyStats());
  return stats.get(type);
};

function addEventOdds(payload) {
  const data = payload?.data?.findOddsByEventId;
  if (!data) return false;
  const entries = data.odds || [];
  const byType = new Map();
  const scopesByType = new Map();
  const bookmakersByType = new Map();
  for (const entry of entries) {
    const type = entry.bettingType || '?';
    const items = entry.odds || [];
    if (!items.length) continue;
    if (!byType.has(type)) byType.set(type, { lines: 0, items: 0, active: 0, opening: 0 });
    const agg = byType.get(type);
    agg.lines += 1;
    agg.items += items.length;
    const activeItems = items.filter((it) => it.active);
    agg.active += activeItems.length;
    agg.opening += items.filter((it) => it.opening != null && it.opening !== '').length;
    if (!bookmakersByType.has(type)) bookmakersByType.set(type, new Set());
    bookmakersByType.get(type).add(entry.bookmakerId);
    if (!scopesByType.has(type)) scopesByType.set(type, new Set());
    scopesByType.get(type).add(entry.bettingScope || '?');
  }
  for (const [type, agg] of byType) {
    const s = record(type);
    s.matches += 1;
    s.lines += agg.lines;
    s.items += agg.items;
    s.activeItems += agg.active;
    s.openingItems += agg.opening;
    s.bookmakers += bookmakersByType.get(type)?.size || 0;
    const scopes = scopesByType.get(type) || new Set();
    if (scopes.has('FULL_TIME')) s.fullTime += 1;
    if (!scopesSeen.has(type)) scopesSeen.set(type, new Set());
    for (const sc of scopes) scopesSeen.get(type).add(sc);
  }
  return true;
}

function pct(part, total) {
  return total > 0 ? `${((part / total) * 100).toFixed(0)} %` : '—';
}

async function main() {
  console.log(`Flashscore couverture — ${date} — geo ${args.geo}/${subdivision} — échantillon ${limit} — délai ${delayMs} ms`);
  let events;
  let sampleNote;
  if (args.events) {
    events = args.events.split(',').map((x) => x.trim()).filter(Boolean).map((id) => ({ id, league: '—' }));
    sampleNote = 'liste fournie';
  } else {
    const offset = dayOffset(date);
    const feedUrl = `${FEED_HOST}/f_1_${offset}_3_en_1`;
    const feed = await fetchText(feedUrl, { 'x-fsign': FSIGN });
    console.log(`Feed : HTTP ${feed.status}, ${(feed.text.length / 1024).toFixed(0)} Ko`);
    if (feed.status !== 200) throw new Error(`feed HTTP ${feed.status}`);
    const matches = parseFeed(feed.text);
    console.log(`Matchs dans le feed : ${matches.length}`);
    events = pickSample(matches, limit);
    sampleNote = 'un match par compétition en priorité';
  }
  if (!events.length) throw new Error('aucun événement à sonder');

  let ok = 0;
  let failed = 0;
  let withOdds = 0;
  let totalBytes = 0;
  let consecutiveBlocks = 0;
  const sizes = [];
  const statusCounts = { all: {}, withOdds: {}, noOdds: {} };
  const withOddsList = [];
  const noOddsStatus = {};
  const index = { n: 0 };
  for (const ev of events) {
    if (index.n > 0 || !args.events) await sleep(delayMs);
    index.n += 1;
    const st = ev.status || '?';
    statusCounts.all[st] = (statusCounts.all[st] || 0) + 1;
    const url = new URL(ODDS_URL);
    url.searchParams.set('_hash', ODDS_HASH);
    url.searchParams.set('eventId', ev.id);
    url.searchParams.set('projectId', PROJECT_ID);
    url.searchParams.set('geoIpCode', args.geo);
    url.searchParams.set('geoIpSubdivisionCode', subdivision);
    try {
      const res = await fetchText(url.toString());
      totalBytes += Buffer.byteLength(res.text);
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        consecutiveBlocks += 1;
        console.log(`  ${ev.id} blocage HTTP ${res.status} (${consecutiveBlocks}/3)`);
        if (consecutiveBlocks >= 3) {
          console.log('  Disjoncteur : 3 refus consécutifs, arrêt de la sonde.');
          break;
        }
        continue;
      }
      consecutiveBlocks = 0;
      if (res.status !== 200) {
        failed += 1;
        console.log(`  ${ev.id} HTTP ${res.status}`);
        continue;
      }
      const parsedAttempt = JSON.parse(res.text);
      sizes.push(Buffer.byteLength(res.text));
      const entries = parsedAttempt?.data?.findOddsByEventId?.odds || [];
      if (addEventOdds(parsedAttempt)) {
        ok += 1;
        if (entries.length) {
          withOdds += 1;
          statusCounts.withOdds[st] = (statusCounts.withOdds[st] || 0) + 1;
          withOddsList.push(`${ev.id} (${(ev.league || '?').slice(0, 40)}, statut ${st}, ${entries.length} lignes)`);
        } else {
          noOddsStatus[st] = (noOddsStatus[st] || 0) + 1;
        }
      } else { failed += 1; console.log(`  ${ev.id} structure inattendue`); }
    } catch (err) {
      failed += 1;
      console.log(`  ${ev.id} échec : ${err?.message || err}`);
    }
  }

  console.log(`\nÉvénements : ${events.length} demandés (${sampleNote}), ${ok} réponses valides, ${failed} en échec.`);
  console.log(`Événements avec au moins une cote : ${withOdds}/${ok} (${pct(withOdds, ok)}).`);
  if (sizes.length) {
    const avgKb = sizes.reduce((a, b) => a + b, 0) / sizes.length / 1024;
    console.log(`Volume : ${(totalBytes / 1024 / 1024).toFixed(1)} Mo au total, ${avgKb.toFixed(0)} Ko par réponse en moyenne.`);
  }
  console.log(`Statuts de l’échantillon (1=à venir, 2=en direct, 3=terminé) : tous ${JSON.stringify(statusCounts.all)} · avec cotes ${JSON.stringify(statusCounts.withOdds)} · sans cotes ${JSON.stringify(noOddsStatus)}`);
  if (withOddsList.length) console.log(`Avec cotes : ${withOddsList.join(' | ')}`);
  const order = ['HOME_DRAW_AWAY', 'BOTH_TEAMS_TO_SCORE', 'OVER_UNDER', 'HALF_FULL_TIME', 'CORRECT_SCORE', 'EUROPEAN_HANDICAP', 'ASIAN_HANDICAP', 'DRAW_NO_BET', 'DOUBLE_CHANCE', 'ODD_OR_EVEN'];
  const types = [...new Set([...order.filter((t) => stats.has(t)), ...[...stats.keys()].sort()])];
  console.log('\nType de marché            Matchs avec cotes  FT     Bookmakers/m.  Lignes/m.  Cotes/m.  Actives   Ouverture');
  for (const type of types) {
    const s = stats.get(type);
    const base = withOdds || 1;
    const avg = (v) => (withOdds > 0 ? (v / base).toFixed(1) : '—');
    console.log(
      `${type.padEnd(24)} ${String(s.matches).padStart(4)}/${String(withOdds).padEnd(3)}         ${pct(s.fullTime, withOdds).padStart(5)}  `
      + `${avg(s.bookmakers).padStart(9)}      ${avg(s.lines).padStart(6)}     ${avg(s.items).padStart(6)}    `
      + `${pct(s.activeItems, s.items).padStart(6)}    ${pct(s.openingItems, s.items).padStart(6)}`
    );
  }
  console.log('\nPortées vues (FULL_TIME, FIRST_HALF, SECOND_HALF) :');
  for (const type of types) {
    console.log(`  ${type.padEnd(24)} ${[...(scopesSeen.get(type) || [])].join(', ')}`);
  }
  console.log('\nLecture : « Matchs » = événements où le type est présent (tous bookmakers) ; « FT » = présent en plein match ;');
  console.log('« Ouverture » = part des cotes du type portant une cote d’ouverture. Aucune collecte n’est modifiée.');
}

await main();
