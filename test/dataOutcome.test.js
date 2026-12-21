import test from 'node:test';
import assert from 'node:assert/strict';
import { bestMarketRoi, bestMarketRoiFromCells, configLeagueRoi, goalMarketLabel, goalsProfileLabel, matchHit, outcomeOf, pooledRoi, roiFrom } from '../site/modules/core.js';

test('outcomeOf : le score réel, jamais le favori', () => {
  assert.equal(outcomeOf('2-0'), '1');
  assert.equal(outcomeOf('0-2'), '2');
  assert.equal(outcomeOf('1-1'), 'N');
  assert.equal(outcomeOf('0–0'), 'N');
  assert.equal(outcomeOf(null), null);
  assert.equal(outcomeOf(''), null);
  assert.equal(outcomeOf('ab-1'), null);
});

test('matchHit : un favori « nul » (X/N) est unifié, le succès 1/X/2 est reconnu', () => {
  // favori domicile / extérieur
  assert.equal(matchHit('1', '1-0'), true);
  assert.equal(matchHit('1', '0-1'), false);
  assert.equal(matchHit('2', '0-1'), true);
  // match nul : favori « X » (Lab) vs score « N », doit compter comme confirmé
  assert.equal(matchHit('X', '1-1'), true);
  assert.equal(matchHit('X', '2-0'), false);
  // score absent ou favori inconnu → null, jamais faux positif
  assert.equal(matchHit('X', null), null);
  assert.equal(matchHit('', '1-1'), null);
  assert.equal(matchHit('foo', '1-1'), null);
  assert.equal(matchHit('1', 'xx'), null);
});

test('roiFrom : sans limite de paris cotés, nul seulement si non calculable', () => {
  assert.equal(roiFrom({ staked: 9, roiPct: 12.5 }), 12.5);
  assert.equal(roiFrom({ staked: 1, roiPct: -100 }), -100);
  assert.equal(roiFrom({ staked: 10, roiPct: 12.5 }), 12.5);
  assert.equal(roiFrom({ staked: 12, roiPct: 12.5 }, 10, 2), null);
  assert.equal(roiFrom({ staked: 12, roiPct: 12.5 }, 10, 10), 12.5);
  assert.equal(roiFrom({ staked: 0, roiPct: null }), null);
  assert.equal(roiFrom(null), null);
  // `n` compte les matchs/observations : `staked` (paris cotés) doit primer.
  assert.equal(roiFrom({ n: 3, staked: 18, roiPct: 7 }), 7);
});

test('bestMarketRoi : le marché le plus rentable parmi ceux au ROI calculable', () => {
  const best = bestMarketRoi({
    '1x2': { favorite: '1', roi_indicatif: { staked: 22, roiPct: 19.6 } },
    btts: { favorite: 'Oui', roi_indicatif: { staked: 22, roiPct: -19.8 } },
    'half-time': { favorite: '1', roi_indicatif: { staked: 15, roiPct: 40 } },
    'over-under-2-5': { favorite: 'Over', roi_indicatif: { staked: 9, roiPct: 80 } },
    'over-under-3-5': { favorite: 'Under', roi_indicatif: { staked: 22, roiPct: -5 } },
  });
  // Sans limite : over-under-2-5 (9 cotés, +80 %) l'emporte sur half-time (15 cotés, +40 %).
  assert.deepEqual(best, { key: 'over-under-2-5', label: 'Plus de 2,5 buts', roiPct: 80, staked: 9 });
  const onlySmall = bestMarketRoi({ '1x2': { favorite: '1', roi_indicatif: { staked: 3, roiPct: 70 } } });
  assert.deepEqual(onlySmall, { key: '1x2', label: 'Résultat', roiPct: 70, staked: 3 }, 'même à 3 paris cotés, le ROI calculable est retenu');
  assert.equal(bestMarketRoi(null), null);
  assert.equal(bestMarketRoi({}), null);
  const buts = bestMarketRoi({ 'over-under-2-5': { favorite: 'Over', roi_indicatif: { staked: 12, roiPct: 3 } } });
  assert.equal(buts.label, 'Plus de 2,5 buts', 'le libellé suit la direction du favori');
});

