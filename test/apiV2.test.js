import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server.js';
import { buildBilan, buildEcarts } from '../src/apiV2.js';
import { CalibrationStore } from '../src/calibration.js';
import { MarketKey } from '../src/market.js';

function makeSources() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-v2-'));
  const file = path.join(dir, 'observations.json');
  const futureDate = new Date(Date.now() + 4 * 3_600_000).toISOString();
  const scraper = {
    fetch: async (key) => ({
      source: 'live',
      ageSeconds: 12,
      error: null,
      rows:
        key === MarketKey.OneXTwo
          ? [
              {
                home: 'PSG',
                away: 'Lyon',
                league: 'Ligue 1',
                country: 'fra',
                date: futureDate,
                coef_1: 1.7,
                coef_1_new: 1.7,
                coef_x: 4,
                coef_2: 5.5,
                volume_1: 12000,
                volume_x: 2000,
                volume_2: 1000,
              },
            ]
          : [],
    }),
    cached: () => ({ ageSeconds: 12, rows: [] }),
  };
  const polymarket = {
    cache: new Map([['k', { at: Date.now() - 30_000 }]]),
    quote: async () => ({
      slug: 'psg-vs-lyon',
      url: 'https://polymarket.com/event/psg-vs-lyon',
      title: 'PSG vs. Lyon',
      volume: 30000,
      liquidity: 8000,
      markets: {
        [MarketKey.OneXTwo]: {
          liquidity: 8000,
          spread: 0.02,
          usable: true,
          outcomes: [
            { label: '1', novig_pct: 55, price: 0.55, bid: 0.54, ask: 0.56 },
            { label: 'N', novig_pct: 25, price: 0.25, bid: 0.24, ask: 0.26 },
            { label: '2', novig_pct: 20, price: 0.2, bid: 0.19, ask: 0.21 },
          ],
        },
      },
    }),
  };
  const cfg = {
    port: 0,
    polymarketEnabled: true,
    espnEnabled: true,
    sportscoreDisabled: true,
    adminPasscode: 'test-admin-secret-123',
  };
  return {
    dir,
    sources: {
      cfg,
      scraper,
      polymarket,
      espn: { many: async () => ({ events: [], errors: [] }), cache: new Map() },
      sportscore: { many: async () => ({ events: [], warnings: [] }), cache: new Map() },
      calibration: new CalibrationStore(file),
    },
  };
}

async function withServer(t, fn) {
  const { dir, sources } = makeSources();
  const app = createApp(sources);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, sources);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Phase 3 : les 5 routes v2 répondent au contrat sans clé interne', async (t) => {
  await withServer(t, async (base) => {
    const ecarts = await fetch(`${base}/api/v2/ecarts`).then((r) => r.json());
    assert.equal(ecarts.ok, true);
    assert.ok(Array.isArray(ecarts.ecarts));
    assert.equal(ecarts.total, ecarts.ecarts.length);
    for (const c of ecarts.ecarts) {
      for (const forbidden of ['sort_key', 'score_sort', 'interest_score', 'confidence_score', 'recommendation', 'score']) {
        assert.equal(Object.hasOwn(c, forbidden), false, `${forbidden} exposé`);
      }
      assert.ok(['net', 'mv', 'ct', 'conv', 'flow'].includes(c.type));
      assert.ok(Object.hasOwn(c, 'valeur_nette_pts'));
      assert.ok(Object.hasOwn(c, 'niveau'));
      assert.ok(Object.hasOwn(c, 'fraicheur'));
    }

    for (const type of ['net', 'mv', 'ct', 'conv', 'flow', 'inconnu']) {
      const r = await fetch(`${base}/api/v2/ecarts?type=${type}`).then((x) => x.json());
      assert.equal(r.ok, true);
      assert.equal(r.type, type === 'inconnu' ? 'all' : type);
    }

    if (ecarts.ecarts.length > 0) {
      const id = encodeURIComponent(ecarts.ecarts[0].id);
      const detail = await fetch(`${base}/api/v2/ecarts/${id}`).then((r) => r.json());
      assert.equal(detail.ok, true);
      assert.ok(Array.isArray(detail.toutes_issues));
      assert.ok(Array.isArray(detail.historique_ecart));
      assert.equal(detail.source_historique, 'aucune donnée');
    }
    const missing = await fetch(`${base}/api/v2/ecarts/nope`).then((r) => r.json());
    assert.equal(missing.ok, false);

    const matchs = await fetch(`${base}/api/v2/matchs?q=PSG`).then((r) => r.json());
    assert.equal(matchs.ok, true);
    assert.ok(matchs.matchs.length >= 1);
    assert.equal(typeof matchs.matchs[0].has_betfair, 'boolean');
    assert.equal(typeof matchs.matchs[0].has_polymarket, 'boolean');

    const bilan = await fetch(`${base}/api/v2/bilan`).then((r) => r.json());
    assert.equal(bilan.ok, true);
    assert.ok(Object.hasOwn(bilan.precision, 'n'));
    assert.ok(Array.isArray(bilan.fiabilite));
    for (const f of bilan.fiabilite) {
      assert.ok(Object.hasOwn(f, 'n'));
      assert.ok(!/Mouvements 24 h|Propositions|Gagné|Perdu|confiance/i.test(f.libelle));
    }
    assert.ok(Object.hasOwn(bilan.rendement_theorique, 'roi_n'));
    assert.ok(bilan.rendement_theorique.avertissement.includes('garantie'));

    const status = await fetch(`${base}/api/v2/sources/status`).then((r) => r.json());
    assert.equal(status.ok, true);
    assert.equal(status.sources.length, 4);
    for (const s of status.sources) {
      assert.ok(['ok', 'retard', 'panne'].includes(s.etat));
      assert.ok(Object.hasOwn(s, 'age_s'));
    }
    assert.ok(status.persistance);
    assert.ok(status.snapshots);

    // Ancien Laboratoire supprimé : ces routes ne doivent plus exister.
    for (const url of ['/api/v2/laboratoire', '/api/v2/laboratoire/configuration?code=1%7COui%7CX%7CG2']) {
      assert.equal((await fetch(`${base}${url}`)).status, 404, `${url} encore exposé`);
    }
  });
});

