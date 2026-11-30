// Diagnostic des flux XHR publics de Sofascore : matchs d'une date, cote
// principale (1X2) de chaque match, marchés secondaires d'un événement et
// historique de mouvement des cotes.
//
// Usage :
//   node scripts/sofascore-probe.mjs
//   node scripts/sofascore-probe.mjs --date 2026-11-29 --event 14025013
//   node scripts/sofascore-probe.mjs --provider 1 --country FR --dump artifacts/sofascore
//
// Variables optionnelles :
//   SOFASCORE_COOKIE  cookie de session (ex. cf_clearance) obtenu dans un navigateur
//   SOFASCORE_UA      User-Agent à envoyer
//   SOFASCORE_HOST    base par défaut https://api.sofascore.com
//
// Ce script ne contourne aucune protection : il constate ce que l'edge renvoie
// depuis l'IP courante. Un 403 signifie « blocage d'accès », pas « endpoint absent ».
/* global process, console, fetch, AbortSignal */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = (process.env.SOFASCORE_HOST || 'https://api.sofascore.com').replace(/\/+$/, '');
const UA =
  process.env.SOFASCORE_UA ||
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const { values: args } = parseArgs({
  options: {
    date: { type: 'string' },
    event: { type: 'string' },
    provider: { type: 'string', default: '1' },
    country: { type: 'string', default: 'GB' },
    dump: { type: 'string' },
  },
});

const date = args.date || new Date().toISOString().slice(0, 10);
const provider = args.provider;
const calls = [];
let dumpDir = null;

function requestHeaders() {
  const headers = {
    'User-Agent': UA,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
    Origin: 'https://www.sofascore.com',
    Referer: 'https://www.sofascore.com/',
    'X-Requested-With': 'XMLHttpRequest',
    'sec-ch-ua': '"Chromium";v="131", "Google Chrome";v="131", "Not-A.Brand";v="99"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"macOS"',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-site',
  };
  if (process.env.SOFASCORE_COOKIE) headers.Cookie = process.env.SOFASCORE_COOKIE;
  return headers;
}

async function get(label, pathname) {
  const url = `${BASE}${pathname}`;
  const startedAt = Date.now();
  const record = { label, url, status: null, size: 0, json: null, text: '', error: null };
  try {
    const response = await fetch(url, {
      headers: requestHeaders(),
      signal: AbortSignal.timeout(15_000),
    });
    record.status = response.status;
    record.text = await response.text();
    record.size = record.text.length;
    try {
      record.json = record.text ? JSON.parse(record.text) : null;
    } catch {
      record.json = null;
    }
  } catch (error) {
    record.error = error.message || String(error);
  }
  record.ms = Date.now() - startedAt;
  calls.push(record);
  await dump(label, record);
  return record;
}

function slug(label) {
  return label.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
}

async function dump(label, record) {
  if (!dumpDir || !record.text) return;
  await writeFile(path.join(dumpDir, `${slug(label)}.json`), record.text);
}

function printCall(record) {
  const status = record.error ? `réseau: ${record.error}` : `HTTP ${record.status}`;
  const size = record.size ? `${(record.size / 1024).toFixed(1)} Ko` : '0 Ko';
  console.log(`  ${record.label.padEnd(28)} ${status.padEnd(10)} ${size.padStart(8)}  ${record.ms} ms`);
}

function isBlocked(record) {
  return record.status === 403;
}

function reasonOf(record) {
  return record.json?.error?.reason || record.text.slice(0, 80) || record.error || '';
}

function summarizeScheduled(record) {
  const events = record.json?.events;
  if (!Array.isArray(events)) return;
  console.log(`    ${events.length} matchs, hasNextPage=${record.json.hasNextPage}`);
  for (const event of events.slice(0, 5)) {
    const home = event.homeTeam?.name || '?';
    const away = event.awayTeam?.name || '?';
    const league = event.tournament?.uniqueTournament?.name || event.tournament?.name || '?';
    console.log(`    - ${event.id}  ${league} : ${home} / ${away}`);
  }
}

function summarizeOddsMap(record) {
  const map = record.json?.odds;
  if (!map || typeof map !== 'object') return null;
  const ids = Object.keys(map);
  console.log(`    ${ids.length} matchs avec cote principale`);
  const first = ids[0];
  if (first) {
    const choices = map[first]?.choices || [];
    const prices = choices.map((c) => `${c.name}=${c.decimalValue}`).join(' ');
    console.log(`    exemple event ${first} : ${prices || '(sans choix)'}`);
    console.log(`    clés d'un marché : ${Object.keys(map[first] || {}).join(', ')}`);
  }
  return ids;
}

function summarizeProviders(record) {
  const providers = record.json?.providers;
  if (!Array.isArray(providers)) return;
  const names = providers.slice(0, 8).map((p) => `${p.id}:${p.name}`);
  console.log(`    ${providers.length} bookmakers : ${names.join(', ')}…`);
}