test('bestMarketRoiFromCells : meilleur marché d\'une ligue ou d\'une zone', () => {
  const cells = [
    { market: '1x2', league: 'FRANCE: Ligue 1', favorite: '1', n: 20, roi_indicatif: { staked: 20, roiPct: 5 } },
    { market: 'btts', league: 'FRANCE: Ligue 1', favorite: 'Oui', n: 20, roi_indicatif: { staked: 20, roiPct: 12 } },
    { market: 'btts', league: 'SPAIN: LaLiga', favorite: 'Oui', n: 20, roi_indicatif: { staked: 20, roiPct: 99 } },
    { market: 'over-under-1-5', league: 'FRANCE: Ligue 2', favorite: 'Over', n: 4, roi_indicatif: { staked: 4, roiPct: 90 } },
  ];
  const ligue = bestMarketRoiFromCells(cells, (c) => c.league === 'FRANCE: Ligue 1');
  assert.deepEqual(ligue, { key: 'btts', label: 'BTTS', roiPct: 12, staked: 20 });
  const zone = bestMarketRoiFromCells(cells, (c) => c.league.startsWith('FRANCE'));
  assert.equal(zone.roiPct, 90, 'sans limite : la cellule FRANCE Ligue 2 (4 cotés, +90 %) gagne la zone');
  assert.equal(bestMarketRoiFromCells(cells, () => false), null);
});

test('configLeagueRoi : meilleur marché prioritaire, repli roi_par_ligue poolé sinon', () => {
  const cfg = {
    par_ligue_marche: {
      'ENGLAND: Championship': {
        '1x2': { favorite: '1', roi_indicatif: { staked: 9, roiPct: -48.2 } },
        btts: { favorite: 'Oui', roi_indicatif: { staked: 9, roiPct: 40.2 } },
      },
    },
    roi_par_ligue: {
      'ENGLAND: Championship': { staked: 51, profitUnits: -2.7, roiPct: -5.3, n: 11, evaluable: 9 },
    },
  };
  // Sans limite de cotés : le meilleur marché (BTTS, 9 cotés) prime sur le poolé.
  const best = configLeagueRoi(cfg, 'ENGLAND: Championship');
  assert.equal(best.pooled, false);
  assert.equal(best.key, 'btts');
  assert.equal(best.roiPct, 40.2);
});

test('configLeagueRoi : marges sans par_ligue_marche, petit échantillon calculable', () => {
  // Payload marge (allègement Worker) : par_ligue_marche absent, roi_par_ligue seul.
  const marge = { roi_par_ligue: { 'GERMANY: 2. Bundesliga': { staked: 64, profitUnits: 0.7, roiPct: 1.1, n: 21 } } };
  assert.deepEqual(configLeagueRoi(marge, 'GERMANY: 2. Bundesliga'),
    { key: null, label: null, roiPct: 1.1, staked: 64, pooled: true });
  // Petit échantillon mais ROI calculable : il est rendu (poolé), pas masqué.
  const petit = { roi_par_ligue: { 'X: Y': { staked: 6, profitUnits: 3, roiPct: 50, n: 2 } } };
  assert.deepEqual(configLeagueRoi(petit, 'X: Y'), { key: null, label: null, roiPct: 50, staked: 6, pooled: true });
  assert.equal(configLeagueRoi({}, 'X: Y'), null);
  assert.equal(configLeagueRoi(null, 'X: Y'), null);
});

test('pooledRoi : somme staked/profitUnits, calculable dès le premier pari', () => {
  assert.deepEqual(pooledRoi([{ staked: 6, profitUnits: 3 }, { staked: 6, profitUnits: -1 }]),
    { roiPct: 16.7, staked: 12 });
  assert.deepEqual(pooledRoi([{ staked: 4, profitUnits: 3 }, { staked: 5, profitUnits: -1 }]), { roiPct: 22.2, staked: 9 });
  assert.equal(pooledRoi([{ staked: 0, profitUnits: null }, null, undefined]), null);
  assert.equal(pooledRoi([]), null);
  assert.equal(pooledRoi(null), null);
});

