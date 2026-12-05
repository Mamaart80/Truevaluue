import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { parseResultsPage, parseOddsHtml, openingFromHistory } from '../src/betexplorer-client.mjs';
import { normalizeArchivePage } from '../src/parse-archive.mjs';
import { parseResponse } from '../src/oddsportal-client.mjs';
import { buildSides, buildObservation, labOutcomeFor, observationMetrics } from '../src/lab-observation.mjs';

const fixture = (name) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', name), 'utf8');
const oddsHtml = (name) => JSON.parse(fixture(name)).odds;

test('résultats BetExplorer : 380 matchs, scores, dates et cotes 1X2', () => {
  const rows = parseResultsPage(fixture('results.html'));
  assert.equal(rows.length, 380);
  const first = rows.find((r) => r.fixtureId === '44RKa9ke');
  assert.ok(first);
  assert.equal(first.date, '2025-05-25');
  assert.equal(first.home, 'Bournemouth');
  assert.equal(first.away, 'Leicester');
  assert.deepEqual([first.homeScore, first.awayScore], [2, 0]);
  assert.deepEqual(first.markets['1x2'].map((s) => s.label), ['1', 'X', '2']);
  assert.deepEqual(first.markets['1x2'].map((s) => s.odds), [1.32, 5.44, 8.37]);
});

test('archives OddsPortal : score mi-temps et issues 1X2 pour la même saison', () => {
  const { fixtures } = normalizeArchivePage(fixture('op-results.html'));
  assert.equal(fixtures.length, 50);
  const southampton = fixtures.find((f) => f.fixtureId === 'hnqjYTeK');
  assert.ok(southampton);
  assert.deepEqual([southampton.homeHt, southampton.awayHt], [0, 1]);
  assert.equal(southampton.mapping.mappingOk, true);
});

test('déchiffrement du flux de cotes OddsPortal', () => {
  const feed = parseResponse(fixture('op-feed-encrypted.txt'));
  const entry = feed.d.oddsdata.back['E-1-2-0-0-0'];
  assert.ok(entry);
  assert.equal(entry.bettingTypeId, 1);
  assert.equal(entry.scopeId, 2);
  assert.equal(entry.odds['14']['2'], 1.24);
  assert.equal(entry.openingOdd['14']['2'], 1.33);
});

test('ouverture BetExplorer depuis /archive-odds/', () => {
  assert.equal(openingFromHistory(JSON.parse(fixture('archive-odds.json'))), 7);
});

test('tableaux de cotes : libellés sans invention', () => {
  const ft = parseOddsHtml(oddsHtml('odds-1x2.json'));
  assert.ok(ft.sides.length > 20);
  const ou = parseOddsHtml(oddsHtml('odds-ou.json')).sides.filter((s) => s.hcp === 'E-2-2-0-2.5-0');
  assert.ok(ou.length > 0, 'ligne over-under 2.5 présente');
  assert.deepEqual([...new Set(ou.map((s) => s.position))].sort(), ['1', '2']);
  const bts = parseOddsHtml(oddsHtml('odds-bts.json')).sides;
  assert.deepEqual([...new Set(bts.filter((s) => s.hcp).map((s) => s.position))].sort(), ['n', 'y']);
});

test('adaptateur : observation complète et métriques', () => {
  const rows = parseResultsPage(fixture('results.html'));
  const row = rows.find((r) => r.fixtureId === 'hnqjYTeK');
  assert.ok(row, 'le match des tableaux de cotes est dans la page de résultats');
  const ftCells = parseOddsHtml(oddsHtml('odds-1x2.json')).sides;
  const outcomeMap = new Map(row.markets['1x2'].map((s) => [String(s.outcomeId), s.label]));
  const markets = {
    '1x2': buildSides(ftCells, { market: '1x2', outcomeMap }),
    btts: buildSides(parseOddsHtml(oddsHtml('odds-bts.json')).sides.filter((s) => s.hcp), { market: 'btts' }),
    'over-under-2-5': buildSides(
      parseOddsHtml(oddsHtml('odds-ou.json')).sides.filter((s) => s.hcp === 'E-2-2-0-2.5-0'),
      { market: 'over-under-2-5' }
    ),
  };
  // Le match de la fixture n'est pas celui des tableaux de cotes : on n'utilise
  // ces derniers que pour vérifier la forme des sides, pas le résultat.
  for (const sides of Object.values(markets)) {
    assert.ok(sides.length >= 2);
    for (const side of sides) {
      assert.ok(side.label);
      assert.ok(Number.isFinite(side.probPct));
      assert.ok(Number.isFinite(side.consensusOdds));
    }
  }
  const obs = buildObservation({
    fixture: { ...row, homeHt: 0, awayHt: 1 },
    markets,
    capturedAt: '2026-12-05T00:00:00.000Z',
  });
  assert.equal(obs.source, 'betexplorer');
  assert.equal(obs.signature.complet, false, 'blocs absents => signature incomplète, jamais inventée');
  assert.equal(obs.results.resultVerified, null);
  assert.equal(labOutcomeFor('1x2', obs.results), '2');
  assert.equal(labOutcomeFor('btts', obs.results), 'Oui');
  const metrics = observationMetrics([obs]);
  assert.equal(metrics['1x2'].n, 1);
  assert.equal(metrics['over-under-1-5'].n, 0, 'marché absent => aucune donnée');
});
