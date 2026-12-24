import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp, createSources } from '../server.js';

function observation(index = 0, overrides = {}) {
  const side = (label, probPct, odds) => ({ label, probPct, odds: [odds], consensusOdds: odds, bookmaker: 'Book' });
  return {
    fixtureId: 100 + index,
    date: '2026-11-20',
    league: 'Ligue A',
    home: 'Home',
    away: 'Away',
    results: { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0 },
    markets: {
      '1x2': [side('1', 60, 1.7), side('X', 25, 4), side('2', 15, 6)],
      btts: [side('Oui', 65, 1.6), side('Non', 35, 2.2)],
      'over-under-2-5': [side('Under', 55, 1.9), side('Over', 45, 1.95)],
    },
    signature: {
      code: '1 | Oui | ? | G2',
      complet: false,
      coherent: true,
      flags: { ft: false, btts: true, ht: null, goals: false },
      version: 'lab-v2-phase1:test',
    },
    intensity: 'forte',
    concordance: { convergences: 2, neutrals: 1, contradictions: 0, unavailable: 0 },
    snapshots: [
      { at: '2026-11-19', market: '1x2', side: '1', probPct: 55 },
      { at: '2026-11-20', market: '1x2', side: '1', probPct: 60 },
    ],
    source: 'flashscore',
    capturedAt: new Date().toISOString(),
    ...overrides,
  };
}

// Configuration explicite : jamais de lecture du .env du développeur, jamais de
// collecte réelle (Flashscore comme recoupement ESPN/SportScore).
function testConfig(dir) {
  return {
    port: 0,
    dataDir: dir,
    storageBackend: 'local',
    adminPasscode: 'admin-test',
    cronSecret: 'cron-test',
    flashscoreEnabled: false,
    historiqueEnabled: false,
    labBackfillDays: 3,
    labMarginMethod: 'proportional',
    labBalancedThresholdPp: 4,
    labMinSignatureN: 100,
    labMinLeagueN: 20,
  };
}

async function withApp(fn, setup) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-labv2-'));
  const cfg = testConfig(dir);
  const sources = createSources(cfg);
  sources.labStore = {
    observationsPath: path.join(dir, 'lab-observations.json'),
    metaPath: path.join(dir, 'lab-meta.json'),
    observations: [observation(0), observation(1)],
    meta: {},
  };
  const app = createApp(sources);
  if (setup) setup(sources, dir);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, dir, sources);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const get = async (base, p) => {
  const res = await fetch(`${base}${p}`);
  return { status: res.status, body: await res.json() };
};

const post = async (base, p, body, token) => {
  const res = await fetch(`${base}${p}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const adminToken = async (base) => {
  const res = await fetch(`${base}/api/auth/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode: 'admin-test' }),
  });
  return (await res.json()).token;
};

const isoDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value));

function stubFlashscore(collectDaily, extra = {}) {
  return { enabled: true, blocked: () => false, ...extra, collectDaily };
}

const emptyReport = (date, extra = {}) => ({
  source: 'flashscore',
  date,
  events: 1,
  skipped: 0,
  calls: 1,
  warnings: [],
  blocked: false,
  fixtureData: [],
  resultData: [],
  oddsData: [],
  ...extra,
});

test('Lab v2 : vue générale expose version, couverture et source', async () => {
  await withApp(async (base) => {
    const r = await get(base, '/api/lab/v2/overview');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.version.startsWith('lab-v2-phase1'));
    assert.equal(r.body.observations, 2);
    assert.equal(r.body.couverture['1x2'], 2);
    // Public : aucune mention de la source ni de mécanique de collecte.
    assert.equal(r.body.source.nom, undefined);
    assert.equal(r.body.source.active, false);
    assert.equal(r.body.source.blocked, false);
    assert.equal(r.body.source.calls, undefined);
    assert.equal(r.body.source.lastStatus, undefined);
    assert.equal(r.body.source.blockedUntil, undefined);
    // Admin authentifié : le détail complet reste disponible.
    const token = await adminToken(base);
    const adminRes = await fetch(`${base}/api/lab/v2/overview`, { headers: { Authorization: `Bearer ${token}` } });
    const adminBody = await adminRes.json();
    assert.equal(adminBody.source.nom, 'flashscore');
    assert.equal(r.body.resultats_non_verifies, 2);
  });
});

test('Lab v2 : configurations filtrables et seuil minimal appliqué', async () => {
  await withApp(async (base) => {
    const all = await get(base, '/api/lab/v2/configurations?minN=1');
    assert.equal(all.status, 200);
    assert.equal(all.body.catalogue.length, 72);
    assert.equal(all.body.configurations.length, 1);
    assert.equal(all.body.configurations[0].n, 2);
    assert.equal(all.body.configurations[0].taux, 100);
    // ROI calculé sur cette configuration, pas recopié depuis le global.
    assert.equal(all.body.configurations[0].roi_indicatif.roiPct, 20);
    assert.equal(all.body.configurations[0].roi_par_marche['1x2'], 70);
    assert.equal(all.body.configurations[0].roi_par_marche.btts, -100);
    assert.equal(all.body.configurations[0].marches['1x2'].n, 2);
    assert.equal(all.body.configurations[0].marches['1x2'].taux, 100);
    assert.equal(all.body.configurations[0].marches.btts.taux, 0);
    assert.equal(all.body.configurations[0].roi_par_ligue['Ligue A'].roiPct, 20);
    assert.equal(all.body.configurations[0].roi_par_ligue['Ligue A'].staked, 6);

    const defaut = await get(base, '/api/lab/v2/configurations');
    assert.equal(defaut.body.configurations.length, 1, 'par défaut, toute catégorie avec un match est visible');
    assert.equal(defaut.body.filtres.minN, 1);

    const below = await get(base, '/api/lab/v2/configurations?minN=100');
    assert.equal(below.body.configurations.length, 0, 'les signatures sous minN demandé sont filtrées');
    assert.equal(below.body.filtres.minN, 100);

    const balanced = await get(base, '/api/lab/v2/configurations?minN=1&balanced=1');
    assert.equal(balanced.body.configurations.length, 1);
    const notBalanced = await get(base, '/api/lab/v2/configurations?minN=1&balanced=0');
    assert.equal(notBalanced.body.configurations.length, 0);

    const forte = await get(base, '/api/lab/v2/configurations?minN=1&intensity=forte');
    assert.equal(forte.body.configurations.length, 1);
    assert.equal(forte.body.filtres.intensity, 'forte');
    const faible = await get(base, '/api/lab/v2/configurations?minN=1&intensity=faible');
    assert.equal(faible.body.configurations.length, 0);

    const market = await get(base, '/api/lab/v2/configurations?minN=1&market=1x2');
    assert.equal(market.body.configurations.length, 1);
    assert.equal(market.body.filtres.market, '1x2');
    const absent = await get(base, '/api/lab/v2/configurations?minN=1&market=btts');
    assert.equal(absent.body.configurations.length, 1, 'le marché btts est présent sur les deux observations');
    const unknown = await get(base, '/api/lab/v2/configurations?minN=1&market=inconnu');
    assert.equal(unknown.body.configurations.length, 0);
  });
});