test('buildExplorerRows zone-mk : ROI poolé des cellules au lieu de null en dur', () => {
  const data = {
    cells: [
      { market: 'btts', league: 'ENGLAND: Premier League', n: 20, hits: 12, brier: 0.21, roi_indicatif: { staked: 18, profitUnits: 3.6, roiPct: 20 } },
      { market: 'btts', league: 'ENGLAND: Championship', n: 20, hits: 10, brier: 0.23, roi_indicatif: { staked: 12, profitUnits: -1.2, roiPct: -10 } },
      { market: '1x2', league: 'ENGLAND: Premier League', n: 4, hits: 2, brier: 0.25, roi_indicatif: { staked: 4, profitUnits: 2, roiPct: 50 } },
    ],
  };
  const rows = buildExplorerRows(data, 'zone-mk');
  const btts = rows.find((r) => r.zone === 'ENGLAND' && r.mk === 'btts');
  // (3,6 − 1,2) / 30 paris cotés = +8,0 %.
  assert.equal(btts.roi, 8);
  const unX = rows.find((r) => r.zone === 'ENGLAND' && r.mk === '1x2');
  assert.equal(unX.roi, 50, '4 paris cotés : ROI calculable rendu (2/4 = +50 %)');
});

test('goalMarketLabel : la direction du favori est explicite, la clé reste stable', () => {
  assert.equal(goalMarketLabel('over-under-2-5', 'Over'), 'Plus de 2,5 buts');
  assert.equal(goalMarketLabel('over-under-2-5', 'Under'), 'Moins de 2,5 buts');
  assert.equal(goalMarketLabel('over-under-1-5', 'Over'), 'Plus de 1,5 buts');
  // Sans favori connu, on ne invente pas de direction.
  assert.equal(goalMarketLabel('over-under-2-5', null), 'Buts 2,5');
  assert.equal(goalMarketLabel('1x2', '1'), 'Résultat');
  assert.equal(goalsProfileLabel('G2'), 'Plus de 1,5 · Moins de 2,5 · Moins de 3,5 buts');
});

import { buildExplorerRows, clearMatchesPages, loadMatchesPage, crossRow, crossMatchesParams, marginalByCode, marginalBlocks, signatureMatchesPattern } from '../site/modules/core.js';
import { renderHome, renderMarginalDetail, renderCrossDetail } from '../site/modules/views.js';

test('renderHome : trois cartes égales (Marché, Ligue, Configuration), échantillon exploitable en tête', () => {
  const cfg = (code, taux, joues) => ({
    code, taux, joues, n: joues + 1, brier: 0.2, roi: null, bestRoi: null,
    label: code, favori_confirmations: Math.round(taux * joues / 100), marches: {}, recent: null,
  });
  const html = renderHome({
    overview: { observations: 200 },
    configurations: [cfg('1 | Oui | 1 | G4', 90.9, 11), cfg('1 | Non | 1 | G3', 78.3, 46), cfg('2 | Non | X | G2', 60, 120)],
    markets: [{ key: '1x2', label: 'Résultat', n: 200, taux: 55, brier: 0.21, roi: -5, ic95: [53, 57] }],
    leagues: [{ name: 'Ligue A', stats: { evaluable: 150, taux: 58, brier: 0.2, ic95: [55, 61] }, upcoming: 2, roi: null }],
    matches: [], marges: [], zones: [], cells: [],
    patterns: { motifs: [], testsExplored: 0 },
    totalEvaluable: { evaluable: 177 },
  });
  assert.ok(html.includes('>Marché<') && html.includes('>Ligue<') && html.includes('>Configuration<'), 'trois dimensions à poids égal');
  assert.ok(html.includes('120 joués'), 'la config exploitable (120 joués) prime malgré un taux moindre');
  assert.ok(!html.includes('46 joués'));
  assert.ok(!html.includes('11 joués'));
  assert.ok(!html.includes('Meilleure configuration'), 'plus de « Meilleure configuration » en héros');
  assert.ok(html.includes('Cotes suivies') && html.includes('Configurations'));
});

