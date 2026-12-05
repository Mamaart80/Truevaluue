/**
 * Probe réseau OddsPortal — exploration uniquement (aucune écriture dans le
 * dépôt Truevaluue). Capture les appels XHR/fetch d'une page de match et des
 * onglets de marchés, puis sauvegarde les réponses dans artifacts/.
 *
 * Usage :
 *   node probe/network-probe.mjs --url 'https://www.oddsportal.com/football/h2h/.../.../#ID'
 *   node probe/network-probe.mjs --url ... --dump artifacts/probe-match
 */
/* global console */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'https://www.oddsportal.com/football/h2h/southampton-WdKOwxDM/arsenal-hA1Zm19f/#hnqjYTeK' },
    dump: { type: 'string', default: 'artifacts/probe-match' },
    wait: { type: 'string', default: '7000' },
  },
});

const dumpDir = path.resolve(args.dump);
await mkdir(dumpDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  locale: 'en-GB',
  userAgent:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();

const seen = [];
const failures = [];
page.on('response', async (response) => {
  const request = response.request();
  const type = request.resourceType();
  const url = response.url();
  if (response.status() >= 400) {
    failures.push({ status: response.status(), type, url });
    console.log(`[${response.status()}] ${type} ${url.slice(0, 220)}`);
  }
  if (!['xhr', 'fetch'].includes(type)) return;
  const entry = { type, method: request.method(), status: response.status(), url, body: null };
  try {
    const text = await response.text();
    entry.body = text.slice(0, 400_000);
  } catch (error) {
    entry.body = `<lecture impossible: ${error.message}>`;
  }
  seen.push(entry);
  console.log(`[${type}] ${entry.status} ${request.method()} ${url.slice(0, 220)}`);
});

page.on('console', (msg) => {
  if (msg.type() === 'error') console.log(`[console.error] ${msg.text().slice(0, 200)}`);
});

try {
  const response = await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  console.log(`document: HTTP ${response?.status()} final=${page.url()}`);
  await page.waitForTimeout(Number(args.wait));
  // Déclenche le chargement des tableaux de cotes si besoin : onglets visibles.
  const tabTexts = await page.locator('text=/^(1X2|Over\\/Under|Both teams to score|HT\\/FT)$/i').allTextContents();
  console.log(`onglets détectés: ${JSON.stringify([...new Set(tabTexts)].slice(0, 20))}`);
  await page.mouse.wheel(0, 2500);
  await page.waitForTimeout(Number(args.wait));
  const bodyText = (await page.locator('body').innerText()).slice(0, 3000);
  console.log(`--- body (3000 chars) ---\n${bodyText}`);
} catch (error) {
  console.log(`navigation: ${error.message}`);
}

await writeFile(path.join(dumpDir, 'network.json'), JSON.stringify(seen, null, 2));
await writeFile(path.join(dumpDir, 'failures.json'), JSON.stringify(failures, null, 2));
for (const [index, entry] of seen.entries()) {
  if (!entry.body) continue;
  const safe = String(index).padStart(3, '0');
  const ext = entry.body.trimStart().startsWith('{') ? 'json' : 'txt';
  await writeFile(path.join(dumpDir, `${safe}.${ext}`), entry.body);
}
console.log(`capturé ${seen.length} appels réseau -> ${dumpDir}`);
await browser.close();