test('Lab v2 : performance par marché/ligue, filtres, ROI et avertissement', async () => {
  await withApp(async (base) => {
    const perf = await get(base, '/api/lab/v2/performance?minN=1');
    assert.equal(perf.status, 200);
    assert.equal(perf.body.par_marche['1x2'].n, 2);
    assert.equal(perf.body.par_marche['1x2'].taux, 100);
    assert.equal(perf.body.par_marche['1x2'].roi_indicatif.roiPct, 70);
    assert.equal(perf.body.par_marche.btts.roi_indicatif.roiPct, -100);
    assert.equal(perf.body.par_marche['over-under-2-5'].roi_indicatif.roiPct, 90);
    assert.equal(perf.body.par_ligue['Ligue A'].roi_indicatif.roiPct, 20);
    assert.equal(perf.body.par_ligue_et_marche.cells.length, 3);
    assert.equal(perf.body.n_observations, 6);
    assert.ok(perf.body.roi_indicatif, 'roi_indicatif est toujours exposé');
    assert.equal(typeof perf.body.roi_indicatif.staked, 'number');
    assert.ok(typeof perf.body.roi_indicatif.avertissement === 'string');
    assert.ok(perf.body.avertissement.includes('ROI indicatif'));

    const byMarket = await get(base, `/api/lab/v2/performance?minN=1&market=${encodeURIComponent('btts')}`);
    assert.deepEqual(Object.keys(byMarket.body.par_marche), ['btts']);
    assert.equal(byMarket.body.n_observations, 2);

    const byLeague = await get(base, `/api/lab/v2/performance?minN=1&league=${encodeURIComponent('Ligue A')}`);
    assert.equal(byLeague.body.n_observations, 6);
    const noLeague = await get(base, `/api/lab/v2/performance?minN=1&league=${encodeURIComponent('Ligue B')}`);
    assert.equal(noLeague.body.n_observations, 0);
    assert.equal(noLeague.body.roi_indicatif.staked, 0);

    const conv = await get(base, '/api/lab/v2/convergences');
    assert.equal(conv.body.total, 2);
    assert.equal(conv.body.items[0].code, '1 | Oui | ? | G2');
    const movement = await get(base, '/api/lab/v2/movements');
    assert.ok(movement.body.total >= 1);
    assert.equal(movement.body.items[0].basis, 'ouverture_derniere_collecte');
    assert.equal(movement.body.items[0].code, '1 | Oui | ? | G2');
    const byCode = await get(base, `/api/lab/v2/movements?code=${encodeURIComponent('1 | Oui | ? | G2')}`);
    assert.ok(byCode.body.total >= 1);
    assert.ok(byCode.body.items.every((it) => it.code === '1 | Oui | ? | G2'));
    // Code a masque (fiche marge) : '*' = toute valeur du bloc.
    const byMask = await get(base, `/api/lab/v2/movements?code=${encodeURIComponent('* | Oui | * | *')}`);
    assert.ok(byMask.body.total >= 1, 'les mouvements d\'une marge se resolvent par masque');
    assert.ok(byMask.body.items.every((it) => it.code.split('|')[1].trim() === 'Oui'));
    const byFixture = await get(base, '/api/lab/v2/movements?fixtureId=100');
    assert.ok(byFixture.body.total >= 1);
    assert.ok(byFixture.body.items.every((it) => String(it.fixtureId) === '100'));
    const noFixture = await get(base, '/api/lab/v2/movements?fixtureId=999');
    assert.equal(noFixture.body.total, 0);
    const limited = await get(base, '/api/lab/v2/movements?limit=1');
    assert.equal(limited.body.items.length, 1);
    assert.ok(limited.body.total >= 1);
  });
});

test('Lab v2 : mouvements détail toutes issues et délai avant coup d’envoi', async () => {
  await withApp(async (base) => {
    const defaut = await get(base, '/api/lab/v2/movements?fixtureId=777');
    assert.equal(defaut.body.total, 1, 'défaut : une ligne par match × marché (plus forte variation)');
    const detail = await get(base, '/api/lab/v2/movements?fixtureId=777&vue=detail');
    assert.equal(detail.body.total, 3, 'détail : toutes les issues avec variation');
    assert.deepEqual(detail.body.items.map((i) => i.side), ['1', '2', 'X']);
    assert.equal(detail.body.items[0].delaiAvantCoupEnvoiH, 20, 'dernier relevé la veille à minuit UTC, coup d’envoi à 20 h');
    const sansHeure = await get(base, '/api/lab/v2/movements?fixtureId=778&vue=detail');
    assert.equal(sansHeure.body.items[0].delaiAvantCoupEnvoiH, null, 'date seule : délai non calculable, jamais inventé');
  }, (sources) => {
    const snap = (side, open, close) => [
      { at: '2026-11-19', phase: 'opening', market: '1x2', side, probPct: open },
      { at: '2026-11-20', phase: 'close', market: '1x2', side, probPct: close },
    ];
    sources.labStore.observations = [
      observation(0, {
        fixtureId: 777,
        date: '2026-11-20T20:00:00.000Z',
        kickoffAt: '2026-11-20T20:00:00.000Z',
        snapshots: [...snap('1', 55, 60), ...snap('X', 25, 24), ...snap('2', 20, 16)],
      }),
      observation(1, { fixtureId: 778, date: '2026-11-20', snapshots: snap('1', 55, 60) }),
    ];
  });
});

test('Lab v2 : détecteur en direct, familles et ROI de validation', async () => {
  await withApp(async (base) => {
    const r = await get(base, '/api/lab/v2/detector');
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.candidats));
    assert.ok(r.body.avertissement.includes('validation'));
    const band = r.body.candidats.find((c) => c.famille === 'cfg-band' && c.bande === 'F2');
    assert.ok(band, 'candidat bande F2 (favori à 60 %)');
    assert.equal(band.n, 40);
    assert.ok(Math.abs(band.roiValidationPct - 48.8) < 0.15, `14 gagnants à 1.7, 2 perdants sur la validation : ${band.roiValidationPct}`);
    assert.equal(band.statut, 'emergent');
  }, (sources) => {
    sources.labStore.observations = Array.from({ length: 40 }, (_, i) => observation(i, {
      fixtureId: 6000 + i,
      results: i < 38
        ? { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0 }
        : { homeScore: 0, awayScore: 2, homeHt: 0, awayHt: 1 },
    }));
  });
});

test('Lab v2 : vue app et parties séparées allègent la réponse sans changer les valeurs', async () => {
  await withApp(async (base) => {
    // Vue app : champs lus conservés, analytiques non lus absents.
    const lean = await get(base, '/api/lab/v2/configurations?minN=1&view=app&parts=configurations');
    assert.equal(lean.status, 200);
    assert.equal(lean.body.configurations.length, 1);
    const cfg = lean.body.configurations[0];
    assert.equal(cfg.n, 2);
    assert.equal(cfg.taux, 100);
    assert.equal(cfg.joues, 2);
    assert.equal(cfg.roi_par_ligue['Ligue A'].roiPct, 20);
    assert.equal(cfg.marches['1x2'].taux, 100);
    assert.equal(cfg.marches['1x2'].roi_indicatif.roiPct, 70);
    assert.equal(cfg.marches['1x2'].roi_indicatif.avertissement, undefined);
    assert.equal(cfg.marches['1x2'].calibration, undefined);
    assert.equal(cfg.marches['1x2'].intensity, undefined);
    assert.equal(cfg.roi_par_marche, undefined);
    assert.equal(cfg.statut, undefined);
    assert.ok(Array.isArray(cfg.ic95), 'IC95 conservé dans la vue app');
    assert.equal(lean.body.marges.length, 0, 'parts=configurations ne calcule pas les marges');
    assert.equal(lean.body.filtres.parts, 'configurations');

    const marges = await get(base, '/api/lab/v2/configurations?minN=1&view=app&parts=marges');
    assert.equal(marges.status, 200);
    assert.equal(marges.body.configurations.length, 0);
    assert.ok(marges.body.marges.length > 0, 'parts=marges sert les groupes de blocs');
    assert.ok(marges.body.marges.every((m) => m.code.includes('*')));
    assert.equal(marges.body.marges[0].mask, undefined);
    assert.equal(marges.body.marges[0].marginal, undefined);

    // La clé de cache distingue bien les parties : une requête complète
    // après une requête partielle doit retrouver ses marges.
    const full = await get(base, '/api/lab/v2/configurations?minN=1');
    assert.equal(full.body.configurations.length, 1);
    assert.ok(full.body.marges.length > 0);

    // Performance : mêmes chiffres, sans champs de calibration.
    const perf = await get(base, '/api/lab/v2/performance?minN=1&view=app');
    assert.equal(perf.status, 200);
    assert.equal(perf.body.par_marche['1x2'].n, 2);
    assert.equal(perf.body.par_marche['1x2'].taux, 100);
    assert.equal(perf.body.par_marche['1x2'].roi_indicatif.roiPct, 70);
    assert.equal(perf.body.par_marche['1x2'].roi_indicatif.avertissement, undefined);
    assert.equal(perf.body.par_marche['1x2'].calibration, undefined);
    assert.equal(perf.body.par_marche['1x2'].intensity, undefined);
    assert.equal(perf.body.par_ligue_et_marche.cells.length, 3);
    assert.equal(perf.body.par_ligue_et_marche.cells[0].calibration, undefined);
    assert.ok(perf.body.avertissement.includes('ROI indicatif'), 'avertissement racine conservé');

    // Par défaut, l’API complète reste la référence (aucun champ retiré).
    const complete = await get(base, '/api/lab/v2/performance?minN=1');
    assert.ok(complete.body.par_marche['1x2'].calibration, 'payload complet inchangé sans view=app');
    assert.ok(complete.body.par_marche['1x2'].roi_indicatif.avertissement);
  });
});

