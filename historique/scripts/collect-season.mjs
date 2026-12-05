/**
 * Collecte historique BetExplorer -> observations au format Observatoire.
 * Projet isolé : aucun fichier de Truevaluue n'est lu en écriture ni modifié.
 *
 * Usage :
 *   node scripts/collect-season.mjs \
 *     --season-url https://www.betexplorer.com/football/england/premier-league-2024-2025/results/ \
 *     --ht-url https://www.oddsportal.com/football/england/premier-league-2024-2025/results/ \
 *     --limit 2 --delay 2500 --out data/observations/premier-league-2024-2025.json
 *
 * `--ht-url` est facultatif : il ne sert qu'à récupérer les scores mi-temps et
 * les cotes 1X2 mi-temps (une seule page par saison, même source de données).
 */
/* global console */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { BetExplorerClient, parseResultsPage, parseOddsHtml } from '../src/betexplorer-client.mjs';
import { getJson } from '../src/oddsportal-client.mjs';
import { normalizeArchivePage } from '../src/parse-archive.mjs';
import { buildObservation, buildSides, labOutcomeFor } from '../src/lab-observation.mjs';

const { values: args } = parseArgs({
  options: {
    'season-url': {
      type: 'string',
      default: 'https://www.betexplorer.com/football/england/premier-league-2024-2025/results/',
    },
    'ht-url': { type: 'string' },
    limit: { type: 'string', default: '0' },
    delay: { type: 'string', default: '2000' },
    out: {
      type: 'string',
      default: 'data/observations/premier-league-2024-2025.json',
    },
    'opening-bookies': { type: 'string', default: '0' },
  },
});

const client = new BetExplorerClient({ delayMs: Number(args.delay) || 2000 });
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

console.log(`liste des matchs : ${args['season-url']}`);
const page = await client.resultsPage(args['season-url'], { raw: true });
const fixtures = parseResultsPage(page);
console.log(`${fixtures.length} matchs, ${known.size} déjà collectés`);

let htByFixture = new Map();
if (args['ht-url']) {
  // Une seule requête : les archives OddsPortal exposent score MT et cotes MT.
  try {
    const html = await getJson(args['ht-url'], { timeoutMs: 40_000 }).then((r) => r.text);
    const { fixtures: archive } = normalizeArchivePage(html);
    htByFixture = new Map(archive.map((f) => [String(f.fixtureId), f]));
    console.log(`scores mi-temps : ${htByFixture.size} matchs`);
  } catch {
    console.log('scores mi-temps indisponibles (signature partielle, aucune valeur inventée)');
  }
}

const limit = Number(args.limit) || 0;
const openingBookies = Math.max(0, Number(args['opening-bookies']) || 0);
let processed = 0;
let errors = 0;

for (const fixture of fixtures) {
  if (known.has(String(fixture.fixtureId))) continue;
  if (limit && processed >= limit) break;
  const ht = htByFixture.get(String(fixture.fixtureId));
  if (ht) {
    fixture.homeHt = ht.homeHt;
    fixture.awayHt = ht.awayHt;
  }

  try {
    const markets = {};
    const outcomeMap = new Map(fixture.markets['1x2'].map((s) => [String(s.outcomeId), s.label]));

    const ftHtml = await client.oddsHtml(fixture.fixtureId, 1, '1x2');
    const ftCells = parseOddsHtml(ftHtml).sides.filter((s) => s.hcp && s.bt === '1' && s.sc === '2');
    markets['1x2'] = buildSides(ftCells, { market: '1x2', outcomeMap });

    const btsHtml = await client.oddsHtml(fixture.fixtureId, 1, 'bts');
    const btsCells = parseOddsHtml(btsHtml).sides.filter((s) => s.hcp && s.position && ['y', 'n'].includes(s.position));
    markets.btts = buildSides(btsCells, { market: 'btts' });

    const ouHtml = await client.oddsHtml(fixture.fixtureId, 1, 'ou');
    const ouCells = parseOddsHtml(ouHtml).sides.filter((s) => s.hcp && s.bt === '2' && s.sc === '2');
    for (const line of [1.5, 2.5, 3.5]) {
      const wanted = `E-2-2-0-${line}-0`;
      const key = `over-under-${String(line).replace('.', '-')}`;
      markets[key] = buildSides(ouCells.filter((s) => s.hcp === wanted), { market: key });
    }

    // Cotes mi-temps : une requête OddsPortal chiffrée, déchiffrée localement.
    if (ht) {
      const url = `https://www.oddsportal.com/proxy/match-event/1-1-${fixture.fixtureId}-1-3.dat?geo=en&lang=en`;
      const feed = await getJson(url, { timeoutMs: 25_000 }).then((r) => r.data).catch(() => null);
      if (feed?.d?.oddsdata?.back) {
        const entry = Object.values(feed.d.oddsdata.back)[0];
        const htLabels = ['1', 'X', '2'];
        const cells = [];
        for (const [position, outcomeId] of Object.entries(entry.outcomeId || {})) {
          for (const [bookmakerId, odds] of Object.entries(entry.odds || {})) {
            cells.push({
              outcomeId,
              position,
              odds: odds?.[position],
              bookmakerId,
              hcp: 'E-1-3-0-0-0',
              bt: '1',
              sc: '3',
            });
          }
        }
        const htMap = new Map(Object.entries(entry.outcomeId || {}).map(([position, id]) => [String(id), htLabels[Number(position)] || null]));
        markets['half-time'] = buildSides(cells, { market: 'half-time', outcomeMap: htMap });
      }
    }

    // Ouverture : une requête par bookmaker/issue, limitée par `--opening-bookies`.
    if (openingBookies > 0) {
      for (const [key, sides] of Object.entries(markets)) {
        for (const side of sides) {
          const candidates = Object.keys(side.oddsByBookmaker || {}).slice(0, openingBookies);
          for (const ref of candidates) {
            const firstCell = [...ftCells, ...btsCells, ...ouCells].find(
              (c) => c.bookmakerId === ref.replace('book-', '') && c.outcomeId === side.outcomeId
            );
            if (!firstCell) continue;
            const history = await client
              .archiveOdds({
                outcomeId: firstCell.outcomeId,
                bookmakerId: firstCell.bookmakerId,
                bt: key === '1x2' || key === 'half-time' ? 1 : key === 'btts' ? 13 : 2,
                sc: key === 'half-time' ? 3 : 2,
                hcp: firstCell.hcp,
              })
              .catch(() => null);
            if (Array.isArray(history) && history.length) {
              const opening = Number.parseFloat(history.at(-1)?.odd);
              if (Number.isFinite(opening) && opening > 1) {
                side.openingOdds = opening;
                side.openingFrom = `${history.at(-1).date}`;
              }
            }
          }
        }
      }
    }

    const observation = buildObservation({ fixture, markets });
    observations.push(observation);
    known.add(String(fixture.fixtureId));
    await writeFile(outPath, JSON.stringify(observations, null, 2));
    processed += 1;
    const complete = observation.signature.complet ? 'complète' : 'partielle';
    console.log(
      `[${processed}] ${fixture.date} ${fixture.home}-${fixture.away} signature ${complete} ` +
        `marchés=${Object.values(markets).filter((s) => s.length).length} ` +
        `issue1x2=${labOutcomeFor('1x2', observation.results)}`
    );
  } catch (error) {
    errors += 1;
    console.log(`[${fixture.fixtureId}] ERREUR ${error.message}`);
  }
}

await writeFile(outPath, JSON.stringify(observations, null, 2));
console.log(`terminé : ${processed} ajoutés, ${errors} erreurs, ${observations.length} observations -> ${outPath}`);
