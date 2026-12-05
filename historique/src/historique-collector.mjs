/* global console, fetch */
/**
 * Collecte par lots de l'Observatoire historique. Une seule requête de liste
 * par saison, puis ~3 appels BetExplorer par match, avec curseur persistant.
 * Aucun appel n'est fait en parallèle.
 */
import { BetExplorerClient, parseResultsPage, parseOddsHtml } from './betexplorer-client.mjs';
import { getJson } from './oddsportal-client.mjs';
import { normalizeArchivePage } from './parse-archive.mjs';
import { buildObservation, buildSides, labOutcomeFor } from './lab-observation.mjs';

const DEFAULT_SEASON =
  'https://www.betexplorer.com/football/england/premier-league-2024-2025/results/';
const DEFAULT_HT =
  'https://www.oddsportal.com/football/england/premier-league-2024-2025/results/';

export function createHistoriqueCollector({
  store,
  hydration = null,
  seasonUrl = DEFAULT_SEASON,
  htUrl = DEFAULT_HT,
  fetchImpl = fetch,
} = {}) {
  const client = new BetExplorerClient({ delayMs: 2000, fetchFn: fetchImpl });
  let running = false;
  let fixturesCache = null;
  let fixturesAt = 0;

  async function seasonFixtures(force = false) {
    const fresh = Date.now() - fixturesAt < 3_600_000;
    if (!force && fresh && fixturesCache) return fixturesCache;
    const html = await client.resultsPage(seasonUrl, { raw: true });
    const list = parseResultsPage(html);
    fixturesCache = list;
    fixturesAt = Date.now();
    return list;
  }

  async function loadHtScores(meta) {
    if (meta.htScores && Object.keys(meta.htScores).length) return meta.htScores;
    try {
      const html = await getJson(htUrl, { timeoutMs: 40_000 }).then((r) => r.text);
      const { fixtures } = normalizeArchivePage(html);
      const scores = {};
      for (const row of fixtures) {
        if (Number.isFinite(row.homeHt) && Number.isFinite(row.awayHt)) {
          scores[String(row.fixtureId)] = { homeHt: row.homeHt, awayHt: row.awayHt };
        }
      }
      return scores;
    } catch {
      return {};
    }
  }

  async function collectMarkets(fixture, { htScores = {}, htOdds = true, openingBookies = 0 } = {}) {
    const markets = {};
    const outcomeMap = new Map(fixture.markets['1x2'].map((s) => [String(s.outcomeId), s.label]));

    const ftCells = parseOddsHtml(await client.oddsHtml(fixture.fixtureId, 1, '1x2')).sides.filter(
      (s) => s.hcp && s.bt === '1' && s.sc === '2'
    );
    markets['1x2'] = buildSides(ftCells, { market: '1x2', outcomeMap });

    const btsCells = parseOddsHtml(await client.oddsHtml(fixture.fixtureId, 1, 'bts')).sides.filter(
      (s) => s.hcp && ['y', 'n'].includes(s.position)
    );
    markets.btts = buildSides(btsCells, { market: 'btts' });

    const ouCells = parseOddsHtml(await client.oddsHtml(fixture.fixtureId, 1, 'ou')).sides.filter(
      (s) => s.hcp && s.bt === '2' && s.sc === '2'
    );
    for (const line of [1.5, 2.5, 3.5]) {
      const key = `over-under-${String(line).replace('.', '-')}`;
      markets[key] = buildSides(ouCells.filter((s) => s.hcp === `E-2-2-0-${line}-0`), { market: key });
    }

    const ht = htScores[String(fixture.fixtureId)];
    if (ht) {
      fixture.homeHt = ht.homeHt;
      fixture.awayHt = ht.awayHt;
      if (htOdds) {
        try {
          const url = `https://www.oddsportal.com/proxy/match-event/1-1-${fixture.fixtureId}-1-3.dat?geo=en&lang=en`;
          const feed = await getJson(url, { timeoutMs: 20_000 }).then((r) => r.data);
          const entry = Object.values(feed?.d?.oddsdata?.back || {})[0];
          if (entry?.outcomeId) {
            const cells = [];
            for (const [position, outcomeId] of Object.entries(entry.outcomeId)) {
              for (const [bookmakerId, values] of Object.entries(entry.odds || {})) {
                cells.push({ outcomeId, position, odds: values?.[position], bookmakerId, hcp: 'E-1-3-0-0-0' });
              }
            }
            const htMap = new Map(
              Object.entries(entry.outcomeId).map(([position, id]) => [String(id), ['1', 'X', '2'][Number(position)] || null])
            );
            markets['half-time'] = buildSides(cells, { market: 'half-time', outcomeMap: htMap });
          }
        } catch {
          // OddsPortal peut être bloqué : la signature reste partielle, sans invention.
        }
      }
    }

    if (openingBookies > 0) {
      const allCells = [...ftCells, ...btsCells, ...ouCells];
      for (const [key, sides] of Object.entries(markets)) {
        for (const side of sides) {
          for (const ref of Object.keys(side.oddsByBookmaker || {}).slice(0, openingBookies)) {
            const cell = allCells.find(
              (c) => `book-${c.bookmakerId}` === ref && c.outcomeId === side.outcomeId
            );
            if (!cell) continue;
            try {
              const history = await client.archiveOdds({
                outcomeId: cell.outcomeId,
                bookmakerId: cell.bookmakerId,
                bt: key === '1x2' ? 1 : key === 'btts' ? 13 : 2,
                sc: 2,
                hcp: cell.hcp,
              });
              const opening = Number.parseFloat(history?.at(-1)?.odd);
              if (Number.isFinite(opening) && opening > 1) side.openingOdds = opening;
            } catch {
              /* ouverture absente : openingOdds reste null */
            }
          }
        }
      }
    }
    return markets;
  }

  async function runBatch({ limit = 20, htScores: useHt = true, htOdds = false, openingBookies = 0 } = {}) {
    if (running) return { skipped: 'collecte déjà en cours' };
    running = true;
    const startedAt = new Date().toISOString();
    try {
      if (hydration) await hydration;
      let meta = store.getMeta();
      if (meta.seasonUrl !== seasonUrl) meta = { ...meta, seasonUrl, cursor: 0, htScores: {} };
      const fixtures = await seasonFixtures();
      const htScores = useHt ? await loadHtScores(meta) : {};
      if (useHt && !Object.keys(meta.htScores || {}).length && Object.keys(htScores).length) {
        meta.htScores = htScores;
        await store.setMeta(meta);
      }

      const observations = store.getObservations();
      const known = new Set(observations.map((o) => String(o.fixtureId)));
      let added = 0;
      let errors = 0;
      let cursor = Number(meta.cursor) || 0;
      const end = Math.min(fixtures.length, cursor + Math.max(1, Number(limit) || 20));

      for (; cursor < end; cursor += 1) {
        const fixture = { ...fixtures[cursor] };
        if (known.has(String(fixture.fixtureId))) continue;
        try {
          const markets = await collectMarkets(fixture, { htScores, htOdds, openingBookies });
          observations.push(buildObservation({ fixture, markets }));
          known.add(String(fixture.fixtureId));
          added += 1;
        } catch (error) {
          errors += 1;
          console.error(`[historique] ${fixture.fixtureId}: ${error.message}`);
        }
        await store.setObservations(observations);
      }

      const nextMeta = {
        ...meta,
        cursor,
        total: fixtures.length,
        lastBatch: { startedAt, added, errors, finishedAt: new Date().toISOString() },
      };
      await store.setMeta(nextMeta);
      const flush = await store.flush();
      return {
        added,
        errors,
        cursor,
        total: fixtures.length,
        complete: cursor >= fixtures.length,
        observations: observations.length,
        flush,
      };
    } finally {
      running = false;
    }
  }

  return {
    runBatch,
    isRunning: () => running,
    seasonFixtures,
    latest: () => ({
      observations: store.getObservations().length,
      meta: store.getMeta(),
      complete: store.getMeta().cursor >= (fixturesCache?.length || 0),
    }),
    outcomeOf: (obs, market) => labOutcomeFor(market, obs?.results || {}),
  };
}