test('Lab v2 : le score Flashscore fait foi, sauf conflit interne de la source', async () => {
  await withApp(
    async (base) => {
      const perf = await get(base, '/api/lab/v2/performance?minN=1');
      assert.equal(perf.body.par_marche['1x2'].n, 1, 'le score en conflit (résultat non vérifié) est exclu des métriques');
      assert.equal(perf.body.par_marche['1x2'].taux, 100);

      const cfg = await get(base, '/api/lab/v2/configurations?minN=1');
      assert.equal(cfg.body.configurations[0].taux, 100);
      assert.equal(cfg.body.configurations[0].joues, 1);
    },
    (sources) => {
      sources.labStore.observations = [
        observation(0, {
          results: { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0, resultVerified: false },
        }),
        observation(1, {
          results: { homeScore: 1, awayScore: 0, homeHt: 0, awayHt: 0, resultVerified: null },
        }),
      ];
    }
  );
});

test('Lab v2 : comparaison (inconnu, maximum 6 codes)', async () => {
  await withApp(async (base) => {
    const known = await get(base, '/api/lab/v2/compare?codes=' + encodeURIComponent('1 | Oui | ? | G2'));
    assert.equal(known.body.comparaison[0].n, 2);

    const unknown = await get(base, '/api/lab/v2/compare?codes=Inconnu');
    assert.equal(unknown.status, 200);
    assert.equal(unknown.body.comparaison.length, 1);
    assert.equal(unknown.body.comparaison[0].code, 'Inconnu');
    assert.equal(unknown.body.comparaison[0].n, 0);
    assert.equal(unknown.body.comparaison[0].favori, null);

    const codes = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((c) => `code-${c}`).join(',');
    const many = await get(base, `/api/lab/v2/compare?codes=${encodeURIComponent(codes)}`);
    assert.equal(many.body.comparaison.length, 6);
  });
});

test('Lab v2 : route contradictions avec observations incohérentes', async () => {
  await withApp(async (base, _dir, sources) => {
    const flagged = observation(2, {
      concordance: { convergences: 0, neutrals: 0, contradictions: 2, unavailable: 0 },
    });
    const incoherent = observation(3, {
      signature: { ...observation(3).signature, coherent: false },
    });
    sources.labStore.observations = [flagged, incoherent, observation(4)];
    const r = await get(base, '/api/lab/v2/contradictions');
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 2);
    const byId = new Map(r.body.items.map((item) => [item.fixtureId, item]));
    assert.equal(byId.get(flagged.fixtureId).contradictions, 2);
    assert.equal(byId.get(flagged.fixtureId).profil_incoherent, false);
    assert.equal(byId.get(incoherent.fixtureId).profil_incoherent, true);
    assert.equal(byId.get(observation(4).fixtureId), undefined);
  });
});

test('Lab v2 : motifs significatifs après correction du test de proportion', async () => {
  const strongCode = '1 | Oui | X | G2';
  const nullCode = '1 | Non | 2 | G1';
  await withApp(async (base, _dir, sources) => {
    const patternObservation = (index, { code, played = true, won = false }) => {
      const baseObs = observation(index);
      return {
        ...baseObs,
        fixtureId: 5000 + index,
        signature: { ...baseObs.signature, code, complet: true },
        results: played
          ? { homeScore: won ? 2 : 0, awayScore: won ? 0 : 2, homeHt: 0, awayHt: 0 }
          : { homeScore: null, awayScore: null, homeHt: null, awayHt: null },
      };
    };
    const rows = [];
    let index = 0;
    // Groupe de contrôle (sans code : jamais candidat) : 50 % de réussite.
    for (let i = 0; i < 100; i += 1) rows.push(patternObservation(index++, { code: null, won: i < 50 }));
    // Signature sur-représentée : 95 succès sur 100 après correction du p-value.
    for (let i = 0; i < 100; i += 1) rows.push(patternObservation(index++, { code: strongCode, won: i < 95 }));
    // Signature sans résultat exploitable : p nul, donc jamais significative.
    for (let i = 0; i < 100; i += 1) rows.push(patternObservation(index++, { code: nullCode, played: false }));
    sources.labStore.observations = rows;

    const r = await get(base, '/api/lab/v2/patterns');
    assert.equal(r.status, 200);
    assert.ok(r.body.testsExplored >= 1);
    assert.ok(r.body.avertissement.includes('FDR'));

    const strong = r.body.motifs.find((m) => m.code === strongCode);
    assert.ok(strong, 'la signature sur-représentée est bien candidate');
    assert.equal(strong.n, 100);
    assert.equal(strong.hits, 95);
    assert.ok(strong.qValue < 0.05, `q-value inattendue : ${strong.qValue}`);
    assert.equal(strong.significant, true);
    assert.equal(strong.nDecouverte, 60);
    assert.equal(strong.tauxDecouverte, 100);
    assert.equal(strong.nValidation, 40);
    assert.equal(strong.tauxValidation, 87.5, 'validation temporelle sur les 40 % les plus récents');
    const strongBand = r.body.motifs.find((m) => m.code === strongCode && m.bande === 'F2');
    assert.ok(strongBand, 'motif stratifié par bande F2 (favori à 60 %) présent');
    assert.equal(strongBand.n, 100);
    assert.equal(strongBand.significant, true);
    assert.equal(strongBand.tauxValidation, 87.5);
    const strongMouv = r.body.motifs.find((m) => m.code === strongCode && m.mouvement === 'hausse_forte');
    assert.ok(strongMouv, 'motif stratifié par état de mouvement (55→60 %) présent');
    assert.equal(strongMouv.n, 100);
    assert.equal(strongMouv.significant, true);

    // Sans résultat exploitable, aucun motif n'est déclaré : une p-value nulle
    // ne devient jamais significative (même si la route filtre le candidat).
    const noResult = r.body.motifs.find((m) => m.code === nullCode);
    assert.equal(noResult, undefined);
    assert.ok(r.body.motifs.every((m) => (m.p === null ? m.significant === false : true)));
  });
});

test('Lab v2 : ancienne collecte API-Football supprimée et route protégée', async () => {
  await withApp(async (base) => {
    const unauth = await fetch(`${base}/api/lab/v2/collect-flashscore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: '2026-11-27' }),
    });
    assert.equal(unauth.status, 401);
    const alias = await fetch(`${base}/api/lab/v2/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: '2026-11-27' }),
    });
    assert.equal(alias.status, 401, 'alias neutre /collect = même collecte Flashscore, admin uniquement');
    const token = await adminToken(base);
    const disabled = await post(base, '/api/lab/v2/collect-flashscore', { date: '2026-11-27' }, token);
    assert.equal(disabled.status, 503);
    const overview = await get(base, '/api/lab/v2/overview');
    assert.equal(overview.body.source.active, false);
  });
});

