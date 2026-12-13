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

test('roiFrom : masque un ROI sur moins de 10 signaux ou paris cotés', () => {
  assert.equal(roiFrom({ staked: 9, roiPct: 12.5 }), null);
  assert.equal(roiFrom({ staked: 10, roiPct: 12.5 }), 12.5);
  assert.equal(roiFrom({ staked: 12, roiPct: 12.5 }, 10, 2), null);
  assert.equal(roiFrom({ staked: 12, roiPct: 12.5 }, 10, 10), 12.5);
  assert.equal(roiFrom({ staked: 0, roiPct: null }), null);
  assert.equal(roiFrom(null), null);
  // `n` compte les matchs/observations : `staked` (paris cotés) doit primer.
  assert.equal(roiFrom({ n: 3, staked: 18, roiPct: 7 }), 7);
});

test('bestMarketRoi : le marché le plus rentable parmi ceux cotés au moins 10 fois', () => {
  const best = bestMarketRoi({
    '1x2': { favorite: '1', roi_indicatif: { staked: 22, roiPct: 19.6 } },
    btts: { favorite: 'Oui', roi_indicatif: { staked: 22, roiPct: -19.8 } },
    'half-time': { favorite: '1', roi_indicatif: { staked: 15, roiPct: 40 } },
    'over-under-2-5': { favorite: 'Over', roi_indicatif: { staked: 9, roiPct: 80 } },
    'over-under-3-5': { favorite: 'Under', roi_indicatif: { staked: 22, roiPct: -5 } },
  });
  // half-time (15 cotés) l'emporte sur 1x2 ; over-under-2-5 est masqué (<10 cotés).
  assert.deepEqual(best, { key: 'half-time', label: 'Mi-temps', roiPct: 40, staked: 15 });
  const onlyMasked = bestMarketRoi({ '1x2': { favorite: '1', roi_indicatif: { staked: 3, roiPct: 70 } } });
  assert.equal(onlyMasked, null, 'aucun marché coté 10 fois = pas de meilleur marché');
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
  assert.equal(zone.roiPct, 12, 'le cell masqué (<10 cotés) ne gagne pas malgré 90 %');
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
  // Aucun marché coté 10 fois dans la ligue : repli sur le ROI du périmètre
  // configuration×ligue, distingué (pooled) pour ne pas le nommer « meilleur marché ».
  assert.deepEqual(configLeagueRoi(cfg, 'ENGLAND: Championship'),
    { key: null, label: null, roiPct: -5.3, staked: 51, pooled: true });
  // Un marché franchit le seuil : il prime sur le ROI poolé.
  cfg.par_ligue_marche['ENGLAND: Championship'].btts.roi_indicatif.staked = 11;
  const best = configLeagueRoi(cfg, 'ENGLAND: Championship');
  assert.equal(best.pooled, false);
  assert.equal(best.key, 'btts');
  assert.equal(best.roiPct, 40.2);
});

test('configLeagueRoi : marges sans par_ligue_marche et seuil < 10 cotés', () => {
  // Payload marge (allègement Worker) : par_ligue_marche absent, roi_par_ligue seul.
  const marge = { roi_par_ligue: { 'GERMANY: 2. Bundesliga': { staked: 64, profitUnits: 0.7, roiPct: 1.1, n: 21 } } };
  assert.deepEqual(configLeagueRoi(marge, 'GERMANY: 2. Bundesliga'),
    { key: null, label: null, roiPct: 1.1, staked: 64, pooled: true });
  // Sous le seuil de 10 paris cotés : aucun ROI inventé.
  const petit = { roi_par_ligue: { 'X: Y': { staked: 6, profitUnits: 3, roiPct: 50, n: 2 } } };
  assert.equal(configLeagueRoi(petit, 'X: Y'), null);
  assert.equal(configLeagueRoi({}, 'X: Y'), null);
  assert.equal(configLeagueRoi(null, 'X: Y'), null);
});

test('pooledRoi : somme staked/profitUnits, masque < 10 cotés conservé', () => {
  assert.deepEqual(pooledRoi([{ staked: 6, profitUnits: 3 }, { staked: 6, profitUnits: -1 }]),
    { roiPct: 16.7, staked: 12 });
  assert.equal(pooledRoi([{ staked: 4, profitUnits: 3 }, { staked: 5, profitUnits: -1 }]), null);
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
  assert.equal(unX.roi, null, '4 paris cotés seulement : ROI masqué, pas inventé');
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

test('renderHome : la configuration mise en avant est un échantillon exploitable (≥100 joués)', () => {
  const cfg = (code, taux, joues) => ({
    code, taux, joues, n: joues + 1, brier: 0.2, roi: null, bestRoi: null,
    label: code, favori_confirmations: Math.round(taux * joues / 100), marches: {}, recent: null,
  });
  const html = renderHome({
    overview: {},
    configurations: [cfg('1 | Oui | 1 | G4', 90.9, 11), cfg('1 | Non | 1 | G3', 78.3, 46), cfg('2 | Non | X | G2', 60, 120)],
    markets: [], leagues: [], matches: [], marges: [], zones: [], cells: [],
    patterns: { motifs: [], testsExplored: 0 },
    totalEvaluable: { evaluable: 177 },
  });
  assert.ok(html.includes('Sur 120 matchs joués'), 'la config exploitable (120 joués) prime malgré un taux moindre');
  assert.ok(!html.includes('Sur 46 matchs joués'));
  assert.ok(!html.includes('Sur 11 matchs joués'));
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
  // ROI mis en avant = meilleur marché (1x2 masqué <10 cotés, reste BTTS -50),
  // plus le ROI global du payload (20).
  assert.equal(byCfg[0].roi, -50);
  assert.equal(byCfg[0].roiLabel, 'BTTS');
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
      { market: '1x2', league: 'Ligue A', favorite: '1', n: 20, taux: 55, brier: 0.24, roi_indicatif: { staked: 20, roiPct: 4 } },
      { market: 'btts', league: 'Ligue A', favorite: 'Oui', n: 20, taux: 60, brier: 0.22, roi_indicatif: { staked: 20, roiPct: 11 } },
    ],
  };
  const lgBest = buildExplorerRows(withCells, 'lg');
  assert.equal(lgBest[0].roi, 11, 'ligue : meilleur marché des cellules de la ligue');
  assert.equal(lgBest[0].roiLabel, 'BTTS');

  const byBoth = buildExplorerRows(data, 'mk-lg');
  assert.equal(byBoth[0].label, 'Moins de 2,5 buts · Ligue A');
  assert.equal(byBoth[0].n, 12);
  assert.equal(byBoth[0].roi, null, 'pas de ROI par cellule marché×ligue');

  const byCfgMarket = buildExplorerRows(data, 'cfg-mk');
  assert.equal(byCfgMarket.length, 2);
  const oneXTwo = byCfgMarket.find((r) => r.mk === '1x2');
  assert.equal(oneXTwo.roi, null, 'ROI masqué sous 10 paris cotés');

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
