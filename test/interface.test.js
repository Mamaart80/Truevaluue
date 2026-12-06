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
    app: createApp({
    cfg,
    calibration,
    scraper: { fetch: async () => ({ rows: [], error: null, ageSeconds: 0 }), cached: () => null },
    polymarket: { quote: async () => null, cache: new Map() },
    espn: { many: async () => ({ events: [] }) },
    sportscore: { many: async () => ({ events: [] }) },
    }),
  };
}

test('Phase 4 : la nouvelle interface est servie sans données d’exemple', async () => {
  const { app, dir } = makeApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const html = await fetch(`${base}/`).then((r) => r.text());
    assert.ok(html.includes('Analyse statistique'));
    assert.ok(html.includes('18+'));
    assert.ok(!html.includes('Données d’exemple'));
    assert.ok(html.includes('aria-label'));
    assert.ok(html.includes('viewport-fit=cover'));

    for (const p of ['/app.js', '/style.css', '/modules/api.js', '/modules/state.js', '/modules/views/ecarts.js', '/modules/ui/toast.js', '/modules/ui/sheet.js']) {
      const r = await fetch(`${base}${p}`);
      assert.equal(r.status, 200, `${p} introuvable`);
    }
    const traversal = await fetch(`${base}/modules/views/..%2F..%2Fserver.js`);
    assert.ok([400, 404].includes(traversal.status));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Mini App : en-têtes privés, pages légales et fichiers de découverte', async () => {
  const { app, dir } = makeApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const home = await fetch(`${base}/`);
    const html = await home.text();
    assert.equal(home.status, 200);
    assert.match(home.headers.get('x-robots-tag') || '', /noindex/);
    const csp = home.headers.get('content-security-policy') || '';
    assert.match(csp, /frame-ancestors/);
    assert.match(csp, /script-src 'self' https:\/\/telegram\.org/, 'SDK Telegram doit rester chargeable');
    assert.match(html, /<link rel="stylesheet" href="\/style\.css">/, 'CSS synchrone : pas d’attribut onload bloqué par la CSP');
    assert.ok(!html.includes('onload='), 'aucun gestionnaire inline (bloqué par script-src)');
    assert.match(html, /<meta name="description" content="[^"]{120,160}"/);
    assert.match(html, /<link rel="canonical" href="https:\/\/truevalue-zsw1\.onrender\.com\/"/);
    assert.match(html, /rel="icon"/);
    assert.match(html, /href="\/about"/);
    assert.match(html, /href="\/contact"/);

    for (const slug of ['about', 'contact', 'privacy', 'terms']) {
      const res = await fetch(`${base}/${slug}`);
      assert.equal(res.status, 200, `${slug} introuvable`);
      assert.match(res.headers.get('x-robots-tag') || '', /noindex/);
      const body = await res.text();
      assert.ok(body.includes('<!doctype html>'));
      assert.ok(body.includes('18+'));
      assert.match(body, /<link rel="canonical" href="https:\/\/truevalue-zsw1\.onrender\.com\//);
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
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 4 : /legacy est protégé par ADMIN_PASSCODE', async () => {
  const { app, dir } = makeApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const denied = await fetch(`${base}/legacy`);
    assert.equal(denied.status, 401);
    assert.ok(denied.headers.get('www-authenticate')?.includes('Basic'));

    const basic = `Basic ${Buffer.from('admin:test-admin-secret-123').toString('base64')}`;
    const allowed = await fetch(`${base}/legacy`, { headers: { Authorization: basic } });
    assert.equal(allowed.status, 200);
    const html = await allowed.text();
    assert.ok(html.includes('/legacy/app.js'));
    assert.ok(html.includes('/legacy/style.css'));

    const js = await fetch(`${base}/legacy/modules/state.js`, { headers: { Authorization: basic } });
    assert.equal(js.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Interface finale : vocabulaire corrigé et appels v2 réels dans le code source', () => {
  const files = [
    'site/index.html', 'site/app.js', 'site/modules/api.js', 'site/modules/state.js',
    'site/modules/data.js', 'site/modules/follows.js',
    'site/modules/views/ecarts.js', 'site/modules/views/resultats.js',
    'site/modules/views/observatoire.js', 'site/modules/views/profil.js',
    'site/modules/ui/format.js', 'site/modules/ui/metrics.js',
    'site/modules/ui/sheet.js', 'site/modules/ui/toast.js',
    'site/style.css',
  ];
  const all = files.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
  assert.ok(!all.includes('Données d’exemple'));
  assert.ok(!all.includes('Mouvements 24 h'));
  assert.ok(!all.includes('Mouvement 24 h'));
  assert.ok(!all.includes('score de confiance'));
  assert.ok(!all.includes('Confiance élevée'));
  assert.ok(all.includes('/api/v2'));
  // Le partage Telegram a été supprimé (changelog, entrée 011).
  assert.ok(!all.includes('data-share'));
  assert.ok(!all.includes('shareMatch'));
  const ecarts = fs.readFileSync(path.join(ROOT, 'site/modules/views/ecarts.js'), 'utf8');
  assert.ok(ecarts.includes('sourceBanner'));
  assert.ok(!ecarts.includes('histogramme'));
  const api = fs.readFileSync(path.join(ROOT, 'site/modules/api.js'), 'utf8');
  assert.ok(api.includes("request('/alertes'"));
  assert.ok(api.includes('resultats'));
  // Fusion Écarts + Bilan + Résultats dans un seul onglet.
  for (const marker of ['data-es="rs"', 'data-es="bi"', 'data-per', 'data-lv']) {
    assert.ok(ecarts.includes(marker), `${marker} absent de l'onglet Écarts`);
  }
  // L'ancien Laboratoire et les anciennes vues Matchs/Bilan sont supprimés.
  for (const file of ['site/modules/views/laboratoire.js', 'site/modules/views/configuration.js', 'site/modules/views/matchs.js', 'site/modules/views/bilan.js']) {
    assert.equal(fs.existsSync(path.join(ROOT, file)), false, `${file} encore présent`);
  }
  assert.ok(!all.includes('data-lab'));
  assert.ok(!all.includes('/api/v2/laboratoire'));
});

test('Interface finale : navigation Lab, résultats, suivis et profil', () => {
  const view = fs.readFileSync(path.join(ROOT, 'site/modules/views/observatoire.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'site/app.js'), 'utf8');
  const stateSrc = fs.readFileSync(path.join(ROOT, 'site/modules/state.js'), 'utf8');
  const resultats = fs.readFileSync(path.join(ROOT, 'site/modules/views/resultats.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'site/index.html'), 'utf8');

  for (const marker of ['data-seg="cfg"', 'data-cfg', 'data-mk', 'data-lg', 'data-cst', 'cfgSheet', 'mkSheet', 'lgSheet']) {
    assert.ok(view.includes(marker), `${marker} absent du Lab v2`);
  }
  for (const marker of ['cfgSheet', 'mkSheet', 'lgSheet', 'renderObservatoire', 'd.cfg']) {
    assert.ok(app.includes(marker), `${marker} non géré par l’application`);
  }
  for (const marker of ['eseg', 'lseg', 'fw', 'mf', 'pf']) {
    assert.ok(stateSrc.includes(marker), `${marker} absent de l’état`);
  }
  for (const marker of ['data-rf', 'data-rg', 'Scores : ESPN']) {
    assert.ok(resultats.includes(marker), `${marker} absent de la vue Résultats`);
  }
  for (const marker of ['id="top"', 'id="nav"', 'id="fcard"', 'data-a="fw"', 'data-a="al"']) {
    assert.ok(html.includes(marker), `${marker} absent de la coquille HTML`);
  }
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(server.includes("app.get('/api/v2/resultats'"));
});