test('Lab v2 : dates invalides rejetées avant toute collecte', async () => {
  await withApp(async (base) => {
    const token = await adminToken(base);
    for (const date of ['', '2026-11', '2026-13-99', '2026-02-30', '20-11-30']) {
      const r = await post(base, '/api/lab/v2/collect-flashscore', { date }, token);
      assert.equal(r.status, 400, `date invalide acceptée : ${date}`);
      assert.equal(r.body.ok, false);
    }
  });
});

test('Lab v2 : 409 pendant une collecte, 502 si le client échoue', async () => {
  await withApp(async (base, _dir, sources) => {
    const token = await adminToken(base);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let notify;
    const started = new Promise((resolve) => { notify = resolve; });
    sources.lab.flashscore = stubFlashscore(async (date) => {
      notify();
      await gate;
      return emptyReport(date);
    });
    const first = post(base, '/api/lab/v2/collect-flashscore', { date: '2026-11-27' }, token);
    await started;
    const second = await post(base, '/api/lab/v2/collect-flashscore', { date: '2026-11-27' }, token);
    assert.equal(second.status, 409);
    release();
    assert.equal((await first).status, 200);

    sources.lab.flashscore = stubFlashscore(async () => {
      throw new Error('client en panne');
    });
    const failed = await post(base, '/api/lab/v2/collect-flashscore', { date: '2026-11-27' }, token);
    assert.equal(failed.status, 502);
    assert.ok(failed.body.error.includes('client en panne'));
  });
});

test('Lab v2 : rapport blocked du client renvoyé au caller', async () => {
  await withApp(async (base, dir, sources) => {
    const token = await adminToken(base);
    sources.lab.flashscore = stubFlashscore(async (date) => emptyReport(date, { blocked: true }), {
      blocked: () => true,
    });
    const r = await post(base, '/api/lab/v2/collect-flashscore', { date: '2026-11-27' }, token);
    assert.equal(r.status, 200);
    assert.equal(r.body.blocked, true);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'lab-meta.json'), 'utf8'));
    assert.equal(meta.blocked, true);
  });
});

test('Lab v2 : collecte Flashscore étiquette les observations et la méta', async () => {
  const flashscore = {
    enabled: true,
    sports: [11],
    quota: () => ({ remaining: 20000, used: 0, limit: 20000, period: 'daily', calls: 0 }),
    async collectDaily(date) {
      const normalized = {
        id: 999,
        date,
        league: 'Ligue A',
        home: 'Home',
        away: 'Away',
        homeScore: 1,
        awayScore: 0,
        homeHt: 0,
        awayHt: 0,
        markets: {
          '1x2': [
            { label: '1', probPct: 60, odds: [1.7], oddsByBookmaker: { Book: 1.7 } },
            { label: 'X', probPct: 25, odds: [4], oddsByBookmaker: { Book: 4 } },
            { label: '2', probPct: 15, odds: [6], oddsByBookmaker: { Book: 6 } },
          ],
        },
      };
      return emptyReport(date, {
        events: 1,
        calls: 1,
        fixtureData: [normalized],
        resultData: [normalized],
        oddsData: [{ fixtureId: normalized.id, league: normalized.league, updatedAt: date, markets: normalized.markets }],
        quota: { remaining: 20000, used: 1, limit: 20000, period: 'daily', calls: 1 },
      });
    },
  };
  await withApp(async (base, dir) => {
    const token = await adminToken(base);
    const r = await post(base, '/api/lab/v2/collect-flashscore', { date: '2026-11-29' }, token);
    assert.equal(r.status, 200);
    assert.equal(r.body.source, 'flashscore');
    assert.equal(r.body.total, 3);
    const stored = JSON.parse(fs.readFileSync(path.join(dir, 'lab-observations.json'), 'utf8'));
    assert.equal(stored.filter((o) => o.source === 'flashscore').length, 3);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'lab-meta.json'), 'utf8'));
    assert.equal(meta.collectedFrom, 'flashscore');
  }, (sources) => {
    sources.lab.flashscore = flashscore;
  });
});

test('Lab v2 : aucun recoupement externe => compteurs à zéro et resultVerified null', async () => {
  await withApp(async (base, dir, sources) => {
    const token = await adminToken(base);
    const odds = [{
      fixtureId: 'evt-verify',
      league: 'Ligue A',
      updatedAt: '2026-11-29',
      markets: {
        '1x2': [
          { label: '1', probPct: 60, odds: [1.7], consensusOdds: 1.7, oddsByBookmaker: { Book: 1.7 } },
          { label: 'X', probPct: 25, odds: [4], consensusOdds: 4, oddsByBookmaker: { Book: 4 } },
          { label: '2', probPct: 15, odds: [6], consensusOdds: 6, oddsByBookmaker: { Book: 6 } },
        ],
      },
    }];
    sources.lab.flashscore = stubFlashscore(async (date) => emptyReport(date, {
      fixtureData: [{ id: 'evt-verify', date, league: 'Ligue A', home: 'Home', away: 'Away', homeScore: 1, awayScore: 0 }],
      resultData: [{ id: 'evt-verify', date, league: 'Ligue A', home: 'Home', away: 'Away', homeScore: 1, awayScore: 0 }],
      oddsData: odds,
    }));

    const r = await post(base, '/api/lab/v2/collect-flashscore', { date: '2026-11-29' }, token);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.resultVerification, { verified: 0, conflicts: 0, unchecked: 0 });
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'lab-meta.json'), 'utf8'));
    assert.deepEqual(meta.resultVerification, { verified: 0, conflicts: 0, unchecked: 0 });
    const stored = JSON.parse(fs.readFileSync(path.join(dir, 'lab-observations.json'), 'utf8'));
    const created = stored.find((o) => o.fixtureId === 'evt-verify');
    assert.ok(created);
    assert.equal(created.results.resultVerified, null);
  });
});

test('Lab v2 : une journée dont toutes les cotes échouent reste à refaire au même offset', async () => {
  let failOdds = true;
  const flashscore = {
    enabled: true,
    blocked: () => false,
    async collectDaily(date) {
      const fixture = { id: 'evt-1', date, league: 'Ligue A', home: 'Home', away: 'Away', homeScore: null, awayScore: null, homeHt: null, awayHt: null };
      const oddsData = failOdds
        ? []
        : [{
            fixtureId: 'evt-1',
            league: 'Ligue A',
            updatedAt: date,
            markets: {
              '1x2': [
                { label: '1', probPct: 60, odds: [1.7], consensusOdds: 1.7 },
                { label: 'X', probPct: 25, odds: [4], consensusOdds: 4 },
                { label: '2', probPct: 15, odds: [6], consensusOdds: 6 },
              ],
            },
          }];
      return emptyReport(date, {
        events: 20,
        noOdds: failOdds ? 20 : 0,
        calls: 21,
        total: 950,
        offset: 120,
        nextOffset: 950,
        complete: true,
        fixtureData: [fixture],
        resultData: [fixture],
        oddsData,
      });
    },
  };
  await withApp(async (base, dir, sources) => {
    sources.labStore.observations = [];
    const failed = await sources.runLabCollection();
    assert.equal(failed.dates.length, 2);
    const [past, today] = failed.dates.map((d) => d.date);
    assert.ok(isoDate(past) && isoDate(today), 'dates ISO valides');
    assert.ok(past < today, 'le jour manquant précède le jour courant');
    assert.equal(failed.dates[0].cotes_echouees, 20);

    const meta1 = JSON.parse(fs.readFileSync(path.join(dir, 'lab-meta.json'), 'utf8'));
    assert.ok(!meta1.collectedDays.includes(past), 'une panne de cotes ne clôt pas la journée');
    assert.equal(meta1.labProgress[past].offset, 120, 'le même lot sera retenté');
    assert.equal(meta1.labProgress[today].offset, 120);
    assert.equal(
      fs.existsSync(path.join(dir, 'lab-observations.json')),
      false,
      'un lot sans observation ne réécrit pas le fichier'
    );

    failOdds = false;
    const recovered = await sources.runLabCollection();
    const meta2 = JSON.parse(fs.readFileSync(path.join(dir, 'lab-meta.json'), 'utf8'));
    assert.ok(meta2.collectedDays.includes(past), 'la journée est marquée dès que les cotes répondent');
    assert.equal(meta2.labProgress[past], undefined);
    assert.equal(recovered.dates.length, 2);
    for (const d of recovered.dates) assert.ok(isoDate(d.date));
    assert.ok(recovered.dates[0].date < recovered.dates[1].date);

    const storedPath = path.join(dir, 'lab-observations.json');
    assert.equal(fs.existsSync(storedPath), true, 'les cotes revenues écrivent les observations');
    const stored = JSON.parse(fs.readFileSync(storedPath, 'utf8'));
    // Le rattrapage traite deux dates (jour manquant + jour courant) : chacune
    // construit sa propre observation, avec une clé fixtureId|date distincte.
    assert.equal(stored.length, 2, 'une observation par date collectée');
    assert.ok(stored.every((o) => o.fixtureId === 'evt-1'), 'les deux observations gardent le fixture du lot');
    assert.deepEqual(
      stored.map((o) => o.date).sort(),
      [past, today].sort(),
      'les dates des observations correspondent aux deux lots relancés'
    );
  }, (sources) => {
    sources.lab.flashscore = flashscore;
  });
});