test('buildExplorerRows : regroupements simples et croisés avec échantillon explicite', () => {
  const data = {
    configurations: [
      {
        code: '1 | Oui | ? | G2',
        label: 'Résultat : 1 · BTTS : Oui',
        taux: 100,
        brier: 0.16,
        roi: 20,
        roi_indicatif: { staked: 16, profitUnits: -3.2, roiPct: -20 },
        joues: 4,
        n: 5,
        recent: { depuis: '2026-10-22', fin: '2026-11-20', n: 3, evaluable: 3, hits: 3, taux: 100, brier: 0.16 },
        own: [{ league: 'Ligue A', up: false, res: 'c', favProb: 60 }],
        marches: {
          '1x2': { n: 4, taux: 100, brier: 0.16, favorite: '1', roi_indicatif: { staked: 4, roiPct: 70 } },
          btts: { n: 4, taux: 0, brier: 0.42, favorite: 'Oui', roi_indicatif: { staked: 12, roiPct: -50 } },
        },
        roi_par_ligue: { 'Ligue A': { staked: 12, roiPct: 20, n: 5, taux: 80, evaluable: 25, hits: 20, brier: 0.2 } },
      },
    ],
    marges: [
      { code: '1 | Oui | * | G2', label: 'Résultat : 1 · BTTS : Oui · Mi-temps : tous · Buts : G2', mask: '1101', blocsConnus: 3, marginal: true, taux: 90, brier: 0.18, roi: 5, joues: 40, n: 44 },
      { code: '1 | * | * | *', label: 'Résultat : 1 · BTTS : tous · Mi-temps : tous · Buts : tous', mask: '1000', blocsConnus: 1, marginal: true, taux: 70, brier: 0.22, roi: -2, joues: 120, n: 130 },
    ],
    zones: [{ name: 'ENGLAND', taux: 60, brier: 0.2, roi: 4, n: 300 }],
    markets: [{ key: '1x2', label: 'Résultat', n: 569, taux: 54.3, brier: 0.21, roi: -10.49, favorite: '1' }],
    leagues: [{ name: 'Ligue A', stats: { taux: 60, brier: 0.22, evaluable: 30 }, upcoming: 3, roi: 5 }],
    cells: [{ market: 'over-under-2-5', league: 'Ligue A', n: 12, hits: 7, taux: 58.3, brier: 0.24, favorite: 'Under' }],
  };

  const byCfg = buildExplorerRows(data, 'cfg');
  assert.equal(byCfg.length, 1);
  assert.equal(byCfg[0].n, 4);
  // ROI affiché = poolé tous marchés du payload (-20 % sur 16 cotés),
  // pas le maximum a posteriori (+70 % sur le seul 1X2).
  assert.equal(byCfg[0].roi, -20);
  assert.equal(byCfg[0].roiLabel, undefined);
  assert.equal(byCfg[0].recent.taux, 100);

  const byMarket = buildExplorerRows(data, 'mk');
  assert.equal(byMarket[0].label, 'Résultat');
  assert.equal(byMarket[0].n, 569);

  const byLeague = buildExplorerRows(data, 'lg');
  assert.equal(byLeague[0].n, 30);
  assert.equal(byLeague[0].roi, null, 'aucune cellule Ligue A avec ROI coté dans le jeu');

  const withCells = {
    ...data,
    cells: [
      { market: '1x2', league: 'Ligue A', favorite: '1', n: 20, taux: 55, brier: 0.24, roi_indicatif: { staked: 20, profitUnits: 0.8, roiPct: 4 } },
      { market: 'btts', league: 'Ligue A', favorite: 'Oui', n: 20, taux: 60, brier: 0.22, roi_indicatif: { staked: 20, profitUnits: 2.2, roiPct: 11 } },
    ],
  };
  const lgBest = buildExplorerRows(withCells, 'lg');
  assert.equal(lgBest[0].roi, 7.5, 'ligue : ROI poolé des cellules (pas le maximum, 11 %)');
  assert.equal(lgBest[0].roiLabel, undefined);

  const byBoth = buildExplorerRows(data, 'mk-lg');
  assert.equal(byBoth[0].label, 'Moins de 2,5 buts · Ligue A');
  assert.equal(byBoth[0].n, 12);
  assert.equal(byBoth[0].roi, null, 'pas de ROI par cellule marché×ligue');

  const byCfgMarket = buildExplorerRows(data, 'cfg-mk');
  assert.equal(byCfgMarket.length, 2);
  const oneXTwo = byCfgMarket.find((r) => r.mk === '1x2');
  assert.equal(oneXTwo.roi, 70, 'ROI calculable dès 4 paris cotés, plus de seuil');

  const byCfgLeague = buildExplorerRows(data, 'cfg-lg');
  assert.equal(byCfgLeague.length, 1);
  assert.equal(byCfgLeague[0].taux, 80, 'stats serveur roi_par_ligue préférées au sous-ensemble local');
  assert.equal(byCfgLeague[0].n, 25);
  assert.equal(byCfgLeague[0].brier, 0.2);

  const byCfg3 = buildExplorerRows(data, 'cfg3');
  assert.equal(byCfg3.length, 1);
  assert.equal(byCfg3[0].n, 40);
  assert.equal(byCfg3[0].cfg, '1 | Oui | * | G2');

  const byCfg1 = buildExplorerRows(data, 'cfg1');
  assert.equal(byCfg1.length, 1);
  assert.equal(byCfg1[0].taux, 70);

  const byZone = buildExplorerRows(data, 'zone');
  assert.equal(byZone.length, 1);
  assert.equal(byZone[0].zone, 'ENGLAND');
  assert.equal(byZone[0].n, 300);

  const byZoneMk = buildExplorerRows(data, 'zone-mk');
  assert.equal(byZoneMk.length, 1);
  assert.equal(byZoneMk[0].zone, 'Ligue A', 'sans préfixe, la ligue est sa propre zone');
  assert.equal(byZoneMk[0].mk, 'over-under-2-5');
  assert.equal(byZoneMk[0].n, 12);
  assert.equal(byZoneMk[0].taux, 58.3);
});

