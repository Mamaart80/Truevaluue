/* global process, console */
/**
 * Explore les marchés disponibles pour un event OddsPortal : types de paris,
 * portées, libellés d'issues, cotes d'ouverture / clôture.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getJson } from '../src/oddsportal-client.mjs';

const EVENT = process.argv[2] || 'hnqjYTeK';
const outDir = path.resolve('artifacts/markets');
await mkdir(outDir, { recursive: true });

const base = 'https://www.oddsportal.com/proxy';
const shell = await getJson(`${base}/ajax-event-data-shell/${EVENT}/0/`);
const data = shell.data.d || shell.data;
const event = data.eventData;
const meta = {
  event,
  eventBody: data.eventBody,
  keys: Object.keys(data),
};
await writeFile(path.join(outDir, 'shell.json'), JSON.stringify(shell.data, null, 2));
console.log(`event ${EVENT}: ${event.home} - ${event.away}, ${event.tournamentName}`);
const body = data.eventBody || {};
const startSeconds = Number(body.startDate || event.startDate);
console.log(`date=${startSeconds ? new Date(startSeconds * 1000).toISOString() : '?'} keys=${Object.keys(data).join(',')}`);
console.log(`body.startDate=${body.startDate} result=${body.text?.replace(/&nbsp;/g, ' ')} nav keys=${Object.keys(data.nav || {}).length}`);

const nav = (await getJson(`${base}/ajax-event-nav/${EVENT}/0/`)).data;
await writeFile(path.join(outDir, 'nav.json'), JSON.stringify(nav, null, 2));
console.log(`nav: ${JSON.stringify(nav).slice(0, 400)}`);

const firstFeedUrl = `${base}/match-event/${event.versionId}-${event.sportId}-${event.eventId}-${data.defaultBettingType}-${data.defaultScope}.dat?geo=en&lang=en`;
const firstFeed = await getJson(firstFeedUrl);
await writeFile(path.join(outDir, 'feed-default.json'), JSON.stringify(firstFeed.data, null, 2));
const bettingTypes = Object.keys(firstFeed.data?.d?.nav || {});
console.log(`betting types: ${bettingTypes.join(',')}`);

const summaries = [];
for (const betId of bettingTypes.sort((a, b) => Number(a) - Number(b))) {
  for (const scopeId of [1, 2, 3, 4]) {
    const url = `${base}/match-event/${event.versionId}-${event.sportId}-${event.eventId}-${betId}-${scopeId}.dat?geo=en&lang=en`;
    try {
      const { data: feed } = await getJson(url, { timeoutMs: 30_000 });
      const back = feed?.d?.oddsdata?.back || {};
      const entries = Object.entries(back);
      if (!entries.length) continue;
      const first = entries[0][1];
      const summary = {
        betId: Number(betId),
        scopeId,
        keys: entries.map(([k]) => k),
        outcomeIds: first.outcomeId,
        firstOdds: first.odds,
        firstOpening: first.openingOdd,
        bookmakers: Object.keys(first.odds || {}).length,
      };
      summaries.push(summary);
      await writeFile(path.join(outDir, `feed-${betId}-${scopeId}.json`), JSON.stringify(feed, null, 2));
      console.log(`bt=${betId} sc=${scopeId} keys=${summary.keys.join('|')} bookies=${summary.bookmakers} outcomes=${JSON.stringify(first.outcomeId)}`);
    } catch (error) {
      console.log(`bt=${betId} sc=${scopeId} -> ${error.message}`);
    }
  }
}
await writeFile(path.join(outDir, 'summary.json'), JSON.stringify({ meta, summaries }, null, 2));
console.log(`ok -> ${outDir}`);