function summarizeMarkets(record) {
  const markets = record.json?.markets;
  if (!Array.isArray(markets)) return;
  const main = markets.filter((m) => m.isMain);
  const secondary = markets.filter((m) => !m.isMain);
  console.log(`    ${markets.length} marchés — ${main.length} principal(aux), ${secondary.length} secondaires`);
  const sample = (markets[0] || {});
  console.log(`    clés d'un marché : ${Object.keys(sample).join(', ')}`);
  if (Array.isArray(sample.choices) && sample.choices[0]) {
    console.log(`    clés d'un choix : ${Object.keys(sample.choices[0]).join(', ')}`);
  }
  const names = secondary.map((m) => m.name).filter(Boolean);
  if (names.length) {
    console.log(`    marchés secondaires : ${[...new Set(names)].slice(0, 18).join(' | ')}`);
  }
}

function summarizeChanges(record) {
  const changes = record.json?.changes;
  if (!Array.isArray(changes)) return;
  console.log(`    ${changes.length} points de mouvement sur la cote principale`);
  if (changes[0]) console.log(`    clés d'un point : ${Object.keys(changes[0]).join(', ')}`);
}

async function main() {
  if (args.dump) {
    dumpDir = path.resolve(args.dump);
    await mkdir(dumpDir, { recursive: true });
  }

  console.log(`Sofascore — base ${BASE} — date ${date} — provider ${provider}`);
  if (!process.env.SOFASCORE_COOKIE) {
    console.log('Aucun SOFASCORE_COOKIE fourni : attendez un 403 si un challenge est exigé.');
  }
  console.log('');

  console.log('1. Matchs du jour');
  const scheduled = await get('scheduled-events', `/api/v1/sport/football/scheduled-events/${date}`);
  printCall(scheduled);
  summarizeScheduled(scheduled);

  await sleep(1200);
  console.log('2. Cote principale de tous les matchs de la date');
  const dailyOdds = await get('daily-odds', `/api/v1/sport/football/odds/${provider}/${date}`);
  printCall(dailyOdds);
  const eventsWithOdds = summarizeOddsMap(dailyOdds);

  await sleep(1200);
  console.log('3. Bookmakers disponibles');
  const providers = await get('providers', `/api/v1/odds/providers/${args.country}/web`);
  printCall(providers);
  summarizeProviders(providers);

  let eventId = args.event;
  if (!eventId && eventsWithOdds?.length) eventId = eventsWithOdds[0];
  if (!eventId && Array.isArray(scheduled.json?.events) && scheduled.json.events[0]) {
    eventId = String(scheduled.json.events[0].id);
  }

  if (!eventId) {
    console.log('\nAucun identifiant d’événement disponible : impossible de tester les marchés.');
    conclude();
    return;
  }

  console.log(`4. Cotes complètes de l’événement ${eventId}`);
  const all = await get('event-odds-all', `/api/v1/event/${eventId}/odds/${provider}/all`);
  printCall(all);
  summarizeMarkets(all);

  await sleep(1200);
  console.log('5. Mouvement de la cote principale');
  const changes = await get('event-odds-changes', `/api/v1/event/${eventId}/odds/${provider}/changes`);
  printCall(changes);
  summarizeChanges(changes);

  await sleep(1200);
  console.log('6. Fiche de l’événement');
  const event = await get('event', `/api/v1/event/${eventId}`);
  printCall(event);
  if (event.json?.event) {
    const e = event.json.event;
    console.log(`    ${e.homeTeam?.name} / ${e.awayTeam?.name} — ${e.tournament?.name} — coup d’envoi ${e.startTimestamp}`);
  }

  conclude();
}

function conclude() {
  const ok = calls.filter((c) => c.status >= 200 && c.status < 300 && c.json);
  const blocked = calls.filter(isBlocked);
  const missing = calls.filter((c) => c.status === 404);

  console.log('\nBilan');
  console.log(`  ${ok.length} réponse(s) exploitable(s), ${blocked.length} refus 403, ${missing.length} 404.`);
  for (const call of blocked) console.log(`  403 sur ${call.url} : ${reasonOf(call)}`);

  if (ok.length === 0 && blocked.length === calls.length) {
    console.log(
      [
        '',
        'Tous les appels sont refusés par l’edge de Sofascore. Causes connues, dans cet ordre :',
        '  1. IP de datacenter / plage de réputation : refus indépendant des en-têtes ;',
        '  2. absence de challenge navigateur (JS + TLS) résolu : le cookie de session manque ;',
        '  3. en-tête X-Requested-With absent (déjà envoyé ici).',
        'Relancer depuis une IP résidentielle, ou après avoir copié le cookie de session dans',
        'SOFASCORE_COOKIE, pour distinguer un blocage d’IP d’un blocage de client.',
      ].join('\n')
    );
    process.exitCode = 2;
    return;
  }

  if (ok.length > 0 && missing.some((c) => c.label === 'event-odds-all')) {
    console.log('  Cotes complètes en 404 : Sofascore ne publie pas de cotes pour cet événement');
    console.log('  ou ce couple (pays, provider). Tester un autre --provider / --country.');
    process.exitCode = 1;
    return;
  }

  process.exitCode = 0;
}

await main();