test('loadMatchesPage : normalisation, paramètres propres et cache par page', async () => {
  clearMatchesPages();
  const calls = [];
  const fetcher = async (q) => {
    calls.push(q);
    return {
      total: 1,
      counts: { total: 1, up: 0, past: 1, evaluable: 1, hits: 1 },
      leagues: ['Ligue A'],
      matchs: [{
        fixtureId: '9', date: '2026-11-20', league: 'Ligue A', home: 'A', away: 'B',
        score: '2-0', miTemps: '1-0', verified: true, favori: { label: '1', probPct: 60 },
        signature: 'SIG', complet: true, marches: 3, source: 'observatoire',
      }],
    };
  };
  const page = await loadMatchesPage({ signature: 'SIG', when: 'past', limit: 20, offset: 0 }, fetcher);
  assert.deepEqual(calls[0], { limit: 20, offset: 0, tri: 'date-desc', source: 'observatoire', when: 'past', signature: 'SIG' });
  assert.equal(page.matchs[0].up, false);
  assert.equal(page.matchs[0].res, 'c');
  assert.equal(page.counts.hits, 1);

  const cached = await loadMatchesPage({ signature: 'SIG', when: 'past', limit: 20, offset: 0 }, fetcher);
  assert.equal(calls.length, 1, 'même page = cache, pas de second appel');
  assert.equal(cached, page);

  clearMatchesPages();
  await loadMatchesPage({ signature: 'SIG', when: 'past', limit: 20, offset: 0 }, fetcher);
  assert.equal(calls.length, 2, 'cache vidé = nouvel appel');
});