test('Lab v2 : complète les scores d’un jour déjà marqué collecté', async () => {
  await withApp(async (base, dir, sources) => {
    const date = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    sources.labStore.observations = [observation(0, {
      fixtureId: 'evt-old',
      date,
      results: { homeScore: null, awayScore: null, homeHt: null, awayHt: null, resultVerified: null },
    })];
    sources.labStore.meta = { collectedDays: [date] };
    sources.lab.flashscore = {
      enabled: true,
      blocked: () => false,
      async collectDaily(d) {
        return emptyReport(d, { events: 0, total: 0, complete: true });
      },
      async collectResults(d) {
        return {
          source: 'flashscore',
          date: d,
          calls: 1,
          matchs: 1,
          blocked: false,
          resultData: [{ id: 'evt-old', date: d, homeScore: 2, awayScore: 1, homeHt: null, awayHt: null, scoreVerified: null }],
        };
      },
    };

    const run = await sources.runLabCollection();
    assert.equal(run.resultats.length, 1, 'le jour récent est rafraîchi malgré collectedDays');
    assert.equal(run.resultats[0].date, date);
    assert.equal(run.resultats[0].resultats, 1);

    const stored = JSON.parse(fs.readFileSync(path.join(dir, 'lab-observations.json'), 'utf8'));
    assert.equal(stored[0].results.homeScore, 2);
    assert.equal(stored[0].results.awayScore, 1);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'lab-meta.json'), 'utf8'));
    assert.ok(meta.collectedDays.includes(date));
    assert.ok(meta.resultUpdatedAt);
  });
});

test('Lab v2 : le cron étale jour courant et jours manquants en lots', async () => {
  const collectedDates = [];
  const currentDays = new Set();
  const flashscore = {
    enabled: true,
    sports: [11],
    quota: () => ({ remaining: 20000, used: 0, limit: 20000, period: 'daily', calls: 0 }),
    async collectDaily(date) {
      collectedDates.push(date);
      const id = Number(date.replaceAll('-', ''));
      const normalized = {
        id,
        date,
        league: 'Ligue A',
        home: 'Home',
        away: 'Away',
        homeScore: 1,
        awayScore: 0,
        homeHt: 0,
        awayHt: 0,
        markets: {
          '1x2': [
            { label: '1', probPct: 60, odds: [1.7], oddsByBookmaker: { Book: 1.7 } },
            { label: 'X', probPct: 25, odds: [4], oddsByBookmaker: { Book: 4 } },
            { label: '2', probPct: 15, odds: [6], oddsByBookmaker: { Book: 6 } },
          ],
        },
      };
      return emptyReport(date, {
        calls: 1,
        fixtureData: [normalized],
        resultData: [normalized],
        oddsData: [{ fixtureId: id, league: normalized.league, updatedAt: date, markets: normalized.markets }],
        quota: { remaining: 20000, used: 1, limit: 20000, period: 'daily', calls: 1 },
      });
    },
  };
  await withApp(async (base, dir, sources) => {
    // Les dates sont lues sur le résultat : aucune comparaison avec un `today`
    // calculé avant l'appel (risque de franchissement de minuit UTC).
    for (let pass = 0; pass < 3; pass += 1) {
      const run = await sources.runLabCollection();
      assert.equal(run.dates.length, 2, 'un lot du jour courant + un lot du plus ancien jour manquant');
      for (const d of run.dates) assert.ok(isoDate(d.date));
      assert.ok(run.dates[0].date < run.dates[1].date);
      currentDays.add(run.dates[1].date);
    }
    const pastDates = collectedDates.filter((d) => !currentDays.has(d));
    assert.equal(pastDates.length, 3);
    assert.equal(new Set(pastDates).size, 3);
    assert.equal(collectedDates.filter((d) => currentDays.has(d)).length, 3, 'le jour courant est repris à chaque passage');

    const afterBackfill = await sources.runLabCollection();
    assert.equal(afterBackfill.dates.length, 1);
    assert.ok(isoDate(afterBackfill.dates[0].date));
    currentDays.add(afterBackfill.dates[0].date);

    const overview = await get(base, '/api/lab/v2/overview');
    assert.equal(overview.body.observations, 6);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'lab-meta.json'), 'utf8'));
    assert.equal(meta.collectedDays.length, 3);
    assert.ok(!meta.collectedDays.some((d) => currentDays.has(d)), 'le jour courant reste dans la file');
    assert.equal(meta.collectedFrom, 'flashscore');
  }, (sources) => {
    sources.lab.flashscore = flashscore;
  });
});

test('Lab v2 : /matches par défaut trie par date desc et expose les champs du match', async () => {
  const side = (label, probPct) => ({ label, probPct, odds: [100 / probPct] });
  const verified = observation(0, {
    fixtureId: 'm-2',
    date: '2026-11-21',
    league: 'Ligue A',
    home: 'Paris',
    away: 'Lyon',
    results: { homeScore: 2, awayScore: 1, homeHt: 1, awayHt: 0, resultVerified: true },
    markets: {
      '1x2': [side('1', 55), side('X', 25), side('2', 20)],
      btts: [side('Oui', 60), side('Non', 40)],
      'half-time': [side('1', 45), side('X', 30), side('2', 25)],
    },
    signature: { code: 'SIG-A', complet: true, coherent: true, flags: {}, version: 'v' },
    intensity: 'equilibre',
    capturedAt: '2026-11-21T12:00:00.000Z',
  });
  const unverified = observation(1, {
    fixtureId: 'm-1',
    date: '2026-11-20',
    league: 'Ligue B',
    home: 'Lille',
    away: 'Nice',
    results: { homeScore: null, awayScore: null, homeHt: null, awayHt: null, resultVerified: false },
    markets: { btts: [side('Oui', 65), side('Non', 35)] },
    signature: null,
    intensity: null,
    source: 'autre-source',
    capturedAt: null,
  });
  const tie = observation(2, {
    fixtureId: 'm-0',
    date: '2026-11-20',
    league: 'Ligue A',
    home: 'Nantes',
    away: 'Rennes',
  });

  await withApp(async (base) => {
    const r = await get(base, '/api/lab/v2/matches');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.version.startsWith('lab-v2-phase1'));
    assert.equal(r.body.total, 2, 'les observations historiques sont masquées par défaut');
    assert.deepEqual(r.body.dates, ['2026-11-21', '2026-11-20']);
    assert.deepEqual(r.body.leagues, ['Ligue A']);
    assert.deepEqual(r.body.matchs.map((m) => m.fixtureId), ['m-2', 'm-0']);

    assert.deepEqual(r.body.matchs[0], {
      fixtureId: 'm-2',
      date: '2026-11-21',
      kickoff: '2026-11-21',
      league: 'Ligue A',
      home: 'Paris',
      away: 'Lyon',
      score: '2-1',
      miTemps: '1-0',
      verified: true,
      favori: { label: '1', probPct: 55 },
      signature: 'SIG-A',
      complet: true,
      coherent: true,
      concordance: { convergences: 2, neutrals: 1, contradictions: 0 },
      intensity: 'equilibre',
      marches: 3,
      source: 'observatoire',
      capturedAt: '2026-11-21T12:00:00.000Z',
    });

    assert.equal(r.body.source, 'observatoire', 'public : nom de source masqué');
    assert.deepEqual(r.body.sources, ['observatoire']);

    const tieRow = r.body.matchs[1];
    assert.equal(tieRow.verified, null);
    assert.deepEqual(tieRow.favori, { label: '1', probPct: 60 });
    assert.equal(tieRow.marches, 3);

    const all = await get(base, '/api/lab/v2/matches?source=all');
    assert.equal(all.body.total, 3, 'source=all réintègre les observations historiques');
    assert.deepEqual(all.body.leagues, ['Ligue A', 'Ligue B']);
    assert.deepEqual(all.body.matchs.map((m) => m.fixtureId), ['m-2', 'm-1', 'm-0']);
    const noScore = all.body.matchs[1];
    assert.equal(noScore.score, null);
    assert.equal(noScore.miTemps, null);
    assert.equal(noScore.verified, false);
    assert.equal(noScore.favori, null, 'favori nul sans marché 1x2');
    assert.equal(noScore.signature, null);
    assert.equal(noScore.complet, false);
    assert.equal(noScore.marches, 1);
    assert.equal(noScore.source, 'observatoire', 'public : source neutralisée même en source=all');
    assert.equal(noScore.capturedAt, null);
  }, (sources) => {
    sources.labStore.observations = [verified, unverified, tie];
  });
});

