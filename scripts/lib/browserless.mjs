// Connexion au navigateur distant Browserless (CDP) pour les scripts Playwright.
// Le jeton est lu dans BROWSERLESS_TOKEN (.env gitignoré ou environnement) et
// n'est jamais affiché. Sans jeton, on lance un Chromium local : les scripts de
// vérification restent utilisables sans compte.
/* global URL, process, console */

import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

// Bureau distant par défaut (région US West). Surchargeable pour l'Europe.
const DEFAULT_ENDPOINT = 'wss://production-sfo.browserless.io';

// Lit .env puis .env.local (ce dernier prime). Ces fichiers sont gitignorés.
function loadEnvFile() {
  const values = {};
  for (const name of ['../../.env', '../../.env.local']) {
    try {
      const content = readFileSync(new URL(name, import.meta.url), 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const index = trimmed.indexOf('=');
        if (index === -1) continue;
        const key = trimmed.slice(0, index).trim();
        const raw = trimmed.slice(index + 1).trim();
        values[key] = raw.replace(/^['"]|['"]$/g, '');
      }
    } catch {
      // Fichier optionnel : les variables d'environnement priment.
    }
  }
  return values;
}

// Jeton Browserless : environnement d'abord, puis .env. Jamais journalisé.
export function browserlessToken() {
  const env = { ...loadEnvFile(), ...process.env };
  return String(env.BROWSERLESS_TOKEN || '').trim();
}

// URL WebSocket du navigateur distant, jeton inclus dans la requête.
export function browserlessEndpoint(token, endpoint = process.env.BROWSERLESS_ENDPOINT) {
  const base = String(endpoint || DEFAULT_ENDPOINT).replace(/^https:/, 'wss:').replace(/\/+$/, '');
  return `${base}?token=${encodeURIComponent(token)}`;
}

// Navigateur distant si BROWSERLESS_TOKEN est défini, sinon Chromium local.
export async function launchBrowser() {
  const token = browserlessToken();
  if (!token) {
    console.log('Navigateur : Chromium local (BROWSERLESS_TOKEN absent).');
    return chromium.launch();
  }
  console.log('Navigateur : distant (Browserless).');
  return chromium.connectOverCDP(browserlessEndpoint(token));
}

// Connexion distante obligatoire : lève une erreur claire si le jeton manque.
export async function connectRemoteBrowser() {
  const token = browserlessToken();
  if (!token) throw new Error('BROWSERLESS_TOKEN manquant (.env ou environnement).');
  return chromium.connectOverCDP(browserlessEndpoint(token));
}