test('pages dédiées : marge et croisements retrouvent la ligne exacte de l’Explorer', () => {
  const marge = {
    code: '1 | Oui | * | G2', label: 'Résultat : 1 · BTTS : Oui · Mi-temps : tous · Buts : G2',
    blocsConnus: 3, taux: 90, brier: 0.18, joues: 40, n: 44, complete: false, own: [],
    favori_confirmations: 36, resultats_verifies: 44, six_marches: 30, couverture_marches: { '1x2': 44 },
    recent: null, intensites: {}, roi_par_ligue: {},
    marches: { '1x2': { n: 40, favorite: '1', taux: 90, brier: 0.18, roi_indicatif: { staked: 40, profitUnits: 4, roiPct: 10 } } },
  };
  const data = {
    overview: {},
    margesLoaded: true,
    configurations: [{
      code: '1 | Oui | 1 | G2', label: 'Résultat : 1 · BTTS : Oui · Mi-temps : 1 · Buts : G2',
      taux: 80, brier: 0.2, joues: 25, n: 25, own: [],
      marches: { btts: { n: 25, favorite: 'Oui', taux: 70, brier: 0.24, roi_indicatif: { staked: 25, profitUnits: 2, roiPct: 8 } } },
      roi_par_ligue: { 'Ligue A': { staked: 12, profitUnits: 2.4, roiPct: 20, n: 25, taux: 80, evaluable: 25, hits: 20, brier: 0.2 } },
      par_ligue_marche: { 'Ligue A': { btts: { n: 25, taux: 70, brier: 0.24, roi_indicatif: { staked: 25, profitUnits: 2, roiPct: 8 } } } },
    }],
    marges: [marge],
    markets: [], leagues: [], zones: [], matches: [],
    cells: [{ market: 'btts', league: 'Ligue A', n: 25, hits: 18, taux: 72, brier: 0.23, favorite: 'Oui', roi_indicatif: { staked: 25, profitUnits: -1, roiPct: -4 } }],
  };

  assert.equal(marginalByCode(data, '1 | Oui | * | G2'), marge);
  assert.deepEqual(marginalBlocks('1 | * | * | G4'), { parts: ['1', '*', '*', 'G4'], known: 2, libres: 2 });

  const margeHtml = renderMarginalDetail(data, '1 | Oui | * | G2');
  assert.ok(margeHtml.includes('Configuration marginale'), 'eyebrow dédié, pas la fiche configuration générique');
  assert.ok(margeHtml.includes('3 blocs connus') && margeHtml.includes('1 bloc libre'));
  assert.ok(!margeHtml.includes('Signature partielle'), 'une marge n’est pas une signature partielle');

  const cfgLg = crossRow(data, 'config-ligue', '1 | Oui | 1 | G2', 'Ligue A');
  assert.equal(cfgLg.n, 25, 'la fiche croisée reprend le n de la cellule, pas celui de la configuration');
  assert.equal(cfgLg.taux, 80);
  assert.deepEqual(crossMatchesParams('config-ligue', '1 | Oui | 1 | G2', 'Ligue A'),
    { signature: '1 | Oui | 1 | G2', league: 'Ligue A', when: 'past' });
  assert.deepEqual(crossMatchesParams('zone-marche', 'ENGLAND', 'btts'),
    { zone: 'ENGLAND', market: 'btts', when: 'past' });
  assert.equal(crossRow(data, 'config-ligue', '1 | Oui | 1 | G2', 'Ligue B'), null);

  const crossHtml = renderCrossDetail(data, 'config-ligue', '1 | Oui | 1 | G2', 'Ligue A');
  assert.ok(crossHtml.includes('Config. × Ligue'));
  assert.ok(crossHtml.includes('Ligue A'));
  assert.ok(crossHtml.includes('Matchs du périmètre'));
});

test('signatureMatchesPattern (client) : * joker de marge, ? exact', () => {
  assert.equal(signatureMatchesPattern('* | Oui | * | *', '1 | Oui | 1 | G3'), true);
  assert.equal(signatureMatchesPattern('* | Oui | * | *', '1 | Non | 1 | G3'), false);
  assert.equal(signatureMatchesPattern('1 | Oui | ? | G3', '1 | Oui | 1 | G3'), false, 'le ? d’une configuration complète ne devient pas joker');
  assert.equal(signatureMatchesPattern('1 | Oui | ? | G3', '1 | Oui | ? | G3'), true);
  assert.equal(signatureMatchesPattern('1 | Oui | * | G3', null), false);
});

test('importServerFollows : hydrate un appareil neuf, ne remplace jamais une liste locale', async () => {
  const { state } = await import('../site/modules/state.js');
  const { importServerFollows } = await import('../site/modules/core.js');
  const previous = state.follows;
  try {
    state.follows = [];
    assert.equal(importServerFollows([{ cfg: '1 | Oui | 1 | G2', mk: null, lg: 'Ligue A', zone: null, min: 'mid' }]), true);
    assert.equal(state.follows.length, 1);
    assert.equal(state.follows[0].lg, 'Ligue A');
    assert.equal(state.follows[0].mode, 'all');
    assert.equal(state.follows[0].min, 'mid');
    assert.equal(importServerFollows([{ lg: 'Autre ligue' }]), false, 'le local prime ensuite');
    assert.equal(state.follows[0].lg, 'Ligue A');
  } finally {
    state.follows = previous;
  }
});

