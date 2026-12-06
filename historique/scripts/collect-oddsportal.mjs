/**
 * Collecte historique OddsPortal -> observations au format Observatoire.
 *
 * Source unique : la page de résultats d'OddsPortal (50 matchs par page, avec
 * `partialresult` = score mi-temps et cotes 1X2 par bookmaker) puis, par match :
 *   - bt=13, sc=2  -> BTTS
 *   - bt=2,  sc=2  -> Over/Under (24 lignes, on garde 1.5 / 2.5 / 3.5)
 *   - bt=1,  sc=3  -> 1X2 mi-temps
 *
 * Les réponses /proxy/ sont chiffrées ; le client les déchiffre localement.
 * Aucune valeur n'est inventée : une cote absente reste `null` et la signature
 * est marquée partielle.
 *
 * Usage :
 *   node scripts/collect-oddsportal.mjs --limit 2
 *   node scripts/collect-oddsportal.mjs --delay 4000 --out data/observations/op-pl-2425.json
 *
 * Reprise : le fichier de sortie est relu au démarrage ; les matchs déjà
 * présents sont sautés. Il est réécrit (atomiquement) après chaque match.
 */
/* global console */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { getJson } from '../src/oddsportal-client.mjs';
import { normalizeArchiveRow } from '../src/parse-archive.mjs';
import { buildObservation, buildSides } from '../src/lab-observation.mjs';

const { values: args } = parseArgs({
  options: {
    'results-url': {
      type: 'string',
      default: 'https://www.oddsportal.com/football/england/premier-league-2024-2025/results/',
    },
    out: {
      type: 'string',
      default: 'data/observations/oddsportal-premier-league-2024-2025.json',
    },
    limit: { type: 'string', default: '0' },
    start: { type: 'string', default: '0' },
    delay: { type: 'string', default: '4000' },
    'ft-opening': { type: 'boolean', default: false },
  },
});

const delayMs = Math.max(1500, Number(args.delay) || 4000);
const outPath = path.resolve(args.out);
await mkdir(path.dirname(outPath), { recursive: true });

let observations = [];
try {
  const loaded = JSON.parse(await readFile(outPath, 'utf8'));
  if (Array.isArray(loaded)) observations = loaded;
} catch {
  // Fichier absent : on repart de zéro.
}
const known = new Set(observations.map((o) => String(o.fixtureId)));

const pace = () => sleep(Math.round(delayMs * (0.85 + Math.random() * 0.3)));

/** GET avec back-off sur 429/5xx et coupures réseau. */
async function fetchJson(url, { tries = 5 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    await pace();
    try {
      return await getJson(url, { timeoutMs: 30_000 });
    } catch (error) {
      const retryable =
        error?.status === 429 || (error?.status >= 500) || error?.name === 'TimeoutError' || !error?.status;
      if (!retryable || attempt >= tries - 1) throw error;
      const waitMs = Math.min(120_000, 15_000 * 2 ** attempt);
      console.log(`  ${error?.status || error?.name || 'réseau'} -> pause ${Math.round(waitMs / 1000)} s`);
      await sleep(waitMs);
    }
  }
}

/** Valeurs dans l'ordre des positions (tableau ou objet indexé 0,1,2). */
function valuesInOrder(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort((a, b) => Number(a) - Number(b))
      .map((key) => value[key]);
  }
  return [];
}

/* ------------------------------------------------------------------ archives */

console.log(`résultats : ${args['results-url']}`);
// La page HTML n'embarque plus les rows (rendu client) : on extrait le chemin
// du proxy XHR et on lit la page 1 via cet endpoint.
let archivePath;
let firstPayload;
for (let archiveAttempt = 0; ; archiveAttempt += 1) {
  try {
    const pageHtml = await fetchJson(args['results-url']);
    const match = String(pageHtml.text).match(/ajax-sport-country-tournament-archive_\/1\/[A-Za-z0-9X/]+/);
    if (!match) throw new Error('chemin proxy introuvable dans la page');
    archivePath = match[0].replace(/\/$/, '');
    const proxyUrl = `https://www.oddsportal.com/proxy/${archivePath}`;
    firstPayload = await fetchJson(proxyUrl);
    const rows = firstPayload?.data?.d?.rows;
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('archive vide (pas de rows)');
    break;
  } catch (error) {
    if (archiveAttempt >= 6) throw error;
    const waitMs = Math.min(180_000, 20_000 * 2 ** archiveAttempt);
    console.log(`  archive: ${error?.message || error} -> pause ${Math.round(waitMs / 1000)} s`);
    await sleep(waitMs);
  }
}
const firstRows = firstPayload.data.d.rows;
const pagination = firstPayload.data.d.pagination || {};
const pageCount = Number(pagination.pageCount) || 1;
console.log(`page 1/${pageCount} : ${firstRows.length} matchs`);