test('Lab v2 : /matches filtres date/ligue, tri asc et pagination défensive', async () => {
  const rows = [];
  for (let i = 1; i <= 4; i += 1) {
    rows.push(observation(i, { fixtureId: `g-${i}`, date: '2026-11-20', league: 'Ligue A' }));
  }
  rows.push(observation(9, { fixtureId: 'h-1', date: '2026-11-21', league: 'Ligue A' }));
  rows.push(observation(10, { fixtureId: 'h-2', date: '2026-11-20', league: 'Ligue B' }));

  await withApp(async (base) => {
    const query = new URLSearchParams({ date: '2026-11-20', league: 'Ligue A', tri: 'date-asc', limit: '2', offset: '1' });
    const asc = await get(base, `/api/lab/v2/matches?${query}`);
    assert.equal(asc.status, 200);
    assert.equal(asc.body.total, 4, 'total compté après filtres mais avant pagination');
    assert.deepEqual(asc.body.dates, ['2026-11-20']);
    assert.deepEqual(asc.body.leagues, ['Ligue A']);
    assert.deepEqual(asc.body.matchs.map((m) => m.fixtureId), ['g-2', 'g-3']);

    const desc = await get(base, `/api/lab/v2/matches?${new URLSearchParams({ date: '2026-11-20', league: 'Ligue A', tri: 'date-desc', limit: '2', offset: '1' })}`);
    assert.deepEqual(desc.body.matchs.map((m) => m.fixtureId), ['g-3', 'g-2']);

    const clamp = await get(base, '/api/lab/v2/matches?date=2026-11-20&league=Ligue%20A&limit=999');
    assert.equal(clamp.body.matchs.length, 4, 'limit ramené à 500');
    assert.equal(clamp.body.matchs[0].fixtureId, 'g-4');

    const defensive = await get(base, '/api/lab/v2/matches?limit=0&offset=-3');
    assert.equal(defensive.body.total, 6);
    assert.equal(defensive.body.matchs.length, 1, 'limit=0 ramené à 1 et offset négatif ramené à 0');
    assert.equal(defensive.body.matchs[0].fixtureId, 'h-1');

    const invalid = await get(base, '/api/lab/v2/matches?tri=nope&limit=abc&offset=abc');
    assert.equal(invalid.body.matchs.length, 6, 'valeurs invalides retombent sur les défauts');
  }, (sources) => {
    sources.labStore.observations = rows;
  });
});

test('Lab v2 : /patterns place les q-values nulles en dernier, pas en tête', async () => {
  const rows = [];
  // Beaucoup de matchs pour qu'une config atteigne le seuil et produise une p mensurable.
  for (let i = 0; i < 200; i += 1) {
    rows.push(observation(i, { fixtureId: `p-${i}`, date: '2026-11-20', results: { homeScore: 1, awayScore: 0, homeHt: null, awayHt: null }, signature: { code: 'SIG-STRONG', complet: true, coherent: true, flags: {}, version: 'v' } }));
  }
  await withApp(async (base) => {
    const r = await get(base, '/api/lab/v2/patterns');
    assert.equal(r.status, 200);
    const valued = r.body.motifs.filter((m) => m.qValue != null);
    // toutes les entrées à qValue null sont après toutes les entrées valuées
    const firstNull = r.body.motifs.findIndex((m) => m.qValue == null);
    const lastValued = r.body.motifs.map((m) => m.qValue != null).lastIndexOf(true);
    assert.ok(valued.length === 0 || firstNull === -1 || firstNull > lastValued, 'nulls last');
    assert.ok(r.body.motifs.every((m) => (m.qValue == null ? m.significant === false : true)));
  }, (sources) => { sources.labStore.observations = rows; });
});

test('Lab v2 : /matches?source=X filtre sur la source demandée, source=all tout inclure', async () => {
  await withApp(async (base) => {
    const def = await get(base, '/api/lab/v2/matches');
    assert.equal(def.body.total, 1, 'par défaut : flashscore seulement');
    const alias = await get(base, '/api/lab/v2/matches?source=observatoire');
    assert.equal(alias.body.total, 1, 'alias public observatoire = source par défaut');
    const other = await get(base, '/api/lab/v2/matches?source=therundown');
    assert.equal(other.body.total, 1, 'source=X filtre sur X');
    assert.equal(other.body.matchs[0].source, 'observatoire', 'public : toute valeur de source est neutralisée');
    const all = await get(base, '/api/lab/v2/matches?source=all');
    assert.equal(all.body.total, 2);
  }, (sources) => {
    sources.labStore.observations = [
      observation(0, { fixtureId: 'a', source: 'flashscore' }),
      observation(1, { fixtureId: 'b', source: 'therundown', signature: null }),
    ];
  });
});

test('Lab v2 : /matches filtres signature/fixture/market/when et counts pré-pagination', async () => {
  await withApp(async (base) => {
    const code = encodeURIComponent('1 | Oui | ? | G2');
    const bySig = await get(base, `/api/lab/v2/matches?signature=${code}`);
    assert.equal(bySig.body.total, 2);
    assert.deepEqual(bySig.body.counts, { total: 2, up: 0, past: 2, evaluable: 2, hits: 2, brier: 0.16 });

    const noSig = await get(base, '/api/lab/v2/matches?signature=NONE');
    assert.equal(noSig.body.total, 0);
    assert.equal(noSig.body.counts.total, 0);

    const upcoming = await get(base, '/api/lab/v2/matches?when=up');
    assert.equal(upcoming.body.total, 0);
    assert.equal(upcoming.body.counts.past, 2, 'counts calculés avant le filtre when');
    assert.equal(upcoming.body.counts.evaluable, 2);

    const byFixture = await get(base, '/api/lab/v2/matches?fixtureId=100');
    assert.equal(byFixture.body.total, 1);
    assert.equal(byFixture.body.matchs[0].fixtureId, '100');

    const byMarket = await get(base, '/api/lab/v2/matches?market=btts');
    assert.equal(byMarket.body.total, 2);
    assert.equal(byMarket.body.matchs[0].favoriMarche.label, 'Oui');
    assert.equal(byMarket.body.matchs[0].marche, 'btts');
    const noMarket = await get(base, '/api/lab/v2/matches?market=half-time');
    assert.equal(noMarket.body.total, 0);
    assert.equal(noMarket.body.matchs[0], undefined);

    const cfg = await get(base, '/api/lab/v2/configurations?minN=1');
    const lg = cfg.body.configurations[0].roi_par_ligue['Ligue A'];
    assert.equal(lg.evaluable, 2);
    assert.equal(lg.hits, 2);
    assert.equal(lg.taux, 100);
    assert.equal(lg.brier, 0.16);
  });
});