test('Bilan : taux et derniers résultats viennent des observations réelles', () => {
  const now = Date.now();
  const report = {
    summary: {
      settled_matches: 3,
      brier_bf: 0.2,
      brier_pm: 0.21,
      reco_roi_u: -1,
      reco_roi_n: 2,
    },
    by_category: [],
    observations: [
      { status: 'settled', home: 'A', away: 'B', market_short: '1X2', home_score: 1, away_score: 0, reco_result: 'win', date: new Date(now - 2 * 86_400_000).toISOString() },
      { status: 'settled', home: 'C', away: 'D', market_short: 'BTTS', home_score: 1, away_score: 1, reco_result: 'loss', date: new Date(now - 86_400_000).toISOString() },
      { status: 'settled', home: 'E', away: 'F', market_short: '1X2', home_score: 2, away_score: 2, reco_result: 'push', date: new Date(now).toISOString() },
      { status: 'pending', home: 'G', away: 'H', market_short: '1X2', reco_result: null, date: new Date(now).toISOString() },
    ],
  };
  const bilan = buildBilan({ calibrationReport: report, periode: '30' });
  // 1 victoire et 1 défaite décidées : le remboursé et l'en-attente sont exclus.
  assert.equal(bilan.precision.taux_confirmation, 50);
  assert.equal(bilan.derniers_resultats.length, 3);
  assert.deepEqual(
    bilan.derniers_resultats.map((r) => r.resultat).sort(),
    ['Confirmé', 'Infirmé', 'Remboursé']
  );
  assert.equal(bilan.derniers_resultats.find((r) => r.resultat === 'Confirmé').score, '1-0');

  // Aucune observation décidée : taux inconnu, jamais 0.
  const vide = buildBilan({ calibrationReport: { summary: {}, observations: [] }, periode: '30' });
  assert.equal(vide.precision.taux_confirmation, null);
  assert.deepEqual(vide.derniers_resultats, []);
});

test('Convergences : accord Betfair × Polymarket exposé comme carte d’analyse', () => {
  const configurations = {
    rows: [
      {
        fixture_key: 'a-b',
        home: 'A',
        away: 'B',
        league: 'L',
        date: '2026-11-27T19:00:00Z',
        pm_liquidity: 6000,
        total_volume_bf: 10000,
        markets: [
          {
            market: '1x2',
            short: '1X2',
            source_bf: true,
            source_pm: true,
            favorite: '1',
            pm_favorite: '1',
            favorite_pct: 55,
            pm_favorite_pct: 54,
            age_seconds: 10,
          },
        ],
        axes: {
          concordance: {
            items: [{ status: 'convergence', pair: 'Betfair × Polymarket (1X2)', detail: 'Même favori 1' }],
          },
        },
      },
    ],
  };
  const cards = buildEcarts({ signals: { all_signals: [] }, configurations });
  assert.ok(cards.ecarts.some((c) => c.type === 'conv'));
  const conv = cards.ecarts.find((c) => c.type === 'conv');
  assert.equal(conv.betfair_pct, 55);
  assert.equal(conv.polymarket_pct, 54);
  assert.equal(conv.valeur_nette_pts, null);
  assert.equal(conv.niveau_label, 'Non applicable');
  assert.equal(buildEcarts({ signals: { all_signals: [] }, configurations, type: 'conv' }).total, 1);
  assert.equal(buildEcarts({ signals: { all_signals: [] }, configurations, type: 'net' }).total, 0);
});