test('loadObservatoire : TTL 60 s — cache frais servi sans appel, refetch après expiration et en forcé', async () => {
  const { state } = await import('../site/modules/state.js');
  const { loadObservatoire, DATA_TTL_MS } = await import('../site/modules/core.js');
  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls++;
    const u = String(url);
    const body = u.includes('configurations')
      ? { ok: true, configurations: [], marges: [] }
      : u.includes('performance')
        ? { ok: true, par_marche: {}, par_ligue: {}, par_zone: {}, par_ligue_et_marche: { cells: [] } }
        : u.includes('overview')
          ? { ok: true, observations: 0, periode: null, couverture: {} }
          : u.includes('patterns')
            ? { ok: true, motifs: [] }
            : { matchs: [], total: 0, counts: null, leagues: [], dates: [] };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const prevData = state.data;
  const prevLoadedAt = state.loadedAt;
  try {
    state.data = { configurations: [], marges: [], matches: [] };
    state.loadedAt = Date.now();
    const cached = await loadObservatoire(false);
    assert.equal(cached, state.data, 'frais (< TTL) : même objet, aucun appel');
    assert.equal(calls, 0);
    state.loadedAt = Date.now() - DATA_TTL_MS - 1000;
    const loadedBefore = state.loadedAt;
    const refetched = await loadObservatoire(false);
    assert.ok(calls > 0, 'périmé (> TTL) : refetch réel');
    assert.notEqual(refetched, state.data);
    assert.ok(state.loadedAt > loadedBefore, 'un vrai fetch avance loadedAt (sinon le TTL ne périme jamais)');
    state.data = refetched; // comme ensureData après l'appel
    const cachedAgain = await loadObservatoire(false);
    assert.equal(cachedAgain, refetched);
    assert.equal(calls, 7, 'juste après refetch : frais, aucun nouvel appel');
    const callsAfter = calls;
    state.loadedAt = Date.now();
    await loadObservatoire(true);
    assert.ok(calls > callsAfter, 'force : refetch même si frais');
  } finally {
    globalThis.fetch = originalFetch;
    state.data = prevData;
    state.loadedAt = prevLoadedAt;
  }
});

