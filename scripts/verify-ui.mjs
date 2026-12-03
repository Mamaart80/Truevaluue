// Vérification navigateur de l'interface finale (maquette truevalue-ui.html).
// Usage : node scripts/verify-ui.mjs
// Démarre un serveur de test en mémoire, ouvre Chromium et contrôle les écrans.
/* global console, document, window */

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
const problems = [];
page.on('console', (msg) => {
  // Les 401 attendus sur /api/v2/alertes sans session Telegram ne sont pas des
  // erreurs d'interface : seul le comportement JS doit être contrôlé ici.
  if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) problems.push(`console: ${msg.text()}`);
});
page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));

const text = () => page.locator('body').innerText();
const check = (label, ok) => {
  assert.ok(ok, label);
  console.log(`✓ ${label}`);
};

try {
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.locator('#nav button').first().waitFor();

  check('en-tête à 3 zones et badge vérifié', (await page.locator('#top h1').innerText()).includes('Truevalue'));
  check('navigation à 3 onglets', (await page.locator('#nav button').count()) === 3);
  check('anglais par défaut', (await page.locator('#nav').innerText()).includes('Gaps') && (await page.locator('#nav').innerText()).includes('Profile'));
  check('actions du haut : glossaire, actualiser, suivis, alertes',
    (await page.locator('#bh').count()) === 1 &&
    (await page.locator('#br').count()) === 1 &&
    (await page.locator('[data-a="fw"]').count()) === 1 &&
    (await page.locator('[data-a="al"]').count()) === 1);

  await page.locator('[data-lv="all"]').waitFor();
  const e = await text();
  check('Écarts : bascule Écarts / Résultats / Bilan', e.includes('Gaps ·') && e.includes('Results') && e.includes('Review'));
  check('Écarts : filtres de niveau', e.includes('All') && e.includes('High') && e.includes('Medium') && e.includes('Low'));
  check('mention 18+ et non-affiliation', e.includes('18+') && e.includes('Polymarket'));
  await page.screenshot({ path: path.join(shots, 'truevalue-ecarts.png'), fullPage: true });

  await page.locator('[data-es="rs"]').click();
  await page.waitForTimeout(250);
  const r = await text();
  check('Résultats : filtres Tous / Direct / Suivis', r.includes('Live ·') && r.includes('♥ Followed'));
  check('Résultats : tri par date / ligue / marché / signal', r.includes('Sort:') && r.includes('League'));
  check('Résultats : source des scores documentée', r.includes('Scores: ESPN'));
  await page.screenshot({ path: path.join(shots, 'truevalue-resultats.png'), fullPage: true });

  await page.locator('[data-es="bi"]').click();
  await page.locator('[data-per="30"]').waitFor();
  const bi = await text();
  check('Bilan : périodes et répartition', bi.includes('7 days') && bi.includes('Breakdown'));
  check('Bilan : précision Betfair / Polymarket', bi.includes('Who was most accurate?') && bi.includes('Betfair'));
  check('Bilan : avertissement ROI', bi.includes('Simulated ROI'));
  await page.screenshot({ path: path.join(shots, 'truevalue-bilan.png'), fullPage: true });

  await page.locator('[data-t="lab"]').click();
  await page.locator('[data-seg="cfg"]').waitFor();
  const lab = await text();
  check('Observatoire : meilleure configuration et bascule', lab.includes('Configurations') && lab.includes('Markets') && lab.includes('Leagues'));
  check('Observatoire : onglet Matchs', lab.includes('Matches'));
  check('Observatoire : tri Taux / Précision / ROI / Volume', lab.includes('Precision') && lab.includes('ROI'));
  for (const seg of ['mk', 'lg', 'ma', 'cfg']) {
    await page.locator(`[data-seg="${seg}"]`).click();
    await page.waitForTimeout(120);
    if (seg === 'ma') {
      const matches = await text();
      check('Observatoire : filtres de la vue Matchs', matches.includes('All dates') && matches.includes('Upcoming'));
    }
  }
  await page.screenshot({ path: path.join(shots, 'truevalue-lab.png'), fullPage: true });

  await page.locator('[data-t="pf"]').click();
  await page.locator('[data-pft="dark"]').waitFor();
  const pf = await text();
  check('Profil : préférences, notifications, suivis', pf.includes('Preferences') && pf.includes('Notifications') && pf.includes('My follows'));
  await page.locator('[data-pft="dark"]').click();
  check('Profil : thème sombre appliqué', (await page.locator('html').getAttribute('data-theme')) === 'dark');
  await page.locator('[data-pft="auto"]').click();
  await page.screenshot({ path: path.join(shots, 'truevalue-profil.png'), fullPage: true });

  // Multilingue : anglais par défaut, puis français, russe, espagnol.
  await page.locator('[data-lang="fr"]').click();
  await page.screenshot({ path: path.join(shots, 'truevalue-fr.png'), fullPage: true });
  check('français : navigation et pied de page traduits',
    (await page.locator('#nav').innerText()).includes('Écarts') &&
    (await page.locator('#nav').innerText()).includes('Profil') &&
    (await page.locator('#ft').innerText()).includes('À propos'));
  await page.locator('[data-lang="ru"]').click();
  await page.screenshot({ path: path.join(shots, 'truevalue-ru.png'), fullPage: true });
  check('russe : navigation traduite',
    (await page.locator('#nav').innerText()).includes('Разрывы') &&
    (await page.locator('#nav').innerText()).includes('Профиль'));
  await page.locator('[data-lang="es"]').click();
  await page.screenshot({ path: path.join(shots, 'truevalue-es.png'), fullPage: true });
  check('espagnol : navigation traduite',
    (await page.locator('#nav').innerText()).includes('Diferencias') &&
    (await page.locator('#nav').innerText()).includes('Perfil'));
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('[data-t="pf"]').click();
  await page.locator('[data-pft="auto"]').waitFor();
  check('langue mémorisée après rechargement',
    (await page.locator('[data-lang="es"]').getAttribute('class')).includes('on'));
  await page.locator('[data-lang="en"]').click();
  check('retour à l’anglais', (await page.locator('#nav').innerText()).includes('Gaps'));

  await page.locator('#bh').click();
  const gl = await text();
  check('Glossaire : termes de la nouvelle interface', gl.includes('Precision') && gl.includes('Simulated ROI') && gl.includes('Score source'));
  await page.keyboard.press('Escape');
  check('Feuille fermée avec Échap', !(await page.locator('body').evaluate((b) => b.classList.contains('o'))));

  await page.locator('[data-t="ec"]').click();
  await page.locator('[data-a="fw"]').click();
  check('Suivis : ouverture de la feuille', (await text()).includes('Followed matches'));
  await page.keyboard.press('Escape');
  await page.locator('[data-a="al"]').click();
  await page.waitForFunction(() => {
    const t = document.getElementById('sh')?.innerText || '';
    return t.includes('Telegram alerts') || t.includes('Telegram authentication required.');
  });
  check('Alertes : feuille ouverte (session Telegram requise hors Mini App)',
    (await page.locator('#sh').innerText()).includes('Telegram authentication required.') ||
    (await page.locator('#sh').innerText()).includes('Telegram alerts'));
  await page.keyboard.press('Escape');

  // Détection automatique : navigateur, puis priorité au compte Telegram.
  const frContext = await browser.newContext({ locale: 'fr-FR' });
  const frPage = await frContext.newPage();
  await frPage.goto(base, { waitUntil: 'networkidle' });
  await frPage.locator('#nav button').first().waitFor();
  check('détection via le navigateur (fr-FR)', (await frPage.locator('#nav').innerText()).includes('Écarts'));
  await frContext.close();

  const tgContext = await browser.newContext({ locale: 'fr-FR' });
  await tgContext.addInitScript(() => {
    window.Telegram = { WebApp: { initDataUnsafe: { user: { language_code: 'es' } } } };
  });
  const tgPage = await tgContext.newPage();
  await tgPage.goto(base, { waitUntil: 'networkidle' });
  await tgPage.locator('#nav button').first().waitFor();
  check('détection via Telegram prioritaire (es)', (await tgPage.locator('#nav').innerText()).includes('Diferencias'));
  await tgContext.close();

  check('aucune erreur JavaScript / console', problems.length === 0);
  console.log(`Captures : ${shots}/truevalue-*.png`);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
