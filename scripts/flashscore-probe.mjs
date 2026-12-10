// Diagnostic des flux XHR de Flashscore : matchs d'une date, cotes de tous les
// bookmakers du pays choisi, marchés secondaires (BTTS, Over/Under, handicaps,
// score exact, mi-temps/fin de match) avec cote d'ouverture et cote courante.
//
// Usage :
//   node scripts/flashscore-probe.mjs
//   node scripts/flashscore-probe.mjs --date 2026-11-30 --geo FR --event 0Y5Zf24m
//   node scripts/flashscore-probe.mjs --geo GB --bookmaker 16 --dump artifacts/flashscore
//
// Variables optionnelles (aucune valeur sensible n'est codée en dur ici) :
//   FLASHSCORE_FEED_HOST   base du feed (défaut https://local-global.flashscore.ninja/2/x/feed)
//   FLASHSCORE_FSIGN       valeur de l'en-tête x-fsign (défaut SW9D1eZo)
//   FLASHSCORE_ODDS_URL    endpoint GraphQL des cotes
//   FLASHSCORE_ODDS_HASH   hash de la requête persistée (défaut oce, peut être retiré)
//   FLASHSCORE_PROJECT_ID  paramètre projectId du GraphQL (défaut 2)
//   FLASHSCORE_GEO         géo par défaut (défaut FR, --geo prend le dessus)
//   FLASHSCORE_SUBDIVISION subdivision par défaut (défaut = géo, --subdivision prend le dessus)
//   FLASHSCORE_UA          User-Agent à envoyer
//
// Lecture seule et sans contournement : le feed exige seulement l'en-tête
// x-fsign ; l'API de cotes est un GraphQL à requête persistée dont le hash est
// configurable car il peut changer sans annonce (voir docs/FLASHSCORE.md).
/* global process, console, fetch, AbortSignal */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { URL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { discoverSourceConfig } from '../src/flashscore.js';

const FEED_HOST = (
  process.env.FLASHSCORE_FEED_HOST || 'https://local-global.flashscore.ninja/2/x/feed'
).replace(/\/+$/, '');
const ODDS_URL =
  process.env.FLASHSCORE_ODDS_URL || 'https://global.ds.lsapp.eu/odds/pq_graphql';
const ODDS_HASH = process.env.FLASHSCORE_ODDS_HASH || 'oce';
const PROJECT_ID = process.env.FLASHSCORE_PROJECT_ID || '2';
const DEFAULT_GEO = process.env.FLASHSCORE_GEO || 'FR';
const DEFAULT_SUBDIVISION = process.env.FLASHSCORE_SUBDIVISION || DEFAULT_GEO;
const FSIGN = process.env.FLASHSCORE_FSIGN || 'SW9D1eZo';
const UA =
  process.env.FLASHSCORE_UA ||
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const STATUS = { 1: 'à venir', 2: 'en direct', 3: 'terminé' };

const { values: args } = parseArgs({
  options: {
    date: { type: 'string' },
    geo: { type: 'string', default: DEFAULT_GEO },
    subdivision: { type: 'string' },
    event: { type: 'string' },
    bookmaker: { type: 'string' },
    dump: { type: 'string' },
    discover: { type: 'boolean', default: false },
  },
});

const subdivision = args.subdivision || DEFAULT_SUBDIVISION;
const calls = [];
let dumpDir = null;

function dayOffset(date) {
  const today = new Date();
  const utcToday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const target = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(target.getTime())) throw new Error(`date invalide : ${date}`);
  return Math.round((target.getTime() - utcToday) / 86_400_000);
}

async function request(label, url, extraHeaders = {}) {
  const record = { label, url, status: null, text: '', json: null, error: null };
  const startedAt = Date.now();
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: '*/*',
        'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
        Referer: 'https://www.flashscore.com/',
        ...extraHeaders,
      },
      signal: AbortSignal.timeout(20_000),
    });
    record.status = response.status;
    record.text = await response.text();
    if (record.text.startsWith('{')) {
      try {
        record.json = JSON.parse(record.text);
      } catch {
        record.json = null;
      }
    }
  } catch (error) {
    record.error = error.message || String(error);
  }
  record.ms = Date.now() - startedAt;
  calls.push(record);
  if (dumpDir && record.text) {
    const name = label.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    await writeFile(path.join(dumpDir, record.text.startsWith('{') ? `${name}.json` : `${name}.txt`), record.text);
  }
  return record;
}

function printCall(record) {
  const status = record.error ? `réseau: ${record.error}` : `HTTP ${record.status}`;
  const size = `${(record.text.length / 1024).toFixed(1)} Ko`;
  console.log(`  ${record.label.padEnd(22)} ${status.padEnd(10)} ${size.padStart(9)}  ${record.ms} ms`);
}

