// Vérification navigateur de l'interface simplifiée (3 écrans).
// Usage : node scripts/verify-ui.mjs
// Démarre un serveur de test en mémoire, ouvre Chromium et contrôle les écrans.
/* global console, window, document, Event, MouseEvent, setTimeout */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser } from './lib/browserless.mjs';
import { createApp } from '../server.js';
import { CalibrationStore } from '../src/calibration.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-ui-verify-'));
const cfg = {
  port: 0,
  adminPasscode: 'test-admin-secret-123',
  paymentsEnabled: 0,
  telegramWebhookSecret: 'secret',
};
// Jeu de donnees de test minimal : deux matchs joues avec tous les marches
// du 1X2, pour prouver les fiches Marche/Ligue/Zone (selecteur + matchs).
const side = (label, probPct, odds) => ({
  label, probPct, odds: [odds], consensusOdds: odds, bookmaker: 'Book',
  rawPct: 100 / odds, openingOdds: odds * 1.03,
  oddsByBookmaker: { A: odds * 0.97, B: odds * 1.04 },
});
const correctScoreSides = Array.from({ length: 5 }, (_, h) => Array.from({ length: 5 }, (_, a) => `${h}:${a}`)).flat()
  .map((label) => {
    const probPct = label === '1:0' ? 16 : 3.5;
    return side(label, probPct, Math.round((100 / (probPct * 1.05)) * 10) / 10);
  });
const labObs = (fixtureId, home, away, date = '2026-11-20') => ({
  fixtureId, date, league: 'Ligue A', home, away,
  results: { homeScore: 2, awayScore: 0, homeHt: 1, awayHt: 0 },
  markets: {
    '1x2': [side('1', 60, 1.7), side('X', 25, 4), side('2', 15, 6)],
    btts: [side('Oui', 65, 1.6), side('Non', 35, 2.2)],
    'half-time': [side('1', 50, 2), side('X', 30, 3.2), side('2', 20, 5)],
    'over-under-1-5': [side('Over', 70, 1.4), side('Under', 30, 3)],
    'over-under-2-5': [side('Under', 55, 1.9), side('Over', 45, 1.95)],
    'over-under-3-5': [side('Under', 75, 1.3), side('Over', 25, 3.8)],
    'half-full-time': [
      side('1/1', 42, 2.5), side('1/X', 11, 9), side('1/2', 3, 32),
      side('X/1', 10, 10), side('X/X', 10, 9.5), side('X/2', 4, 24),
      side('2/1', 3, 32), side('2/X', 5, 19), side('2/2', 12, 8),
    ],
    'correct-score': correctScoreSides,
  },
  signature: { code: '1 | Oui | 1 | G2', complet: true, coherent: true, flags: { ft: true, btts: true, ht: true, goals: true }, version: 'verify-ui' },
  intensity: 'forte',
  concordance: { convergences: 2, neutrals: 1, contradictions: 0, unavailable: 0 },
  snapshots: [
    { at: '2026-11-19', phase: 'opening', market: '1x2', side: '1', probPct: 58 },
    { at: '2026-11-20', phase: 'close', market: '1x2', side: '1', probPct: 60 },
  ],
  source: 'flashscore',
  capturedAt: new Date().toISOString(),
});
const labStore = {
  observationsPath: path.join(dir, 'lab-observations.json'),
  metaPath: path.join(dir, 'lab-meta.json'),
  observations: [
    labObs(101, 'Home', 'Away', '2026-10-26'), labObs(102, 'Home2', 'Away2', '2026-11-02'),
    labObs(103, 'Home3', 'Away3', '2026-11-09'), labObs(104, 'Home4', 'Away4', '2026-11-16'),
    labObs(105, 'Home5', 'Away5'), labObs(106, 'Home6', 'Away6'),
  ],
  meta: {},
};
const app = createApp({
  cfg,
  calibration: new CalibrationStore(path.join(dir, 'observations.json')),
  labStore,
  scraper: { fetch: async () => ({ rows: [], error: null, ageSeconds: 0 }), cached: () => null },
  polymarket: { quote: async () => null, cache: new Map() },
  espn: { many: async () => ({ events: [] }) },
  sportscore: { many: async () => ({ events: [] }) },
});
const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;
const shots = '/tmp/opencode';
fs.mkdirSync(shots, { recursive: true });

// Navigateur distant Browserless si BROWSERLESS_TOKEN est défini, sinon local.
const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
// Vérification en français : langue par défaut (navigateur) forcée via les préférences.
await page.addInitScript(() => window.localStorage.setItem('tv_pref2', JSON.stringify({ lang: 'fr' })));
const problems = [];
const apiRequests = [];
page.on('request', (req) => {
  if (req.url().includes('/api/observatoire/')) apiRequests.push(req.url());
});
page.on('console', (msg) => {
  if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) problems.push(`console: ${msg.text()}`);
});
page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));