test('Flux & retards : les signaux sans cote restent distincts des écarts nets', () => {
  const signals = {
    all_signals: [
      {
        id: 'flow::a-b::1x2::lag_pm',
        category: 'flow',
        signal_type: 'lag_pm',
        fixture_key: 'a-b',
        home: 'A',
        away: 'B',
        league: 'L',
        date: '2026-11-27T19:00:00Z',
        market_short: '1X2',
        side_label: '1',
        direction: 'buy_pm',
        detail: 'Retard Polymarket sur 1X2',
        net_edge_pp: 3,
        pm_liquidity: 6000,
        total_volume_bf: 9000,
        niveau: 'moyen',
        niveau_label: 'Moyen',
      },
    ],
  };
  const cards = buildEcarts({ signals }).ecarts;
  assert.equal(cards.length, 1);
  assert.equal(cards[0].type, 'flow');
  assert.equal(cards[0].flux.type, 'lag_pm');
  assert.equal(cards[0].flux.direction, 'buy_pm');
  assert.equal(cards[0].niveau, 'moyen');
  assert.equal(buildEcarts({ signals, type: 'flow' }).total, 1);
  assert.equal(buildEcarts({ signals, type: 'net' }).total, 0);
});

test('Écarts : la fraîcheur des cartes vient des âges de marché ou des heartbeats persistés', () => {
  const signals = { all_signals: [{ id: 'a-b::1x2::1', fixture_key: 'a-b', category: 'net', market: '1x2', side_label: '1' }] };
  const base = { rows: [{ fixture_key: 'a-b', home: 'A', away: 'B', markets: [{ source_bf: true, source_pm: true }] }] };
  const now = Date.now();
  const withAges = buildEcarts({
    signals,
    configurations: { rows: [{ ...base.rows[0], markets: [{ source_bf: true, bf_age_seconds: 30, source_pm: true, pm_age_seconds: 45 }] }] },
  });
  assert.equal(withAges.ecarts[0].fraicheur.betfair_age_s, 30);
  assert.equal(withAges.ecarts[0].fraicheur.polymarket_age_s, 45);
  assert.equal(withAges.ecarts[0].fixture_key, 'a-b');

  const withHeartbeats = buildEcarts({ signals, configurations: base, heartbeats: { betfair: now - 12_000, polymarket: now - 21_000 } });
  assert.ok(withHeartbeats.ecarts[0].fraicheur.betfair_age_s >= 11);
  assert.ok(withHeartbeats.ecarts[0].fraicheur.polymarket_age_s >= 20);
});

test('Phase 6 : SHOW_PM_LINKS=0 retire les liens Polymarket de l’API v2', () => {
  const signals = {
    all_signals: [
      {
        id: 'x', category: 'executable', fixture_key: 'a-b', home: 'A', away: 'B', league: 'L',
        date: '2026-11-27T19:00:00Z', market_short: '1X2', side_label: '1', net_edge_pp: 5,
        pm_liquidity: 9000, total_volume_bf: 10000, niveau: 'fort', pm_url: 'https://polymarket.com/e',
        recommendation: { bf_pct: 62, pm_exec_pct: 55, pm_spread_pts: 2 },
      },
    ],
  };
  assert.equal(buildEcarts({ signals }).ecarts[0].pm_url, 'https://polymarket.com/e');
  assert.equal(buildEcarts({ signals, showPmLinks: false }).ecarts[0].pm_url, null);
});

test('Phase 3 : cas dégradés — source en panne et aucun écart', async (t) => {
  await withServer(t, async (base, sources) => {
    sources.scraper.fetch = async () => ({ source: 'live', ageSeconds: 0, error: 'source down', rows: [] });
    sources.scraper.cached = () => null;
    const status = await fetch(`${base}/api/v2/sources/status`).then((r) => r.json());
    assert.equal(status.sources[0].etat, 'panne');
    assert.equal(status.sources[0].age_s, null);

    const ecarts = await fetch(`${base}/api/v2/ecarts`).then((r) => r.json());
    assert.equal(ecarts.ok, true);
    assert.equal(ecarts.total, 0);
    assert.deepEqual(ecarts.ecarts, []);
  });
});

test('Phase 3.1 : la synchronisation écrit de vrais points gap_snapshots', async (t) => {
  await withServer(t, async (base) => {
    const login = await fetch(`${base}/api/auth/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'test-admin-secret-123' }),
    }).then((r) => r.json());
    assert.equal(login.ok, true);
    const sync = await fetch(`${base}/api/calibration/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${login.token}` },
    }).then((r) => r.json());
    assert.equal(sync.ok, true);
    assert.ok(sync.gap_snapshots >= 1);

    const ecarts = await fetch(`${base}/api/v2/ecarts`).then((r) => r.json());
    const net = ecarts.ecarts.find((c) => c.type === 'net');
    assert.ok(net);
    const detail = await fetch(`${base}/api/v2/ecarts/${encodeURIComponent(net.id)}`).then((r) => r.json());
    assert.equal(detail.source_historique, 'gap_snapshots');
    assert.ok(detail.historique_ecart.length >= 1);
    assert.ok(detail.historique_ecart.every((p) => typeof p.ts === 'string'));
  });
});

test('Phase 3 : les anciennes routes restent vivantes et marquées dépréciées', async (t) => {
  await withServer(t, async (base) => {
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    const cmp = await fetch(`${base}/api/compare`);
    assert.equal(cmp.status, 200);
    assert.equal(cmp.headers.get('deprecation'), 'true');
    const v2 = await fetch(`${base}/api/v2/sources/status`);
    assert.equal(v2.headers.get('deprecation'), null);
  });
});