// Le feed Flashscore est un format propriétaire : enregistrements séparés par
// « ~ », champs par « ¬ », clé/valeur par « ÷ ».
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
      // Certains flux groupent l'en-tête de compétition et le match dans le
      // même enregistrement (ZA÷...¬AA÷...) : ne pas perdre ce match.
      if (!fields.AA) {
        current = null;
        continue;
      }
    }
    if (fields.AA) {
      current = {
        id: fields.AA,
        league,
        home: null,
        away: null,
        status: fields.AB || null,
        startTimestamp: Number(fields.AD) || null,
      };
      matches.push(current);
    }
    if (!current) continue;
    if (fields.AE) current.home = fields.AE;
    if (fields.AF) current.away = fields.AF;
    if (fields.AB) current.status = fields.AB;
  }
  return matches;
}

function statusLabel(code) {
  return STATUS[code] || `autre (${code ?? '?'})`;
}

function offLabel(item) {
  return `${item.opening ?? '?'}→${item.value ?? '?'}`;
}

function handicapValue(item) {
  return item.handicap?.value ?? '';
}

function summarizeOdds(payload, wantedBookmaker) {
  const data = payload?.data?.findOddsByEventId;
  if (!data) return false;

  const bookmakers = data.settings?.bookmakers || [];
  const entries = data.odds || [];
  const items = entries.flatMap((entry) => entry.odds || []);
  const active = items.filter((item) => item.active).length;
  const liveOffers = entries.filter((entry) => entry.hasLiveBettingOffers).length;

  console.log(`    ${entries.length} lignes bookmaker × marché, ${items.length} cotes`);
  console.log(`    ${bookmakers.length} bookmakers : ${bookmakers.map((b) => `${b.bookmaker.id}:${b.bookmaker.name}`).slice(0, 8).join(', ')}${bookmakers.length > 8 ? '…' : ''}`);
  console.log(`    ${active}/${items.length} cotes actives, ${liveOffers} lignes avec offre live`);

  const matrix = new Map();
  for (const entry of entries) {
    const scopes = matrix.get(entry.bettingType) || new Set();
    scopes.add(entry.bettingScope);
    matrix.set(entry.bettingType, scopes);
  }
  console.log(`    ${matrix.size} types de marchés :`);
  for (const [type, scopes] of matrix) {
    console.log(`      ${type.padEnd(22)} ${[...scopes].join(', ')}`);
  }

  const chosen = bookmakers.find((b) => String(b.bookmaker.id) === String(wantedBookmaker));
  const bookmaker = chosen?.bookmaker || bookmakers[0]?.bookmaker;
  if (!bookmaker) return true;

  const own = entries.filter((entry) => entry.bookmakerId === bookmaker.id);
  console.log(`\n    Exemple bookmaker ${bookmaker.id} (${bookmaker.name}) — ${own.length} lignes`);
  const main = own.find((entry) => entry.bettingType === 'HOME_DRAW_AWAY' && entry.bettingScope === 'FULL_TIME');
  if (main) {
    console.log(`      1X2 FT       ${main.odds.map((item) => offLabel(item)).join(' | ')}`);
  }
  const btts = own.find((entry) => entry.bettingType === 'BOTH_TEAMS_TO_SCORE' && entry.bettingScope === 'FULL_TIME');
  if (btts) {
    const yes = btts.odds.find((item) => item.bothTeamsToScore === true);
    const no = btts.odds.find((item) => item.bothTeamsToScore === false);
    console.log(`      BTTS FT      oui ${offLabel(yes || {})} | non ${offLabel(no || {})}`);
  }
  const totals = own.find((entry) => entry.bettingType === 'OVER_UNDER' && entry.bettingScope === 'FULL_TIME');
  if (totals) {
    const lines = totals.odds.slice(0, 6).map((item) => `${item.selection} ${handicapValue(item)} ${offLabel(item)}`);
    console.log(`      Over/Under   ${lines.join(' | ')}`);
  }
  const handicaps = own.find((entry) => entry.bettingType === 'ASIAN_HANDICAP' && entry.bettingScope === 'FULL_TIME');
  if (handicaps) {
    const lines = handicaps.odds.slice(0, 4).map((item) => `${handicapValue(item)} ${offLabel(item)}`);
    console.log(`      Handicap As. ${lines.join(' | ')}`);
  }
  const scores = own.find((entry) => entry.bettingType === 'CORRECT_SCORE');
  if (scores) {
    const lines = scores.odds.slice(0, 4).map((item) => `${item.score} ${offLabel(item)}`);
    console.log(`      Score exact  ${lines.join(' | ')}`);
  }
  const htft = own.find((entry) => entry.bettingType === 'HALF_FULL_TIME');
  if (htft) {
    const lines = htft.odds.slice(0, 4).map((item) => `${item.winner} ${offLabel(item)}`);
    console.log(`      MT/FT        ${lines.join(' | ')}`);
  }
  return true;
}