test('Lab v2 : marges de configurations (1/2/3 blocs), source par défaut et motif signature', async () => {
  await withApp(async (base) => {
    const cfg = await get(base, '/api/lab/v2/configurations?minN=1');
    assert.equal(cfg.body.configurations.length, 1, 'seule la source collectée par défaut');
    assert.deepEqual(cfg.body.configurations[0].recent, {
      depuis: '2026-10-22', fin: '2026-11-20', n: 2, evaluable: 2, hits: 2, taux: 100, brier: 0.16,
    });
    assert.ok(cfg.body.configurations[0].par_ligue_marche['Ligue A']['1x2'].roi_indicatif);
    assert.equal(cfg.body.configurations[0].par_ligue_marche['Ligue A']['1x2'].taux, 100);
    // ROI imbriques alleages : seuls les champs lus par le client
    // (staked/profitUnits/roiPct), pas l'avertissement repete partout.
    const roiLigueMarche = cfg.body.configurations[0].par_ligue_marche['Ligue A']['1x2'].roi_indicatif;
    assert.equal(roiLigueMarche.avertissement, undefined);
    assert.ok('roiPct' in roiLigueMarche && 'staked' in roiLigueMarche);
    const roiLigue = cfg.body.configurations[0].roi_par_ligue['Ligue A'];
    assert.equal(roiLigue.avertissement, undefined);
    assert.ok('roiPct' in roiLigue && 'staked' in roiLigue);
    // Marges : detail ligue x marche non calcule (payload Worker a froid).
    assert.ok(cfg.body.marges.every((m) => Object.keys(m.par_ligue_marche).length === 0));
    assert.deepEqual(cfg.body.configurations[0].intensites, { forte: { n: 2, hits: 2, taux: 100 } });
    assert.ok(Array.isArray(cfg.body.marges));
    const byMask = (mask) => cfg.body.marges.filter((m) => m.mask === mask);
    assert.equal(byMask('1101').length, 1);
    assert.equal(byMask('1101')[0].code, '1 | Oui | * | G2');
    assert.equal(byMask('1101')[0].n, 2);
    assert.equal(byMask('1101')[0].marginal, true);
    assert.equal(byMask('1101')[0].blocsConnus, 3);
    assert.equal(byMask('1110').length, 0, 'mi-temps inconnu dans le jeu : masque exigeant ce bloc vide');
    assert.equal(byMask('1100')[0].code, '1 | Oui | * | *');
    assert.equal(byMask('1001')[0].code, '1 | * | * | G2');
    assert.equal(byMask('0100')[0].code, '* | Oui | * | *');
    assert.equal(cfg.body.marges.length, 7, 'masques dont les blocs inclus sont connus dans le jeu');

    const all = await get(base, '/api/lab/v2/configurations?minN=1&source=all');
    assert.equal(all.body.configurations.length, 2, 'source=all réintègre la configuration partielle archivée');

    const motif = await get(base, `/api/lab/v2/matches?signature=${encodeURIComponent('1 | * | * | *')}`);
    assert.equal(motif.body.total, 2);
    const motif3 = await get(base, `/api/lab/v2/matches?signature=${encodeURIComponent('1 | Oui | * | G2')}`);
    assert.equal(motif3.body.total, 2);
    const motifNone = await get(base, `/api/lab/v2/matches?signature=${encodeURIComponent('2 | * | * | *')}`);
    assert.equal(motifNone.body.total, 0);
  }, (sources) => {
    sources.labStore.observations = [
      ...sources.labStore.observations,
      observation(9, { fixtureId: 'old-1', source: 'therundown', signature: { code: '2 | ? | ? | ?', complet: false, coherent: true, flags: {}, version: 'v0' } }),
    ];
  });
});

test('Lab v2 : recent distingue un ancien échec d’une série récente gagnante', async () => {
  await withApp(async (base) => {
    const cfg = await get(base, '/api/lab/v2/configurations?minN=1');
    const c = cfg.body.configurations[0];
    assert.equal(c.joues, 3);
    assert.equal(c.taux, 66.7, 'global : 2 confirmations sur 3');
    assert.equal(c.recent.evaluable, 2);
    assert.equal(c.recent.taux, 100, 'récent : les 2 derniers matchs sont confirmés');
    assert.equal(c.recent.depuis, '2026-10-22');
  }, (sources) => {
    sources.labStore.observations = [
      observation(0, { fixtureId: 'old', date: '2026-08-10', results: { homeScore: 0, awayScore: 1, homeHt: 0, awayHt: 1 } }),
      observation(1, { fixtureId: 'r1', date: '2026-11-19', results: { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0 } }),
      observation(2, { fixtureId: 'r2', date: '2026-11-20', results: { homeScore: 3, awayScore: 1, homeHt: 1, awayHt: 0 } }),
    ];
  });
});

test('Lab v2 : par_zone agrège les ligues par préfixe et /matches filtre par zone', async () => {
  await withApp(async (base) => {
    const perf = await get(base, '/api/lab/v2/performance?minN=1');
    assert.ok(perf.body.par_zone);
    assert.equal(perf.body.par_zone.ENGLAND.n, perf.body.par_ligue['ENGLAND: Premier League'].n + perf.body.par_ligue['ENGLAND: Championship'].n);
    assert.equal(perf.body.par_zone.ENGLAND.taux, perf.body.par_ligue['ENGLAND: Premier League'].taux);
    assert.equal(perf.body.par_ligue['ENGLAND: Premier League'].compte1x2.evaluable, 2);
    assert.equal(perf.body.par_ligue['ENGLAND: Premier League'].compte1x2.taux, 100);
    assert.equal(perf.body.par_ligue['ENGLAND: Premier League'].recent.taux, 66.7, 'récent tous marchés : 1X2 et O/U confirmés, BTTS manqués');
    assert.ok(perf.body.par_marche['1x2'].recent.fin);
    assert.ok(perf.body.par_ligue_et_marche.cells[0].roi_indicatif);

    const zone = await get(base, '/api/lab/v2/matches?zone=ENGLAND');
    assert.equal(zone.body.total, 3);
    const zoneLower = await get(base, '/api/lab/v2/matches?zone=england');
    assert.equal(zoneLower.body.total, 3, 'zone insensible à la casse');
    const other = await get(base, '/api/lab/v2/matches?zone=FRANCE');
    assert.equal(other.body.total, 0);
  }, (sources) => {
    sources.labStore.observations = [
      observation(0, { fixtureId: 'e1', league: 'ENGLAND: Premier League' }),
      observation(1, { fixtureId: 'e2', league: 'ENGLAND: Championship' }),
      observation(2, { fixtureId: 'e3', league: 'ENGLAND: Premier League' }),
    ];
  });
});

test('Observatoire : /api/observatoire sert les mêmes données que l’alias historique /api/lab/v2', async () => {
  await withApp(async (base) => {
    const old = await get(base, '/api/lab/v2/overview');
    const renamed = await get(base, '/api/observatoire/overview');
    assert.equal(renamed.status, 200);
    assert.deepEqual(renamed.body, old.body);
    const perf = await get(base, '/api/observatoire/performance');
    assert.equal(perf.status, 200);
    assert.ok(perf.body.roi_indicatif.staked >= 1);
  });
});