const proxyBase = String(pagination.url || `https://www.oddsportal.com/${archivePath}`).replace(
  'https://www.oddsportal.com/',
  'https://www.oddsportal.com/proxy/'
);
let rows = [...firstRows];
if (pageCount > 1) {
  for (let page = 2; page <= pageCount; page += 1) {
    const payload = await fetchJson(`${proxyBase}/page/${page}/`);
    const pageRows = payload?.data?.d?.rows || [];
    console.log(`page ${page}/${pageCount} : ${pageRows.length} matchs`);
    rows = rows.concat(pageRows);
  }
}

const fixtures = rows.map(normalizeArchiveRow).filter((f) => f.fixtureId);
console.log(`${fixtures.length} matchs au total, ${known.size} déjà collectés`);

/* ------------------------------------------------------------------- marchés */

const ORDINALS = ['1', 'X', '2'];
const OU_LINES = [1.5, 2.5, 3.5];

function openingsMapFor(entry, outcomeIds) {
  const openings = new Map();
  for (const [bookmakerId, values] of Object.entries(entry.openingOdd || {})) {
    const list = valuesInOrder(values);
    list.forEach((value, index) => {
      const outcomeId = outcomeIds[index];
      if (outcomeId && Number.isFinite(value) && value > 1) {
        openings.set(`${outcomeId}|${bookmakerId}`, value);
      }
    });
  }
  return openings;
}

function cellsForPair(entry, positions, hcp = null) {
  const outcomeIds = valuesInOrder(entry.outcomeId);
  const cells = [];
  for (const [bookmakerId, values] of Object.entries(entry.odds || {})) {
    valuesInOrder(values).forEach((value, index) => {
      const position = positions[index];
      const outcomeId = outcomeIds[index];
      if (position && Number.isFinite(value) && value > 1) {
        cells.push({ outcomeId, position, odds: value, bookmakerId, ...(hcp ? { hcp } : {}) });
      }
    });
  }
  return cells;
}

function buildPairMarket(entry, { market, positions, hcp = null }) {
  const outcomeIds = valuesInOrder(entry.outcomeId);
  return buildSides(cellsForPair(entry, positions, hcp), {
    market,
    openings: openingsMapFor(entry, outcomeIds),
  });
}

function buildHalfTime(entry) {
  const positions = ['0', '1', '2'];
  const outcomeIds = valuesInOrder(entry.outcomeId);
  const outcomeMap = new Map(outcomeIds.map((id, index) => [String(id), ORDINALS[index] || null]));
  const cells = [];
  for (const [bookmakerId, values] of Object.entries(entry.odds || {})) {
    valuesInOrder(values).forEach((value, index) => {
      if (Number.isFinite(value) && value > 1) {
        cells.push({ outcomeId: outcomeIds[index], position: positions[index], odds: value, bookmakerId });
      }
    });
  }
  const openings = new Map();
  for (const [bookmakerId, values] of Object.entries(entry.openingOdd || {})) {
    valuesInOrder(values).forEach((value, index) => {
      if (outcomeIds[index] && Number.isFinite(value) && value > 1) {
        openings.set(`${outcomeIds[index]}|${bookmakerId}`, value);
      }
    });
  }
  return buildSides(cells, { market: 'half-time', outcomeMap, openings });
}

function marketFromFeeds(payload) {
  const back = payload?.data?.d?.oddsdata?.back || {};
  return Object.values(back);
}

/** Convertit les cotes 1X2 de la page d'archives en cellules pour buildSides. */
function cellsFromArchive(fixture) {
  const cells = [];
  const outcomeMap = new Map();
  for (const side of fixture.markets['1x2'] || []) {
    outcomeMap.set(String(side.outcomeId), side.label);
    for (const [bookmaker, odds] of Object.entries(side.oddsByBookmaker || {})) {
      if (Number.isFinite(odds)) {
        cells.push({
          outcomeId: side.outcomeId,
          position: side.label,
          odds,
          bookmakerId: bookmaker.replace('book-', ''),
          bt: '1',
          sc: '2',
          hcp: 'E-1-2-0-0-0',
        });
      }
    }
  }
  return { cells, outcomeMap };
}