const text = () => page.locator('body').innerText();
// Le design v5 affiche les titres en capitales (text-transform) : innerText
// renvoie le texte transformé. Les contrôles de présence restent sensibles
// au wording, insensibles à la casse d'affichage.
const ci = (hay, needle) => String(hay).toLocaleLowerCase('fr-FR').includes(String(needle).toLocaleLowerCase('fr-FR'));
const check = (label, ok) => {
  assert.ok(ok, label);
  console.log(`✓ ${label}`);
};
const navTo = async (href, heading) => {
  await page.locator(`#nav a[href="${href}"]`).click();
  await page.getByRole('heading', { name: heading }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
};
// Sélecteur en dialogue : ouvre le bouton puis choisit l'option.
const pickOption = async (action, value, wait = 450) => {
  await page.locator(`[data-action="${action}-dialog"]`).click();
  await page.waitForTimeout(350);
  await page.locator(`.dialog [data-action="${action}"][data-value="${value}"]`).click();
  await page.waitForTimeout(wait);
};

try {
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.locator('#nav a').first().waitFor();
  await page.getByRole('heading', { name: 'Motifs statistiquement solides' }).waitFor({ timeout: 15000 });

  check('marque Truevalue visible', ci(await page.locator('.brand').innerText(), 'Truevalue'));
  check('navigation à 4 onglets', (await page.locator('#nav a').count()) === 4);
  check('icône Profil en haut à droite', (await page.locator('#profile-btn').count()) === 1 && await page.locator('#profile-btn').getAttribute('href') === '#/espace');
  check('icône Alertes (cloche) en haut à droite', (await page.locator('#alerts-btn').count()) === 1 && await page.locator('#alerts-btn').getAttribute('href') === '#/alertes');
  const navText = await page.locator('#nav').innerText();
  check('navigation Accueil / Cotes / Explorer / Détecteur', ci(navText, 'Accueil') && ci(navText, 'Cotes') && ci(navText, 'Explorer') && ci(navText, 'Détecteur') && !ci(navText, 'Profil') && !ci(navText, 'Observatoire'));

  const home = await text();
  check('accueil : plus de héros « Meilleure configuration »', !ci(home, 'Meilleure configuration'));
  check('accueil : bandeau à poids égal (cotes, marchés, ligues, configurations)', ci(home, 'Cotes suivies') && ci(home, 'Marchés') && ci(home, 'Ligues') && ci(home, 'Configurations'));
  check('accueil : pas de doublon explorateur sur l’accueil', !ci(home, 'Regrouper par'));
  check('accueil : motifs sans segments doublon', ci(home, 'Motifs statistiquement solides') && !ci(home, 'Explorer les preuves') && (await page.locator('#home-list').count()) === 0);
  check('accueil : meilleurs résultats', ci(home, 'Meilleurs résultats'));
  check('accueil : prochains matchs des meilleurs résultats', ci(home, 'Prochains matchs des meilleurs résultats'));
  check('mention 18+ et aucun gain garanti', ci(home, '18+') && ci(home, 'Aucun gain garanti'));
  await page.screenshot({ path: path.join(shots, 'truevalue-decouvrir.png'), fullPage: true });

  await navTo('#/cotes', 'Cotes');
  await page.getByRole('heading', { name: 'Mouvements et marges par marché' }).waitFor({ timeout: 15000 });
  const oddsText = await text();
  check('Cotes : chargées par /odds, sans état de chargement', apiRequests.some((u) => u.includes('/odds')) && !ci(oddsText, 'Chargement des cotes'));
  check('Cotes : onglet Cotes par défaut (mouvements, calibration masquée)', ci(oddsText, 'Mouvements et marges par marché') && !ci(oddsText, 'Calibration par marché') && ci(oddsText, 'Résultat'));
  check('Cotes : marché Mi-temps / fin présent (7e marché)', ci(oddsText, 'Mi-temps / fin'));
  check('Cotes : marché Score exact présent (8e marché)', ci(oddsText, 'Score exact'));
  check('Cotes : marché des ligues en bouton (défaut Résultat)', ci(await page.locator('[data-action="odds-league-market-dialog"]').innerText(), 'Résultat'));
  await page.locator('[data-action="odds-league-market-dialog"]').click(); await page.waitForTimeout(400);
  check('Cotes : dialogue du marché des ligues (8 marchés)', (await page.locator('.dialog [data-action="odds-league-market"]').count()) === 8);
  await page.locator('.dialog [data-action="odds-league-market"][data-value="correct-score"]').click(); await page.waitForTimeout(500);
  check('Cotes : ligues du Score exact sélectionnables', (await page.locator('.dialog').count()) === 0 && ci(await text(), 'Par ligue (Score exact)') && ci(await page.locator('[data-action="odds-league-market-dialog"]').innerText(), 'Score exact'));
  await pickOption('odds-league-market', '1x2', 450);
  await page.locator('[data-action="odds-tab"][data-value="calib"]').click(); await page.waitForTimeout(500);
  check('Cotes : sous-onglet Calibration (sans les mouvements)', ci(await text(), 'Calibration par marché') && !ci(await text(), 'Mouvements et marges par marché') && (await page.locator('[data-action="odds-tab"][data-value="calib"][aria-pressed="true"]').count()) === 1);
  await page.locator('[data-action="odds-tab"][data-value="cotes"]').click(); await page.waitForTimeout(400);
  const mouvText = await text();
  check('Cotes : mouvement signé affiché (KPI et lignes par marché)', ci(mouvText, 'mouvement signé') && ci(mouvText, '+2,0 pts'));
  check('Cotes : Mouvements et résultats, tous relevés par défaut', ci(mouvText, 'Mouvements et résultats') && ci(mouvText, 'Hausse faible') && (await page.locator('[data-action="odds-mouv-variante"][data-value="tous"][aria-pressed="true"]').count()) === 1);
  check('Cotes : marché des mouvements en bouton (défaut Résultat)', ci(await page.locator('[data-action="odds-mouv-market-dialog"]').innerText(), 'Résultat'));
  await page.locator('[data-action="odds-mouv-variante"][data-value="avant"]').click(); await page.waitForTimeout(400);
  check('Cotes : variante avant coup d’envoi sans couverture → état vide honnête', ci(await text(), 'Aucun match joué avec un mouvement mesurable') && (await page.locator('[data-action="odds-mouv-variante"][data-value="avant"][aria-pressed="true"]').count()) === 1);
  await page.locator('[data-action="odds-mouv-variante"][data-value="tous"]').click(); await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, 'truevalue-cotes.png'), fullPage: true });
  check('Cotes : section Prochains matchs visible', ci(await text(), 'Prochains matchs'));
  await page.locator('[data-action="odds-format-dialog"]').click(); await page.waitForTimeout(400);
  check('Cotes : bouton format ouvre le dialogue (4 formats)', (await page.locator('.dialog [data-action="odds-format"]').count()) === 4 && ci(await page.locator('.dialog').innerText(), 'Décimale'));
  await page.locator('.dialog [data-action="odds-format"][data-value="decimal"]').click(); await page.waitForTimeout(500);
  check('Cotes : format décimal convertit l’annoncé (60 % → 1,67)', ci(await text(), '1,67') && (await page.locator('.dialog').count()) === 0 && ci(await page.locator('[data-action="odds-format-dialog"]').innerText(), 'Décimale'));
  await page.locator('[data-action="odds-format-dialog"]').click(); await page.waitForTimeout(400);
  await page.locator('.dialog [data-action="odds-format"][data-value="pct"]').click(); await page.waitForTimeout(500);
  check('Cotes : retour au format probabilité par le dialogue', ci(await page.locator('[data-action="odds-format-dialog"]').innerText(), 'Probabilité'));
  await page.locator('a[href="#/marche/1x2"]').first().click(); await page.waitForTimeout(1200);
  check('Navigation : depuis Cotes, la fiche garde l’onglet Cotes actif', (await page.locator('#nav a.on').getAttribute('href')) === '#/cotes');
  await navTo('#/cotes', 'Cotes');

  await navTo('#/detecteur', 'Détecteur');
  check('Détecteur : écran dédié, état vide honnête sur petit échantillon', ci(await text(), 'Aucun schéma détecté'));

  await navTo('#/explorer', 'Explorer');
  const expText = await text();
  check('Explorer : défaut neutre sur Marché, seuil ≥20 joués', ci(await page.locator('.exp-summary-text').innerText(), 'Marché') && ci(expText, '≥20 joués') && ci(await page.locator('[data-action="exp-group-dialog"]').innerText(), 'Marché'));
  check('Explorer : filtre déroulé par défaut, pastille Replier', ci(expText, 'Regrouper par') && ci(expText, 'Trier par') && ci(expText, 'Échantillon minimum') && (await page.locator('.selector-btn:visible').count()) >= 3 && ci(await page.locator('.exp-summary-toggle').innerText(), 'Replier') && (await page.locator('[data-action="exp-toggle"]').getAttribute('aria-expanded')) === 'true');
  await page.locator('.exp-summary-toggle').click(); await page.waitForTimeout(400);
  check('Filtre enroulé : corps caché, résumé et pastille Dérouler visibles', (await page.locator('#exp-body:visible').count()) === 0 && ci(await text(), 'Configuration') && (await page.locator('.selector-btn:visible').count()) === 0 && ci(await page.locator('.exp-summary-toggle').innerText(), 'Dérouler'));
  await page.locator('.exp-summary-toggle').click(); await page.waitForTimeout(400);
  check('Filtre déroulé : le corps revient', (await page.locator('#exp-body:visible').count()) === 1 && (await page.locator('.selector-btn:visible').count()) >= 3);
  await page.locator('[data-action="exp-group-dialog"]').click(); await page.waitForTimeout(400);
  check('Explorer : dialogue Regrouper par (11 groupes, croisements inclus)', (await page.locator('.dialog [data-action="exp-group"]').count()) === 11 && (await page.locator('.dialog [data-action="exp-group"][data-value="cfg-lg"]').count()) === 1 && (await page.locator('.dialog [data-action="exp-group"][data-value="zone-mk"]').count()) === 1);
  await page.locator('.dialog [data-action="exp-group"][data-value="cfg-lg"]').click(); await page.waitForTimeout(700);
  const cfgLgText = await text();
  check('Explorer Config. × Ligue : défaut ≥5 joués, tri volume, lignes visibles', ci(cfgLgText, '≥5 joués') && ci(cfgLgText, 'tri volume') && !ci(cfgLgText, 'Aucun résultat pour cette sélection') && ci(cfgLgText, 'groupe'));
  check('Explorer Config. × Ligue : bouton seuil à ≥ 5 joués', ci(await page.locator('[data-action="exp-min-dialog"]').innerText(), '≥ 5 joués'));
  await page.locator('[data-action="exp-min-dialog"]').click(); await page.waitForTimeout(400);
  check('Explorer Config. × Ligue : paliers dédiés (≥5, pas de ≥100)', (await page.locator('.dialog [data-action="exp-min"][data-value="5"]').count()) === 1 && (await page.locator('.dialog [data-action="exp-min"][data-value="100"]').count()) === 0);
  await page.locator('.dialog [data-action="exp-min"][data-value="0"]').click(); await page.waitForTimeout(500);
  check('Explorer Config. × Ligue : « Tous » reste disponible', ci(await text(), 'tous échantillons') && ci(await text(), 'groupe'));
  await pickOption('exp-group', 'cfg', 600);
  check('Explorer Configuration : le palier ≥5 ne fuit pas vers les autres groupes', ci(await text(), '≥100 joués') && !ci(await page.locator('[data-action="exp-min-dialog"]').innerText(), '≥ 5'));
  await pickOption('exp-group', 'mk-lg', 700);
  check('Explorer Marché × Ligue : défaut ≥10 joués, tri volume, paliers dédiés', ci(await text(), '≥10 joués') && ci(await text(), 'tri volume') && ci(await page.locator('[data-action="exp-min-dialog"]').innerText(), '≥ 10 joués'));
  await page.locator('[data-action="exp-min-dialog"]').click(); await page.waitForTimeout(400);
  check('Explorer Marché × Ligue : paliers dédiés (≥5 présent, pas de ≥100)', (await page.locator('.dialog [data-action="exp-min"][data-value="5"]').count()) === 1 && (await page.locator('.dialog [data-action="exp-min"][data-value="100"]').count()) === 0);
  await page.locator('.dialog [data-action="exp-min"][data-value="0"]').click(); await page.waitForTimeout(500);
  check('Explorer Marché × Ligue : « Tous » montre les lignes avec ROI calculable (plus de seuil)', ci(await text(), 'tous échantillons') && ci(await text(), 'au moins un pari coté') && (await page.locator('#exp-list .led .r').count()) >= 1);
  await pickOption('exp-group', 'cfg', 600);
  await pickOption('exp-group', 'cfg-lg', 600);
  await pickOption('exp-min', '0', 500);
  check('Explorer : marges non téléchargées avant un groupe par bloc', !apiRequests.some((u) => u.includes('parts=marges')));
  await pickOption('exp-group', 'cfg3', 1600);
  await pickOption('exp-min', '0', 500);
  check('Explorer Par bloc : marges chargées à la demande puis lignes affichées', apiRequests.some((u) => u.includes('parts=marges') && u.includes('view=app')) && !ci(await text(), 'Chargement des combinaisons') && ci(await text(), 'groupe') && (await page.locator('#exp-list .led .r a.rm').count()) >= 1);
  await page.locator('#exp-list .led .r a.rm').first().click(); await page.waitForTimeout(1500);
  const margeHash = await page.evaluate(() => window.location.hash);
  const margeTxt = await text();
  check('Page marge dédiée : route /marge/, blocs expliqués, jamais « Signature partielle »', margeHash.startsWith('#/marge/') && ci(margeTxt, 'Configuration marginale') && ci(margeTxt, 'blocs connus') && ci(margeTxt, 'bloc libre') && !ci(margeTxt, 'Signature partielle'));
  await page.goBack(); await page.waitForTimeout(900);
  await pickOption('exp-group', 'cfg-lg', 700);
  await pickOption('exp-min', '0', 500);
  await page.locator('#exp-list .led .r a.rm').first().click(); await page.waitForTimeout(1800);
  const crossHash = await page.evaluate(() => window.location.hash);
  const crossTxt = await text();
  check('Page Config. × Ligue dédiée : route propre, ligue et matchs du périmètre', crossHash.startsWith('#/config-ligue/') && ci(crossTxt, 'Config. × Ligue') && ci(crossTxt, 'Ligue A') && ci(crossTxt, 'Matchs du périmètre'));
  await page.goBack(); await page.waitForTimeout(900);
  await page.locator('[data-action="exp-reset"]').click(); await page.waitForTimeout(400);
  // interactions du nouveau filtre : tri ROI puis reset
  await pickOption('exp-sort', 'roi', 500);
  check('Filtre : tri ROI appliqué et résumé visible', ci(await text(), 'tri ROI') && (await page.locator('.exp-reset').count()) === 1);
  await page.locator('.exp-reset').click(); await page.waitForTimeout(400);
  check('Filtre : réinitialiser revient au défaut (Marché, ≥20 joués)', ci(await page.locator('.exp-summary-text').innerText(), 'Marché') && ci(await text(), '≥20 joués'));
  check('Explorer : registre complet sans vitrine Pro', ci(expText, 'tout le registre') && !ci(expText, 'Truevalue Pro') && (await page.locator('[data-action="exp-shortcut"]').count()) === 0);
  await page.screenshot({ path: path.join(shots, 'truevalue-explorer.png'), fullPage: true });
  // Onglet actif sur une fiche : il doit suivre la section d'origine.
  {
    const firstRow = page.locator('#exp-list a[href^="#/configuration/"]').first();
    if ((await firstRow.count()) === 0) {
      // Donnees de test sans configuration : naviguer par lien direct
      // apres une visite Explorer suffit a prouver l'onglet actif.
      await page.goto(`${base}/#/configuration/2%7CNO%7CX%7CG2`, { waitUntil: 'networkidle' }); await page.waitForTimeout(1800);
    } else {
      await firstRow.click(); await page.waitForTimeout(1800);
    }
    check('Fiche ouverte depuis Explorer : onglet Explorer actif', (await page.locator('#nav a.on').getAttribute('href')) === '#/explorer' && /configuration/i.test(page.url()));
    await page.goto(`${base}/#/`, { waitUntil: 'networkidle' }); await page.waitForTimeout(1500);
    const best = page.locator('a[href^="#/configuration/"]').first();
    if ((await best.count()) > 0) {
      await best.click(); await page.waitForTimeout(1800);
    } else {
      await page.goto(`${base}/#/configuration/2%7CNO%7CX%7CG2`, { waitUntil: 'networkidle' }); await page.waitForTimeout(1800);
    }
    check('Fiche ouverte depuis Accueil : onglet Accueil actif', (await page.locator('#nav a.on').getAttribute('href')) === '#/');
  }

  // Sélecteur des fiches : une seule vue à la fois, jamais de pile linéaire.
  {
    const marketKeys = ['1x2', 'btts', 'half-time', 'over-under-1-5', 'over-under-2-5', 'over-under-3-5', 'half-full-time', 'correct-score'];
    let marketOk = false;
    for (const k of marketKeys) {
      await page.goto(`${base}/#/marche/${k}`, { waitUntil: 'networkidle' }); await page.waitForTimeout(1500);
      if ((await page.locator('.detail-selector[data-action="tab"], .detail-selector button[data-tab="matchs"]').count()) > 0 || (await page.locator('[data-tab="matchs"]').count()) > 0) { marketOk = true; break; }
    }
    check('Fiche marché : sélecteur Marché / Configurations / Matchs présent', marketOk && (await page.locator('[data-tab="apercu"]').count()) > 0);
    check('Fiche marché : premier onglet = Marché', (await page.locator('[data-tab="apercu"][aria-pressed="true"]').count()) === 1 && ci(await text(), 'Ce marché par ligue'));
    const mktLow = (await text()).toLocaleLowerCase('fr-FR');
    check('Fiche marché : cotes et mouvements en tête d’aperçu, avant les ligues', mktLow.indexOf('cotes et calibration') >= 0 && mktLow.indexOf('cotes et calibration') < mktLow.indexOf('ce marché par ligue') && mktLow.includes('mouvements et résultats'));
    await page.locator('[data-tab="matchs"]').first().click(); await page.waitForTimeout(2200);
    const hasRows = (await page.locator('.mrow').count()) > 0;
    const txtNow = await text();
    check('Fiche marché onglet Matchs : matchs associés visibles, configurations masquées', hasRows && !ci(txtNow, 'Configurations classées sur ce marché'));
    check('Fiche marché onglet Matchs : favori du marché sur chaque ligne', ci(txtNow, 'Favori') && (await page.locator('.mrow-metric-fav').count()) > 0);
    await page.locator('[data-tab="configurations"]').first().click(); await page.waitForTimeout(800);
    check('Fiche marché onglet Configurations : retour aux configurations', ci(await text(), 'Configurations classées sur ce marché') || (await page.locator('[data-tab="configurations"][aria-pressed="true"]').count()) > 0);
    // Ligue : même sélecteur, le premier onglet est la ligue elle-même.
    await page.goto(`${base}/#/ligue/${encodeURIComponent('Ligue A')}`, { waitUntil: 'networkidle' }); await page.waitForTimeout(1500);
    check('Fiche ligue : sélecteur présent, premier onglet = Ligue', (await page.locator('[data-tab="matchs"]').count()) > 0 && (await page.locator('[data-tab="apercu"][aria-pressed="true"]').count()) === 1 && ci(await text(), 'Marchés dans cette ligue'));
    check('Fiche ligue : section Cotes et mouvements présente', ci(await text(), 'Cotes et mouvements'));
    await page.locator('[data-tab="matchs"]').first().click(); await page.waitForTimeout(1200);
    check('Fiche ligue onglet Matchs : une seule vue', (await page.locator('[data-tab="matchs"][aria-pressed="true"]').count()) > 0);
  }

  // Fiche du 7e marché : libellé « Mi-temps / fin » et issue du favori (1/1).
  {
    await page.goto(`${base}/#/marche/half-full-time`, { waitUntil: 'networkidle' }); await page.waitForTimeout(1500);
    await page.getByRole('heading', { name: 'Mi-temps / fin' }).waitFor({ timeout: 15000 });
    const htftFav = page.locator('[data-tab="apercu"]');
    if ((await htftFav.getAttribute('aria-pressed')) !== 'true') { await htftFav.click(); await page.waitForTimeout(800); }
    check('Fiche Mi-temps / fin : libellé, favori 1/1, premier onglet Marché',
      ci(await text(), 'Mi-temps / fin') && ci(await text(), 'Favori le plus fréquent : 1/1')
      && (await page.locator('[data-tab="apercu"][aria-pressed="true"]').count()) === 1);
    check('Fiche marché : sparkline du taux par semaine', (await page.locator('svg.spark-svg').count()) === 1);
    await page.screenshot({ path: path.join(shots, 'truevalue-fiche-mi-temps-fin.png'), fullPage: true });
    await page.locator('[data-tab="matchs"]').first().click(); await page.waitForTimeout(2200);
    check('Fiche Mi-temps / fin onglet Matchs : favori 1/1 sur les lignes',
      (await page.locator('.mrow-metric-fav b').first().innerText()).trim() === '1/1');
  }

  // Fiche du 8e marché : libellé « Score exact » et favori 1:0.
  {
    await page.goto(`${base}/#/marche/correct-score`, { waitUntil: 'networkidle' }); await page.waitForTimeout(1500);
    await page.getByRole('heading', { name: 'Score exact' }).waitFor({ timeout: 15000 });
    const csFav = page.locator('[data-tab="apercu"]');
    if ((await csFav.getAttribute('aria-pressed')) !== 'true') { await csFav.click(); await page.waitForTimeout(800); }
    check('Fiche Score exact : libellé, favori 1:0, premier onglet Marché',
      ci(await text(), 'Score exact') && ci(await text(), 'Favori le plus fréquent : 1:0')
      && (await page.locator('[data-tab="apercu"][aria-pressed="true"]').count()) === 1);
    await page.screenshot({ path: path.join(shots, 'truevalue-fiche-score-exact.png'), fullPage: true });
    await page.locator('[data-tab="matchs"]').first().click(); await page.waitForTimeout(2200);
    check('Fiche Score exact onglet Matchs : favori 1:0 sur les lignes',
      (await page.locator('.mrow-metric-fav b').first().innerText()).trim() === '1:0');
    await page.locator('.mrow').first().click(); await page.waitForTimeout(1800);
    check('Fiche match niveau 1 : équipes, cotes 1X2, forme non disponible, phrase clé',
      (await page.locator('h1.match-title').count()) === 1
      && (await page.locator('.odds-grid .odds-cell').count()) === 3
      && ci(await text(), 'Forme des équipes') && ci(await text(), 'Non disponible')
      && ci(await text(), 'Ce que disent les marchés'));
    const mvTab = page.locator('.detail-selector [data-tab="mouvements"]');
    if ((await mvTab.count()) > 0 && (await mvTab.getAttribute('aria-pressed')) !== 'true') {
      await mvTab.click(); await page.waitForTimeout(1200);
    }
    check('Fiche match : trajectoires détaillées groupées par marché visibles',
      ci(await text(), 'Mouvements de probabilité') && (await page.locator('svg.traj-svg').count()) > 0
      && (await page.locator('.traj-market').count()) >= 1);
  }

  // Bouton « Suivre » : ouvre la carte de personnalisation (périmètre libre combiné).
  {
    await page.goto(`${base}/#/marche/btts`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Suivre', exact: true }).first().waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'Suivre', exact: true }).first().click();
    await page.locator('.dialog').waitFor({ timeout: 5000 });
    const dialogText = await page.locator('.dialog').innerText();
    check('Dialogue personnaliser : listes configuration/marché/ligue/zone présentes',
      ci(dialogText, 'Configuration') && ci(dialogText, 'Marché') && ci(dialogText, 'Ligue') && ci(dialogText, 'Zone') && (await page.locator('.follow-select').count()) >= 4);
    // Choisir une ligue en plus du marché pré-rempli par la fiche.
    const lgSelect = page.locator('[data-follow-field="follow-lg"]');
    const lgValue = await lgSelect.locator('option').nth(1).getAttribute('value');
    if (lgValue) await lgSelect.selectOption(lgValue);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, 'tv-personnaliser-dialogue.png'), fullPage: false });
    await page.locator('[data-action="follow-save"]').click();
    await page.waitForTimeout(600);
    check('Dialogue personnaliser : suivi combiné enregistré et fermé', (await page.locator('.dialog').count()) === 0);
    await page.locator('#profile-btn').click();
    await page.getByRole('heading', { name: 'Profil' }).waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
    const profil = await text();
    check('Profil : suivi combiné visible (marché + ligue)', ci(profil, 'BTTS'));
    check('Bulle de suivi : uniquement sur la cloche, jamais sur le profil', (await page.locator('#profile-badge').count()) === 0 && (await page.locator('#alerts-badge:visible').count()) === 1 && (await page.locator('#alerts-badge').innerText()) !== '');
    check('Profil : aucun bouton d’alerte par suivi', (await page.locator('[data-action="follow-edit"][data-k]').count()) === 0 && !ci(profil, 'Alertes Telegram') && !ci(profil, 'alertes coupées') && !ci(profil, 'int. forte+'));
    check('Profil public : aucun panneau admin visible', !ci(profil, 'Administration — collecte') && !ci(profil, 'Code administrateur') && (await page.locator('#admin-passcode').count()) === 0);
    check('Profil public : aucun lien visible vers #/admin', (await page.locator('a[href="#/admin"]').count()) === 0);
    await page.evaluate(() => { window.location.hash = '#/espace?admin=1'; });
    await page.waitForTimeout(800);
    check('Ancien accès #/espace?admin=1 retiré : aucun panneau admin sur Profil', !ci(await text(), 'Administration — collecte') && (await page.locator('#admin-passcode').count()) === 0);
    await page.evaluate(() => { window.location.hash = '#/admin'; });
    await page.waitForTimeout(500);
    check('Page dédiée #/admin : formulaire administrateur présent', ci(await text(), 'Administration') && ci(await text(), 'Code administrateur') && (await page.locator('#admin-passcode').count()) === 1);
    // Statut admin illisible au chargement (429 simulé) : l'écran ne doit
    // pas basculer en « Initialiser l'accès admin » ni se figer dessus —
    // le login qui suit doit aboutir une fois le statut redevenu lisible.
    await page.route('**/api/auth/status', (route) => route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Trop de requêtes.' }) }));
    await page.evaluate(() => { window.location.hash = '#/espace'; });
    await page.waitForTimeout(400);
    await page.evaluate(() => { window.location.hash = '#/admin'; });
    await page.waitForTimeout(800);
    const degraded = await text();
    check('Admin dégradé (statut en 429) : bouton « Se connecter », aucune initialisation piégée', ci(degraded, 'Se connecter') && !ci(degraded, 'Initialiser l’accès admin'));
    await page.unroute('**/api/auth/status');
    await page.fill('#admin-passcode', 'test-admin-secret-123');
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await page.waitForTimeout(1200);
    const adminText = await text();
    check('Admin connecté : listes chargées (pas bloquées en « Chargement… »)', ci(adminText, 'Diagnostic de la collecte') && !ci(adminText, 'Chargement des codes promo') && ci(adminText, 'Aucun code promo') && ci(adminText, 'Aucune affiliation'));
    // Saisie promo « jours gratuits » : un retour au premier plan ne doit
    // plus l'effacer (route admin exclue des revalidations d'arrière-plan,
    // brouillon conservé dans l'état).
    await page.fill('#promo-admin-code', 'UIJOURS7');
    await page.selectOption('#promo-admin-type', 'free_days');
    await page.fill('#promo-admin-value', '7');
    await page.fill('#promo-admin-max', '3');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(800);
    const promoKept = await page.evaluate(() => ({
      code: document.getElementById('promo-admin-code')?.value || '',
      type: document.getElementById('promo-admin-type')?.value || '',
      value: document.getElementById('promo-admin-value')?.value || '',
      max: document.getElementById('promo-admin-max')?.value || '',
    }));
    check('Promo jours gratuits : saisie conservée après retour au premier plan', promoKept.code === 'UIJOURS7' && promoKept.type === 'free_days' && promoKept.value === '7' && promoKept.max === '3');
    // Focus pendant les re-rendus de création (busy puis finally, en place) :
    // déclencher le clic sans déplacer le focus, le curseur doit rester
    // sur le champ code restauré par id.
    await page.evaluate(() => {
      const el = document.getElementById('promo-admin-code');
      el?.focus();
      document.querySelector('button[data-action="admin-promo-create"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(1500);
    const focusAfterCreate = await page.evaluate(() => document.activeElement?.id || '');
    check('Promo : focus restauré sur le champ code après les re-rendus de création', focusAfterCreate === 'promo-admin-code');
    check('Promo jours gratuits créée : présente dans la liste', ci(await text(), 'UIJOURS7') && ci(await text(), '7 jours offerts'));
    // Doublon (409) : la saisie doit rester dans les champs pour correction.
    await page.fill('#promo-admin-code', 'UIJOURS7');
    await page.selectOption('#promo-admin-type', 'free_days');
    await page.fill('#promo-admin-value', '7');
    await page.locator('button[data-action="admin-promo-create"]').click();
    await page.waitForTimeout(1500);
    const promoAfterError = await page.evaluate(() => document.getElementById('promo-admin-code')?.value || '');
    check('Promo en erreur (doublon) : brouillon conservé dans le champ code', promoAfterError === 'UIJOURS7');
    // Verrouillage Pro transitoire au démarrage (1re lecture de statut non
    // authentifiée et lente) : la navigation suivante doit relire le statut
    // et déverrouiller, sans fermer/rouvrir l'app.
    let proStatusCalls = 0;
    await page.route('**/api/auth/status', async (route) => {
      proStatusCalls += 1;
      const payload = proStatusCalls === 1
        ? { ok: true, authenticated: false, is_admin: false, is_pro: false, payments_enabled: true, pro_price_stars: 2000, pro_plans: [{ id: 'monthly', days: 30, priceStars: 2000 }] }
        : { ok: true, authenticated: true, is_admin: false, is_pro: true, payments_enabled: true, subscription_plan: 'owner', subscription_expires_at: '2035-01-01T00:00:00.000Z', pro_price_stars: 2000, pro_plans: [{ id: 'monthly', days: 30, priceStars: 2000 }] };
      if (proStatusCalls === 1) await new Promise((r) => setTimeout(r, 2000));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
    });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3500);
    check('Accès différé transitoire : bandeau 48 h après la 1re lecture non authentifiée', ci(await text(), 'Données retardées de 48 h'));
    await page.evaluate(() => { window.location.hash = '#/espace'; });
    await page.waitForTimeout(1800);
    check('Récupération : la navigation suivante relit le statut et retire le retard', !ci(await text(), 'Données retardées de 48 h') && ci(await text(), 'Profil'));
    await page.unroute('**/api/auth/status');
    await page.evaluate(() => { window.location.hash = '#/espace'; });
    await page.waitForTimeout(500);
  }

  await page.goto(`${base}/#/matchs`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Motifs statistiquement solides' }).waitFor({ timeout: 15000 }).catch(() => {});
  check('ancienne page Matchs : alias vers l’accueil Accueil', ci(await text(), 'Motifs statistiquement solides'));

  await page.locator('#profile-btn').click();
  await page.getByRole('heading', { name: 'Profil' }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  const espace = await text();
  check('Profil : suivis et réglages réunis', (ci(espace, 'Commencer à suivre') || ci(espace, 'Prochains matchs de vos suivis')) && ci(espace, 'Apparence'));
  await page.locator('#alerts-btn').click();
  await page.getByRole('heading', { name: 'Suivis et alertes', exact: true }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  check('Alertes : panneau Telegram et suivis sur la page dédiée', ci(await text(), 'Alertes Telegram'));
  check('Alertes : bouton Modifier par suivi présent', (await page.locator('[data-action="follow-edit"][data-k]').count()) > 0);
  await page.locator('#profile-btn').click();
  await page.getByRole('heading', { name: 'Profil' }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  check('Profil : pages légales présentes', (await page.locator('a[href="/about"]').count()) >= 1 && (await page.locator('a[href="/privacy"]').count()) >= 1 && (await page.locator('a[href="/terms"]').count()) >= 1);
  check('Pied de page : aucun lien légal', (await page.locator('.legal-footer a').count()) === 0);
  check('Profil : sélecteur d’apparence en bouton (Automatique)', ci(await page.locator('[data-action="theme-dialog"]').innerText(), 'Automatique'));
  await pickOption('theme', 'dark', 500);
  check('Profil : thème sombre appliqué', (await page.locator('html').getAttribute('data-theme')) === 'dark');
  await pickOption('theme', 'auto', 500);
  await page.screenshot({ path: path.join(shots, 'truevalue-espace.png'), fullPage: true });

  await page.locator('[data-action="glossary"]').click();
  const gl = await text();
  check('Glossaire : termes expliqués', ci(gl, 'Comprendre les chiffres') && ci(gl, 'Brier'));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Dialogue fermé avec Échap', (await page.locator('#sheet-root').innerText()).trim() === '');

  // Ancienne adresse : elle doit aboutir sur l'écran Découvrir, groupé par ligue.
  await page.goto(`${base}/#/ligues`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Motifs statistiquement solides' }).waitFor({ timeout: 15000 }).catch(() => {});
  check('anciennes routes : alias vers Explorer', ci(await text(), 'Regrouper par'));

  check('aucune erreur JavaScript / console', problems.length === 0);
  console.log(`Captures : ${shots}/truevalue-*.png`);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