test('Observatoire : ROI calculé sur les paris cotés, avec repli sur la cote enregistrée', async () => {
  await withApp(async (base) => {
    const cfg = await get(base, '/api/lab/v2/configurations?minN=1');
    const c = cfg.body.configurations.find((x) => x.code === '1 | Oui | ? | G2');
    assert.equal(c.roi_indicatif.staked, 6, '2 observations × 3 marchés, pas 2 matchs');
    assert.ok(c.roi_indicatif.roiPct != null);
    assert.equal(c.roi_par_ligue['Ligue A'].staked, 6);

    const noClosing = await get(base, '/api/observatoire/configurations?minN=1');
    const fallback = noClosing.body.configurations.find((x) => x.code === 'SANS-CLOTURE');
    // rawPct = 100 / 2 : la cote enregistrée répare l'absence de cote de clôture.
    assert.equal(fallback.roi_indicatif.staked, 2);
    assert.equal(fallback.roi_indicatif.roiPct, 100);
    assert.equal(fallback.roi_indicatif.bases.enregistree, 2);
  }, (sources) => {
    const saved = [0, 1].map((i) => observation(i, {
      fixtureId: `saved-${i}`,
      signature: { code: 'SANS-CLOTURE', complet: false, coherent: true, flags: {}, version: 'v' },
      markets: { '1x2': [{ label: '1', probPct: 60, rawPct: 50 }] },
    }));
    sources.labStore.observations = [...sources.labStore.observations, ...saved];
  });
});

test('Observatoire : les observations en conflit de score sont exclues des métriques', async () => {
  await withApp(async (base) => {
    const r = await get(base, '/api/lab/v2/performance?market=1x2');
    assert.equal(r.status, 200);
    assert.equal(r.body.par_marche['1x2'].n, 1, 'seule l’observation au score cohérent compte');
    assert.equal(r.body.par_marche['1x2'].hits, 1);
  }, (sources) => {
    sources.labStore.observations = [
      observation(0),
      observation(1, { fixtureId: 999, results: { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0, resultVerified: false } }),
    ];
  });
});

test('Observatoire : configurations expose la couverture des huit marchés', async () => {
  await withApp(async (base) => {
    const r = await get(base, '/api/lab/v2/configurations?minN=1');
    assert.equal(r.status, 200);
    const cfg = r.body.configurations.find((c) => c.code === '1 | Oui | ? | G2');
    assert.ok(cfg, 'code présent');
    assert.equal(cfg.six_marches, 1, 'une seule des deux observations a les huit marchés');
    assert.equal(cfg.couverture_marches['1x2'], 2);
    assert.equal(cfg.couverture_marches['half-time'], 1);
    assert.equal(cfg.couverture_marches['over-under-1-5'], 1);
    assert.equal(cfg.couverture_marches['half-full-time'], 1);
    assert.equal(cfg.couverture_marches['correct-score'], 1);
  }, (sources) => {
    const side = (label, probPct, odds) => ({ label, probPct, odds: [odds], consensusOdds: odds, bookmaker: 'Book' });
    const full = observation(7, {
      markets: {
        '1x2': [side('1', 60, 1.7), side('X', 25, 4), side('2', 15, 6)],
        btts: [side('Oui', 65, 1.6), side('Non', 35, 2.2)],
        'half-time': [side('1', 40, 2.4), side('X', 35, 2.6), side('2', 25, 3.8)],
        'over-under-1-5': [side('Over', 75, 1.3), side('Under', 25, 3.4)],
        'over-under-2-5': [side('Under', 55, 1.9), side('Over', 45, 1.95)],
        'over-under-3-5': [side('Under', 80, 1.25), side('Over', 20, 4.2)],
        'half-full-time': ['1/1', '1/X', '1/2', 'X/1', 'X/X', 'X/2', '2/1', '2/X', '2/2']
          .map((label, i) => side(label, i === 0 ? 55 : 5.5, 1.7)),
        'correct-score': Array.from({ length: 5 }, (_, h) => Array.from({ length: 5 }, (_, a) => `${h}:${a}`)).flat()
          .map((label, i) => side(label, i === 0 ? 16 : 3.5, 6)),
      },
    });
    sources.labStore.observations = [observation(0), full];
  });
});

test('Lab v2 : /compare prend le match le plus récent (date), pas le dernier inséré', async () => {
  await withApp(async (base) => {
    const r = await get(base, `/api/lab/v2/compare?codes=${encodeURIComponent('1 | Oui | ? | G2')}`);
    assert.equal(r.status, 200);
    const item = r.body.comparaison.find((c) => c.code === '1 | Oui | ? | G2');
    assert.equal(item.signature.version, 'recent', 'signature du match au date le plus récent');
    assert.equal(item.favori, '1');
  }, (sources) => {
    // inséré dans le désordre : l'ancien passe après le récent
    sources.labStore.observations = [
      observation(0, { fixtureId: 'new', date: '2026-11-25', signature: { code: '1 | Oui | ? | G2', complet: true, coherent: true, flags: {}, version: 'recent' }, markets: { '1x2': [{ label: '1', probPct: 70, odds: [1.4], consensusOdds: 1.4, bookmaker: 'B' }] } }),
      observation(1, { fixtureId: 'old', date: '2026-11-10', signature: { code: '1 | Oui | ? | G2', complet: true, coherent: true, flags: {}, version: 'old' }, markets: { '1x2': [{ label: '1', probPct: 60, odds: [1.7], consensusOdds: 1.7, bookmaker: 'B' }] } }),
    ];
  });
});

test('Lab v2 : /odds expose cotes (ouverture, mouvement, marge, dispersion) et calibration', async () => {
  await withApp(async (base) => {
    const r = await get(base, '/api/lab/v2/odds');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.n_observations, 2);
    const m = r.body.cotes.par_marche['1x2'];
    assert.equal(m.n, 2);
    assert.equal(m.n_ouverture, 1);
    assert.equal(m.ouverture_pct, 50);
    assert.equal(m.n_mouvement, 1);
    assert.equal(m.mouvement_abs_moyen_pp, 5);
    assert.equal(m.hausse_pct, 100);
    assert.equal(m.marge_moyenne_pct, 0.49);
    assert.equal(m.bookmakers_moyens, 2);
    assert.equal(m.dispersion_moyenne_pp, 9.87);
    // Moins de 20 matchs dans la ligue : aucune ligne de ligue inventée.
    assert.deepEqual(r.body.cotes.par_ligue, []);
    assert.deepEqual(r.body.cotes.par_ligue_marche, []);
    assert.deepEqual(r.body.calibration.par_ligue_marche, []);
    const c = r.body.calibration.par_marche['1x2'];
    assert.equal(c.n, 2);
    assert.equal(c.taux, 100);
    assert.equal(c.ecart_moyen_pct, 40);
    assert.deepEqual(c.buckets.map((b) => b.tranche), ['60–80']);
    assert.deepEqual(r.body.calibration.par_ligue, []);
    // Version légère (?light=1) : l'écran Cotes ne paie pas le détail
    // mouvement × ligue, réservé aux fiches marché / ligue.
    const light = await get(base, '/api/lab/v2/odds?light=1');
    assert.equal(light.status, 200);
    assert.equal(light.body.cotes.par_marche['1x2'].n, 2);
    assert.deepEqual(light.body.mouvements_resultat.par_ligue_marche, []);
    assert.ok(r.body.mouvements_resultat.par_marche['1x2'], 'version complète : mouvements par marché conservés');
    assert.deepEqual(light.body.mouvements_resultat.par_marche, r.body.mouvements_resultat.par_marche);
  }, (sources) => {
    const side = (label, probPct, odds, extra = {}) => ({
      label, probPct, odds: [odds], consensusOdds: odds, bookmaker: 'Book', rawPct: 100 / odds, ...extra,
    });
    const opened = observation(0, {
      markets: {
        '1x2': [
          side('1', 60, 1.7, { openingOdds: 1.8, oddsByBookmaker: { A: 1.6, B: 1.9 } }),
          side('X', 25, 4),
          side('2', 15, 6),
        ],
      },
      snapshots: [
        { at: '2026-11-19', phase: 'opening', market: '1x2', side: '1', probPct: 55 },
        { at: '2026-11-20', phase: 'close', market: '1x2', side: '1', probPct: 60 },
      ],
    });
    const other = observation(1, { snapshots: [] });
    sources.labStore.observations = [opened, other];
  });
});
