// Vérification navigateur de l'interface simplifiée (3 écrans).
// Usage : node scripts/verify-ui.mjs
// Démarre un serveur de test en mémoire, ouvre Chromium et contrôle les écrans.
/* global console, window */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { createApp } from '../server.js';
import { CalibrationStore } from '../src/calibration.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-ui-verify-'));
const cfg = {
  port: 0,
  adminPasscode: 'test-admin-secret-123',
  paymentsEnabled: 0,
  telegramWebhookSecret: 'secret',
};
const app = createApp({
  cfg,
  calibration: new CalibrationStore(path.join(dir, 'observations.json')),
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

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
// Vérification en français : langue par défaut (navigateur) forcée via les préférences.
await page.addInitScript(() => window.localStorage.setItem('tv_pref2', JSON.stringify({ lang: 'fr' })));
const problems = [];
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

try {
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.locator('#nav a').first().waitFor();
  await page.getByRole('heading', { name: 'Motifs statistiquement solides' }).waitFor({ timeout: 15000 });

  check('marque Truevalue visible', ci(await page.locator('.brand').innerText(), 'Truevalue'));
  check('navigation à 2 onglets seulement', (await page.locator('#nav a').count()) === 2);
  check('icône Profil en haut à droite', (await page.locator('#profile-btn').count()) === 1 && await page.locator('#profile-btn').getAttribute('href') === '#/espace');
  const navText = await page.locator('#nav').innerText();
  check('navigation Accueil / Explorer', ci(navText, 'Accueil') && ci(navText, 'Explorer') && !ci(navText, 'Profil') && !ci(navText, 'Observatoire'));

  const home = await text();
  check('accueil : héros ou état vide explicite', ci(home, 'Meilleure configuration') || ci(home, 'Aucun élément pour le moment'));
  check('accueil : pas de doublon explorateur sur l’accueil', !ci(home, 'Regrouper par'));
  check('accueil : motifs sans segments doublon', ci(home, 'Motifs statistiquement solides') && !ci(home, 'Explorer les preuves') && (await page.locator('#home-list').count()) === 0);
  check('accueil : meilleurs résultats', ci(home, 'Meilleurs résultats'));
  check('accueil : prochains matchs des meilleurs résultats', ci(home, 'Prochains matchs des meilleurs résultats'));
  check('mention 18+ et aucun gain garanti', ci(home, '18+') && ci(home, 'Aucun gain garanti'));
  await page.screenshot({ path: path.join(shots, 'truevalue-decouvrir.png'), fullPage: true });

  await navTo('#/explorer', 'Explorer');
  const expText = await text();
  check('Explorer : filtre déroulé par défaut', ci(expText, 'Regrouper par') && ci(expText, 'Trier par') && ci(expText, 'Échantillon minimum') && (await page.locator('.fcell').count()) >= 10 && (await page.locator('[data-action="exp-toggle"]').getAttribute('aria-expanded')) === 'true');
  await page.locator('.exp-summary-toggle').click(); await page.waitForTimeout(400);
  check('Filtre enroulé : corps caché, résumé toujours visible', (await page.locator('#exp-body:visible').count()) === 0 && ci(await text(), 'Configuration') && (await page.locator('.fcell:visible').count()) === 0);
  await page.locator('.exp-summary-toggle').click(); await page.waitForTimeout(400);
  check('Filtre déroulé : le corps revient', (await page.locator('#exp-body:visible').count()) === 1 && (await page.locator('.fcell:visible').count()) >= 10);
  // interactions du nouveau filtre : tri ROI puis reset
  await page.locator('[data-action="exp-sort"][data-value="roi"]').click(); await page.waitForTimeout(400);
  check('Filtre : tri ROI appliqué et résumé visible', ci(await text(), 'tri ROI') && (await page.locator('.exp-reset').count()) === 1);
  await page.locator('.exp-reset').click(); await page.waitForTimeout(400);
  check('Filtre : réinitialiser revient au défaut', ci(await text(), '≥20 joués'));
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

  await page.goto(`${base}/#/matchs`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Motifs statistiquement solides' }).waitFor({ timeout: 15000 }).catch(() => {});
  check('ancienne page Matchs : alias vers l’accueil Accueil', ci(await text(), 'Motifs statistiquement solides'));

  await page.locator('#profile-btn').click();
  await page.getByRole('heading', { name: 'Profil' }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  const espace = await text();
  check('Profil : suivis et réglages réunis', ci(espace, 'Commencer à suivre') && ci(espace, 'Alertes Telegram') && ci(espace, 'Apparence'));
  check('Profil : pages légales présentes', (await page.locator('a[href="/about"]').count()) >= 1 && (await page.locator('a[href="/privacy"]').count()) >= 1 && (await page.locator('a[href="/terms"]').count()) >= 1);
  check('Pied de page : aucun lien légal', (await page.locator('.legal-footer a').count()) === 0);
  await page.locator('[data-action="theme"][data-value="dark"]').waitFor();
  await page.locator('[data-action="theme"][data-value="dark"]').click();
  check('Profil : thème sombre appliqué', (await page.locator('html').getAttribute('data-theme')) === 'dark');
  await page.locator('[data-action="theme"][data-value="auto"]').click();
  await page.screenshot({ path: path.join(shots, 'truevalue-espace.png'), fullPage: true });

  await page.locator('[data-action="glossary"]').click();
  const gl = await text();
  check('Glossaire : termes expliqués', ci(gl, 'Comprendre les chiffres') && ci(gl, 'Brier'));
  await page.keyboard.press('Escape');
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