function conclude() {
  const formatted = calls.filter((c) => c.status === 200);
  const blocked = calls.filter((c) => c.status === 401 || c.status === 403);
  const rejected = calls.filter((c) => c.status && c.status >= 400 && c.status !== 401 && c.status !== 403);
  const failed = calls.filter((c) => c.error);

  console.log('\nBilan');
  console.log(
    `  ${formatted.length} réponse(s) 200, ${blocked.length} refus 401/403, ${rejected.length} rejet 4xx, ${failed.length} échec(s) réseau.`
  );
  for (const call of [...blocked, ...rejected]) {
    console.log(`  ${call.status} sur ${call.url}`);
  }
  for (const call of failed) {
    console.log(`  réseau (${call.error}) sur ${call.url}`);
  }

  if (!calls.length) {
    console.log('\nAucun appel effectué : la sonde n’a pas pu joindre Flashscore.');
    process.exitCode = 1;
    return;
  }
  if (blocked.length === calls.length) {
    console.log('\nLe feed refuse l’accès : vérifier FLASHSCORE_FSIGN (x-fsign) et l’IP de sortie.');
    process.exitCode = 2;
    return;
  }
  if (rejected.length || failed.length) {
    console.log('\nUn rejet 400 sur le GraphQL signifie des paramètres hors liste (il est strict)');
    console.log('ou un eventId inconnu ; un 404 signifie une requête persistée retirée.');
    process.exitCode = 1;
    return;
  }
  process.exitCode = 0;
}

async function main() {
  if (args.dump) {
    dumpDir = path.resolve(args.dump);
    await mkdir(dumpDir, { recursive: true });
  }

  const date = args.date || new Date().toISOString().slice(0, 10);
  const offset = dayOffset(date);
  console.log(`Flashscore — ${date} (jour ${offset >= 0 ? '+' : ''}${offset}) — geo ${args.geo}/${subdivision}`);
  console.log('');

  console.log('1. Matchs de la date');
  const feed = await request(
    'fixtures',
    `${FEED_HOST}/f_1_${offset}_3_en_1`,
    { 'x-fsign': FSIGN },
  );
  printCall(feed);
  const matches = feed.status === 200 ? parseFeed(feed.text) : [];
  if (matches.length) {
    const leagues = new Set(matches.map((m) => m.league).filter(Boolean));
    console.log(`    ${matches.length} matchs, ${leagues.size} compétitions`);
    for (const match of matches.slice(0, 5)) {
      console.log(`    - ${match.id}  ${match.league} : ${match.home} / ${match.away} (${statusLabel(match.status)})`);
    }
  }

  let eventId = args.event;
  if (!eventId) {
    const upcoming = matches.find((m) => m.status === '1') || matches[0];
    eventId = upcoming?.id;
  }
  if (!eventId) {
    console.log('\nAucun match trouvé : passer --event avec un identifiant Flashscore.');
    conclude();
    return;
  }

  await sleep(800);
  console.log(`\n2. Cotes de l’événement ${eventId}`);
  const oddsUrl = new URL(ODDS_URL);
  oddsUrl.searchParams.set('_hash', ODDS_HASH);
  oddsUrl.searchParams.set('eventId', eventId);
  oddsUrl.searchParams.set('projectId', PROJECT_ID);
  oddsUrl.searchParams.set('geoIpCode', args.geo);
  oddsUrl.searchParams.set('geoIpSubdivisionCode', subdivision);
  const odds = await request('odds', oddsUrl.toString());
  printCall(odds);
  if (odds.status === 200) {
    const ok = summarizeOdds(odds.json, args.bookmaker);
    if (!ok) console.log('    structure inattendue : findOddsByEventId absent');
  }

  if (odds.status === 404 || feed.status === 401 || args.discover) {
    console.log('\n3. Découverte du hash de requête persisté');
    const found = await discoverSourceConfig({
      extraHeaders: { 'User-Agent': UA, Referer: 'https://www.flashscore.com/' },
      throttle: () => sleep(200),
    });
    const show = (label, value, current, envName) => {
      if (!value) console.log(`    ${label} : aucun découvert dans les bundles consultés.`);
      else console.log(`    ${label} découvert : ${value}${value === current ? ` (identique à ${envName})` : ` — différent du configuré (${current}) : définir ${envName}=${value}`}`);
    };
    show('hash ODDS_EVENT_COMPARISON', found.oddsHash, ODDS_HASH, 'FLASHSCORE_ODDS_HASH');
    show('x-fsign', found.feedSign, FSIGN, 'FLASHSCORE_FSIGN');
    show('URL des cotes', found.oddsUrl, ODDS_URL, 'FLASHSCORE_ODDS_URL');
  }

  conclude();
}

await main();
