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

test('Phase 4 : vocabulaire corrigé et appels v2 réels dans le code source', () => {
  const files = [
    'site/index.html', 'site/app.js', 'site/modules/api.js', 'site/modules/state.js',
    'site/modules/views/ecarts.js', 'site/modules/views/matchs.js',
    'site/modules/views/bilan.js',
    'site/modules/ui/format.js', 'site/modules/ui/sheet.js', 'site/modules/ui/toast.js',
    'site/style.css',
  ];
  const all = files.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
  assert.ok(!all.includes('Données d’exemple'));
  assert.ok(!all.includes('Mouvements 24 h'));
  assert.ok(!all.includes('Mouvement 24 h'));
  assert.ok(!all.includes('score de confiance'));
  assert.ok(!all.includes('Confiance élevée'));
  assert.ok(all.includes('/api/v2'));
  assert.ok(all.includes('data-share'));
  assert.ok(all.includes('gap') === false || all.includes('historique_ecart'));
  const ecarts = fs.readFileSync(path.join(ROOT, 'site/modules/views/ecarts.js'), 'utf8');
  assert.ok(ecarts.includes('Mouvement Betfair depuis l’ouverture'));
  assert.ok(ecarts.includes('histogramme') === false);
  const api = fs.readFileSync(path.join(ROOT, 'site/modules/api.js'), 'utf8');
  assert.ok(api.includes("request('/alertes'"));
  for (const view of ['ecarts', 'matchs', 'bilan']) {
    const src = fs.readFileSync(path.join(ROOT, `site/modules/views/${view}.js`), 'utf8');
    assert.ok(src.includes('sourceBanner'), `${view} n'affiche pas l'état des sources`);
  }
  // L'ancien Laboratoire est supprimé ; seul le Lab v2 reste disponible.
  for (const file of ['site/modules/views/laboratoire.js', 'site/modules/views/configuration.js']) {
    assert.equal(fs.existsSync(path.join(ROOT, file)), false, `${file} encore présent`);
  }
  assert.ok(!all.includes('data-lab'));
  assert.ok(!all.includes('/api/v2/laboratoire'));
});

test('Lab v2 : navigation interactive entre les vues et fiches détail', () => {
  const view = fs.readFileSync(path.join(ROOT, 'site/modules/views/labV2.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'site/app.js'), 'utf8');
  const api = fs.readFileSync(path.join(ROOT, 'site/modules/api.js'), 'utf8');
  const stateSrc = fs.readFileSync(path.join(ROOT, 'site/modules/state.js'), 'utf8');
  for (const marker of ['data-lv2-market', 'data-lv2-detail', 'data-lv2-code', 'data-lv2-remove', 'data-lab-query', 'openLabDetail']) {
    assert.ok(view.includes(marker), `${marker} absent du Lab v2`);
  }
  for (const marker of ['lv2Market', 'lv2Detail', 'lv2Code', 'lv2Remove', 'labQuery', 'refreshLabList']) {
    assert.ok(app.includes(marker), `${marker} non géré par l’application`);
  }
  assert.ok(view.includes('id="lv2-list"'));
  // Onglet « Matchs » : filtres, chargement et clé de fiche détail stable.
  for (const marker of ['data-lab-match-filter', "['matchs', 'Matchs']", 'matchs: () => matchs(d)', 'fixtureId}|${row.date}']) {
    assert.ok(view.includes(marker), `${marker} absent de la vue Matchs`);
  }
  for (const marker of ['labMatchTri', 'labMatches', 'labMatchFilter']) {
    assert.ok(app.includes(marker), `${marker} non géré par l’application`);
  }
  for (const marker of ['labMatchTri', 'labMatchDate', 'labMatchLeague']) {
    assert.ok(stateSrc.includes(marker), `${marker} absent de l’état`);
  }
  assert.ok(api.includes('labMatches'), 'labMatches absent du client API');
});
