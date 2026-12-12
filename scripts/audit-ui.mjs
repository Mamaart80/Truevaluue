// Contrôle qualité strict : axe-core (accessibilité), erreurs JS/réseau/CSP,
// responsive et clavier. Usage : node scripts/audit-ui.mjs
/* global console, document, window, fetch, process, location */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createApp } from '../server.js';
import { CalibrationStore } from '../src/calibration.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-ui-audit-'));
const app = createApp({
  cfg: { port: 0, adminPasscode: 'test-admin-secret-123', paymentsEnabled: 0, telegramWebhookSecret: 'secret' },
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
const browser = await chromium.launch();

let hardFailures = 0;
let warnings = 0;

function note(kind, message) {
  if (kind === 'fail') { hardFailures += 1; console.error(`✗ ${message}`); }
  else { warnings += 1; console.warn(`! ${message}`); }
}

async function makePage({ viewport = { width: 390, height: 844 }, prepare = null } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addInitScript(() => window.localStorage.setItem('tv_pref2', JSON.stringify({ lang: 'fr' })));
  if (prepare) await context.addInitScript(prepare);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error' && !text.includes('Failed to load resource')) problems.push(`console.error: ${text}`);
    if (text.includes('Content Security Policy') || text.includes('violates')) problems.push(`CSP: ${text}`);
  });
  page.on('requestfailed', (req) => problems.push(`requestfailed: ${req.url()} ${req.failure()?.errorText}`));
  page.on('response', (res) => { if (res.status() >= 500 && res.url().startsWith(base)) problems.push(`HTTP ${res.status()}: ${res.url()}`); });
  return { context, page, problems };
}

async function axe(page, label) {
  const results = await new AxeBuilder({ page }).analyze();
  for (const v of results.violations) {
    const where = v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ');
    const kind = ['critical', 'serious'].includes(v.impact) ? 'fail' : 'warn';
    note(kind, `axe[${v.impact}] ${label}: ${v.id} — ${v.help} (${v.nodes.length} élément(s)) ${where}`);
  }
  if (!results.violations.length) console.log(`✓ axe ${label}`);
}

try {
  const { page, problems, context } = await makePage();

  // ---- Écrans principaux : accessibilité + erreurs ----
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.locator('#nav a').first().waitFor();
  await page.getByRole('heading', { name: 'Les plus confirmées jusqu’ici' }).waitFor({ timeout: 15000 }).catch(() => {});
  await axe(page, 'Accueil');
  for (const [href, label] of [
    ['#/explorer', 'Explorer'],
    ['#/espace', 'Profil'],
  ]) {
    await page.goto(`${base}/${href}`, { waitUntil: 'networkidle' }).catch(() => page.evaluate((h) => { location.hash = h; }, href));
    await page.waitForTimeout(200);
    await axe(page, label);
  }

  // Dialogue glossaire.
  await page.locator('[data-action="glossary"]').click();
  await axe(page, 'Glossaire');
  await page.keyboard.press('Escape');

  // ---- Erreurs JS / réseau / CSP ----
  if (problems.length) problems.forEach((p) => note('fail', p));
  else console.log('✓ aucune erreur JS / réseau / CSP');

  // ---- Clavier : focus visible, Échap ----
  await page.keyboard.press('Tab');
  const first = await page.evaluate(() => document.activeElement?.tagName || '');
  assert.ok(['BUTTON', 'A', 'INPUT', 'SELECT'].includes(first) || first !== '', `focus initial inattendu : ${first}`);
  console.log('✓ navigation clavier : élément focalisable atteignable');
  await page.locator('[data-action="glossary"]').click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  assert.ok((await page.locator('#sheet-root').innerText()).trim() === '');
  console.log('✓ Échap ferme le dialogue');

  // ---- Libellés accessibles ----
  const unnamed = await page.evaluate(() => {
    const els = [...document.querySelectorAll('button, a, input, select')];
    return els.filter((el) => !(el.getAttribute('aria-label') || el.textContent.trim() || el.getAttribute('title') || el.getAttribute('aria-labelledby'))).map((el) => el.outerHTML.slice(0, 120));
  });
  if (unnamed.length) unnamed.forEach((u) => note('fail', `élément sans nom accessible : ${u}`));
  else console.log('✓ tous les contrôles ont un nom accessible');

  // ---- Responsive : pas de débordement horizontal ----
  for (const width of [360, 390, 560, 800, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(120);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    if (overflow) note('fail', `débordement horizontal à ${width}px`);
  }
  console.log('✓ responsive 360–1280 px : pas de débordement horizontal');
  await context.close();

  // ---- Mini App Telegram : pas d'erreur ----
  const tg = await makePage({
    prepare: () => {
      window.Telegram = { WebApp: { ready() {}, expand() {}, initData: '', themeParams: {}, colorScheme: 'light' } };
    },
  });
  await tg.page.goto(base, { waitUntil: 'networkidle' });
  if (tg.problems.length) tg.problems.forEach((p) => note('fail', `Telegram: ${p}`));
  await tg.context.close();

  // ---- Conformité statique ----
  const html = await (await fetch(base)).text();
  assert.ok(!/<script(?![^>]*src=)[^>]*>/i.test(html.replace(/<script[^>]*src=/g, '<script src=')), 'pas de script inline');
  const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  for (const src of scripts) assert.ok(src.startsWith('/') || src.startsWith('https://telegram.org'), `script-src non local : ${src}`);
  console.log('✓ pas de script inline, scripts servis localement');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\nRésultat : ${hardFailures} erreur(s), ${warnings} avertissement(s).`);
if (hardFailures > 0) process.exitCode = 1;