test('pages dédiées : schéma du Détecteur, motif de l’Accueil, cotes par marché', async () => {
  const { state } = await import('../site/modules/state.js');
  const {
    renderDetector, renderDetectorDetail, renderMotifDetail, renderOdds, renderMarketDetail,
    detectorHref, motifId, motifHref, renderHome,
  } = await import('../site/modules/views.js');
  const prev = {
    detector: state.detector, detectorError: state.detectorError, odds: state.odds, oddsError: state.oddsError,
    detailTab: state.detailTab, detailPage: state.detailPage, proInfo: state.proInfo, lang: state.prefs.lang,
    follows: state.follows, navHash: state._prevHash, oddsTab: state.oddsTab,
  };
  const candidate = {
    id: 'cfg-band||1 | Oui | X | G3||F1', famille: 'cfg-band', code: '1 | Oui | X | G3', bande: 'F1',
    mouvement: null, ligue: null, marche: '1x2', label: '1 | Oui | X | G3 · bande F1',
    n: 133, hits: 70, taux: 52.6, nDecouverte: 80, tauxDecouverte: 50, roiDecouvertePct: -2,
    nValidation: 53, tauxValidation: 56.6, roiValidationPct: 4.2, roiValidationBorneBassePct: -3.1,
    coteMoyenneValidation: 2.1, probaAnnonceeValidationPct: 46, ecartCalibrationValidationPct: 10.6,
    p: 0.04, qValue: 0.0246, significant: true, statut: 'validation',
    serie: [{ debut: '2026-12-01', n: 20, hits: 11, taux: 55 }],
  };
  const motif = {
    code: '1 | Oui | X | G3', bande: 'F1', mouvement: null, n: 207, hits: 120, taux: 58,
    nDecouverte: 124, tauxDecouverte: 56, nValidation: 83, tauxValidation: 60,
    p: 0.0001, qValue: 0.001, significant: true,
  };
  const motifData = {
    overview: { periode_jouee: { min: '2026-10-01', max: '2026-12-15' } },
    configurations: [], marges: [], markets: [], leagues: [], zones: [], matches: [], cells: [],
    patterns: { motifs: [motif], testsExplored: 4, referenceTauxPct: 50 },
  };
  try {
    state.prefs.lang = 'fr';
    state.proInfo = null;
    state.follows = [];
    state.detectorError = false;
    state.detector = { candidats: [candidate], testsExplored: 5, avertissement: 'Détection en direct.' };
    const list = renderDetector({ overview: {} });
    assert.ok(list.includes(`href="${detectorHref(candidate.id)}"`), 'chaque schéma pointe vers sa page dédiée');
    assert.ok(!list.includes('href="#/configuration/'), 'la liste ne saute plus directement à la configuration');
    const detail = renderDetectorDetail({ overview: {} }, candidate.id);
    assert.ok(detail.includes('Découverte et validation') && detail.includes('Taux de validation'), 'chiffres dédiés');
    assert.ok(detail.includes('57\u00a0%') && detail.includes('Fiche de la configuration'), 'taux de validation et lien parent');
    assert.ok(detail.includes('Fiche du marché') && detail.includes('En validation'), 'statut et marché');
    assert.ok(renderDetectorDetail({ overview: {} }, 'inconnu').includes('Voir le détecteur'), 'schéma absent expliqué');
    const home = renderHome(motifData);
    assert.ok(home.includes(`href="${motifHref(motif)}"`), 'le motif de l’Accueil mène à sa page');
    assert.equal(motifId(motif), '1 | Oui | X | G3||F1||', 'identifiant stable code||bande||mouvement');
    const md = renderMotifDetail(motifData, motifId(motif));
    assert.ok(md.includes('Motif significatif') && md.includes('Taux de référence'), 'page motif : q et référence');
    assert.ok(md.includes('Fiche de la configuration') && md.includes('#/detecteur/'), 'liens configuration et détecteur');
    state.oddsError = false;
    state.odds = {
      cotes: { par_marche: { '1x2': { n: 50, ouverture_pct: 90, mouvement_abs_moyen_pp: 1.2, marge_moyenne_pct: 5.1, bookmakers_moyens: 4, dispersion_moyenne_pp: 0.8, hausse_pct: 40, baisse_pct: 60 } }, par_ligue: [], par_ligue_marche: [] },
      calibration: { par_marche: { '1x2': { n: 40, taux: 55, brier: 0.21, ecart_moyen_pct: 1.5, buckets: [] } }, par_ligue: [], par_ligue_marche: [] },
    };
    const odds = renderOdds({ overview: {} });
    assert.ok(odds.includes('href="#/marche/1x2"'), 'les marchés de l’écran Cotes mènent à leur fiche');
    state.oddsTab = 'calib';
    assert.ok(renderOdds({ overview: {} }).includes('Voir le marché →'), 'la ligne de calibration est cliquable');
    state.detailTab = 'apercu';
    state.detailPage = null;
    const marketData = {
      overview: {},
      markets: [{ key: '1x2', label: 'Résultat', n: 50, favorite: '1', taux: 55, ic95: [50, 60], brier: 0.21, roi: 2, roiStaked: 60, serie: [], recent: null }],
      configurations: [], cells: [],
    };
    const market = renderMarketDetail(marketData, '1x2');
    assert.ok(market.includes('Cotes et calibration') && market.includes('Mouvement moyen'), 'la fiche marché reprend cotes et calibration');
  } finally {
    state.detector = prev.detector; state.detectorError = prev.detectorError;
    state.odds = prev.odds; state.oddsError = prev.oddsError;
    state.detailTab = prev.detailTab; state.detailPage = prev.detailPage;
    state.proInfo = prev.proInfo; state.prefs.lang = prev.lang;
    state.follows = prev.follows; state._prevHash = prev.navHash; state.oddsTab = prev.oddsTab;
  }
});