function oddsUrl(fixtureId, bt, sc) {
  return `https://www.oddsportal.com/proxy/match-event/1-1-${fixtureId}-${bt}-${sc}.dat?geo=en&lang=en`;
}

async function collectMarkets(fixture) {
  const markets = {};

  const { cells: ftCells, outcomeMap } = cellsFromArchive(fixture);
  markets['1x2'] = buildSides(ftCells, { market: '1x2', outcomeMap });

  if (args['ft-opening']) {
    const ft = await fetchJson(oddsUrl(fixture.fixtureId, 1, 2));
    const entry = marketFromFeeds(ft)[0];
    if (entry) {
      const outcomeIds = valuesInOrder(entry.outcomeId);
      const openings = new Map();
      for (const [bookmakerId, values] of Object.entries(entry.openingOdd || {})) {
        valuesInOrder(values).forEach((value, index) => {
          if (outcomeIds[index] && Number.isFinite(value) && value > 1) {
            openings.set(`${outcomeIds[index]}|${bookmakerId}`, value);
          }
        });
      }
      markets['1x2'] = buildSides(ftCells, { market: '1x2', outcomeMap, openings });
    }
  }

  const btsFeed = await fetchJson(oddsUrl(fixture.fixtureId, 13, 2));
  const btsEntry = marketFromFeeds(btsFeed)[0];
  if (btsEntry) markets.btts = buildPairMarket(btsEntry, { market: 'btts', positions: ['y', 'n'] });

  const ouFeed = await fetchJson(oddsUrl(fixture.fixtureId, 2, 2));
  for (const entry of marketFromFeeds(ouFeed)) {
    const line = Number(entry.handicapValue);
    if (!OU_LINES.includes(line)) continue;
    markets[`over-under-${String(line).replace('.', '-')}`] = buildPairMarket(entry, {
      market: `over-under-${String(line).replace('.', '-')}`,
      positions: ['1', '2'],
      hcp: `E-2-2-0-${line}-0`,
    });
  }

  const htFeed = await fetchJson(oddsUrl(fixture.fixtureId, 1, 3));
  const htEntry = marketFromFeeds(htFeed)[0];
  if (htEntry) markets['half-time'] = buildHalfTime(htEntry);

  return markets;
}

/* -------------------------------------------------------------------- boucle */

const limit = Math.max(0, Number(args.limit) || 0);
const start = Math.max(0, Number(args.start) || 0);
const queue = fixtures.slice(start).filter((f) => !known.has(String(f.fixtureId)));
const target = limit ? queue.slice(0, limit) : queue;
console.log(`${target.length} matchs à collecter, délai ${delayMs} ms entre appels`);

let processed = 0;
let errors = 0;
const startedAt = Date.now();

for (const fixture of target) {
  const label = `${fixture.date || '?'} ${fixture.home || '?'}-${fixture.away || '?'}`;
  try {
    const markets = await collectMarkets(fixture);
    const observation = buildObservation({
      fixture,
      markets,
      capturedAt: new Date().toISOString(),
      source: 'oddsportal',
      sourceUrl: fixture.url,
    });
    observations.push(observation);
    known.add(String(fixture.fixtureId));
    const tmp = `${outPath}.tmp`;
    await writeFile(tmp, JSON.stringify(observations, null, 2));
    await rename(tmp, outPath);
    processed += 1;

    const perMatch = (Date.now() - startedAt) / processed;
    const remaining = target.length - processed;
    const etaMin = Math.round((perMatch * remaining) / 60_000);
    const books = (markets['1x2'] || []).reduce((n, side) => Math.max(n, side.bookmakers || 0), 0);
    console.log(
      `[${processed}/${target.length}] ${label} | ${observation.signature.code} | ` +
        `${observation.signature.complet ? 'complète' : 'partielle'} | books=${books} | ` +
        `~${Math.round(perMatch / 1000)} s/match | ETA ${etaMin} min`
    );
  } catch (error) {
    errors += 1;
    console.log(`[${fixture.fixtureId}] ERREUR ${error?.status || ''} ${error?.message || error}`);
  }
}

console.log(
  `terminé : ${processed} ajoutés, ${errors} erreurs, ${observations.length} observations ` +
    `en ${Math.round((Date.now() - startedAt) / 60_000)} min -> ${outPath}`
);
