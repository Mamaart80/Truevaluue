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

  check('marque Truevalue visible', (await page.locator('.brand').innerText()).includes('Truevalue'));
  check('navigation à 3 écrans seulement', (await page.locator('#nav a').count()) === 3);
  const navText = await page.locator('#nav').innerText();
  check('navigation Observatoire / Explorer / Profil', navText.includes('Observatoire') && navText.includes('Explorer') && navText.includes('Profil'));

  const home = await text();
  check('accueil : héros ou état vide explicite', home.includes('Meilleure configuration') || home.includes('Aucun élément pour le moment'));
  check('accueil : pas de doublon explorateur sur l’accueil', !home.includes('Regrouper par'));
  check('accueil : segments et motifs', home.includes('Motifs statistiquement solides') && home.includes('Marchés') && home.includes('Matchs'));
  check('mention 18+ et aucun gain garanti', home.includes('18+') && home.includes('Aucun gain garanti'));
  await page.screenshot({ path: path.join(shots, 'truevalue-decouvrir.png'), fullPage: true });

  await navTo('#/explorer', 'Explorer');
  const expText = await text();
  check('Explorer : regroupements croisés', expText.includes('Filtres') && (await page.locator('#exp-filters .chip').count()) > 0);
  await page.screenshot({ path: path.join(shots, 'truevalue-explorer.png'), fullPage: true });

  await page.goto(`${base}/#/matchs`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Motifs statistiquement solides' }).waitFor({ timeout: 15000 }).catch(() => {});
  check('ancienne page Matchs : alias vers l’accueil Observatoire', (await text()).includes('Motifs statistiquement solides'));

  await navTo('#/espace', 'Profil');
  const espace = await text();
  check('Profil : suivis et réglages réunis', espace.includes('Commencer à suivre') && espace.includes('Alertes Telegram') && espace.includes('Apparence'));
  await page.locator('[data-action="theme"][data-value="dark"]').waitFor();
  await page.locator('[data-action="theme"][data-value="dark"]').click();
  check('Profil : thème sombre appliqué', (await page.locator('html').getAttribute('data-theme')) === 'dark');
  await page.locator('[data-action="theme"][data-value="auto"]').click();
  await page.screenshot({ path: path.join(shots, 'truevalue-espace.png'), fullPage: true });

  await page.locator('[data-action="glossary"]').click();
  const gl = await text();
  check('Glossaire : termes expliqués', gl.includes('Comprendre les chiffres') && gl.includes('Brier'));
  await page.keyboard.press('Escape');
  check('Dialogue fermé avec Échap', (await page.locator('#sheet-root').innerText()).trim() === '');

  // Ancienne adresse : elle doit aboutir sur l'écran Découvrir, groupé par ligue.
  await page.goto(`${base}/#/ligues`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Motifs statistiquement solides' }).waitFor({ timeout: 15000 }).catch(() => {});
  check('anciennes routes : alias vers Explorer', (await text()).includes('Filtres'));

  check('aucune erreur JavaScript / console', problems.length === 0);
  console.log(`Captures : ${shots}/truevalue-*.png`);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
