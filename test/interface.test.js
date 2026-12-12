import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server.js';
import { CalibrationStore } from '../src/calibration.js';

const ROOT = path.resolve(import.meta.dirname || path.dirname(new URL(import.meta.url).pathname), '..');

function makeApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-ui-'));
  const cfg = {
    port: 0,
    adminPasscode: 'test-admin-secret-123',
    paymentsEnabled: 0,
    telegramWebhookSecret: 'secret',
    historiqueEnabled: false,
  };
  const calibration = new CalibrationStore(path.join(dir, 'observations.json'));
  return {
    dir,
    app: createApp({ cfg, calibration }),
  };
}

async function withServer(fn) {
  const { app, dir } = makeApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Nouvelle interface : servie sans données d’exemple, Observatoire uniquement', async () => {
  await withServer(async (base) => {
    const html = await fetch(`${base}/`).then((r) => r.text());
    assert.ok(html.includes('Observatoire'));
    assert.ok(html.includes('18+'));
    assert.ok(!html.includes('Données d’exemple'));
    assert.ok(!html.includes('Betfair') && !html.includes('Polymarket'));
    assert.ok(html.includes('aria-label'));
    assert.ok(html.includes('viewport-fit=cover'));

    for (const p of ['/app.js', '/style.css', '/lang-init.js', '/modules/api.js', '/modules/core.js', '/modules/state.js', '/modules/ui.js', '/modules/views.js', '/modules/i18n.js']) {
      const r = await fetch(`${base}${p}`);
      assert.equal(r.status, 200, `${p} introuvable`);
    }

    // Ancienne interface Écarts : modules et routes supprimés.
    for (const p of ['/modules/views/ecarts.js', '/modules/data.js', '/modules/follows.js']) {
      assert.equal((await fetch(`${base}${p}`)).status, 404, `${p} encore servi`);
    }
    for (const p of ['/api/v2/ecarts', '/api/v2/bilan', '/api/v2/resultats', '/api/v2/matchs', '/api/v2/sources/status']) {
      const res = await fetch(`${base}${p}`);
      assert.equal(res.status, 410, `${p} doit répondre 410 (fonctionnalité abandonnée)`);
      assert.match(res.headers.get('link') || '', /successor-version/, `${p} sans en-tête successeur`);
    }

    const traversal = await fetch(`${base}/modules/..%2F..%2Fserver.js`);
    assert.ok([400, 404].includes(traversal.status));
  });
});

test('Nouvelle interface : navigation par routes et aucun appel Écarts', () => {
  const files = [
    'site/index.html', 'site/app.js', 'site/style.css',
    'site/modules/api.js', 'site/modules/core.js', 'site/modules/state.js',
    'site/modules/ui.js', 'site/modules/views.js', 'site/modules/i18n.js',
  ];
  const all = files.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
  for (const marker of ['#/explorer', '#/espace', 'Regrouper par', 'Accueil', 'Meilleurs résultats', 'Profil', 'href="/about"', 'href="/terms"']) {
    assert.ok(all.includes(marker), `${marker} absent de la nouvelle interface`);
  }
  for (const banned of ['/api/v2/ecarts', 'Betfair', 'Polymarket', 'Flashscore', 'flashscore', 'data-es=', 'Données d’exemple']) {
    assert.ok(!all.includes(banned), `${banned} encore présent dans l’interface`);
  }
  assert.ok(all.includes('/api/observatoire'), 'l’Observatoire reste la source de données');
  assert.ok(all.includes('dataset.tab'), 'les onglets de fiche doivent lire data-tab (bug corrigé : clics sans effet)');
  for (const gone of [
    'site/modules/views/ecarts.js', 'site/modules/views/resultats.js', 'site/modules/views/profil.js',
    'site/modules/data.js', 'site/modules/follows.js',
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT, gone)), false, `${gone} encore présent`);
  }
});

test('Mini App : en-têtes privés, pages légales et fichiers de découverte', async () => {
  await withServer(async (base) => {
    const home = await fetch(`${base}/`);
    const html = await home.text();
    assert.equal(home.status, 200);
    assert.match(home.headers.get('x-robots-tag') || '', /noindex/);
    const csp = home.headers.get('content-security-policy') || '';
    assert.match(csp, /frame-ancestors/);
    assert.match(csp, /script-src 'self' https:\/\/telegram\.org/, 'SDK Telegram doit rester chargeable');
    assert.match(html, /<link rel="stylesheet" href="\/style\.css\?v=[^"]*">/, 'CSS synchrone : pas d’attribut onload bloqué par la CSP');
    assert.ok(!html.includes('onload='), 'aucun gestionnaire inline (bloqué par script-src)');
    assert.match(html, /<link rel="canonical" href="https:\/\/truevalue\.ratdepromo80\.workers\.dev\/"/);
    assert.match(html, /rel="icon"/);
    assert.ok(!html.includes('href="/about"') && !html.includes('href="/terms"'), 'les pages légales sont dans Profil, pas dans le pied de page de l’accueil');

    for (const slug of ['about', 'contact', 'privacy', 'terms']) {
      const res = await fetch(`${base}/${slug}`);
      assert.equal(res.status, 200, `${slug} introuvable`);
      assert.match(res.headers.get('x-robots-tag') || '', /noindex/);
      const body = await res.text();
      assert.ok(body.includes('<!doctype html>'));
      assert.ok(body.includes('18+'));
      assert.ok(!/Betfair|Polymarket/.test(body), `${slug} mentionne encore les anciennes sources`);
      assert.match(body, /<link rel="canonical" href="https:\/\/truevalue\.ratdepromo80\.workers\.dev\//);
    }

    const contact = await fetch(`${base}/contact`).then((r) => r.text());
    assert.ok(contact.includes('https://t.me/truvaluebot'));

    for (const [url, expected] of [
      ['/.well-known/security.txt', /Contact: https:\/\/t\.me\/truvaluebot/],
      ['/llms.txt', /Mini App Telegram/],
      ['/favicon.svg', /<svg/],
      ['/og-image.svg', /<svg/],
      ['/og-image.png', null],
      ['/AGENTS.md', /Truevalue/],
    ]) {
      const res = await fetch(`${base}${url}`);
      assert.equal(res.status, 200, `${url} introuvable`);
      if (expected) assert.match(await res.text(), expected);
      else assert.equal(res.headers.get('content-type') || '', 'image/png');
    }
  });
});

test('legacy supprimé : /legacy et ses modules répondent 404, le dossier a disparu', async () => {
  await withServer(async (base) => {
    for (const p of ['/legacy', '/legacy/', '/legacy/app.js', '/legacy/style.css', '/legacy/modules/state.js']) {
      assert.equal((await fetch(`${base}${p}`)).status, 404, `${p} encore servi`);
    }
    assert.equal(fs.existsSync(path.join(ROOT, 'site-legacy')), false, 'site-legacy/ encore présent');
  });
});
