// Relie le service Render au dépôt GitHub attendu, puis déclenche un deploy.
// Usage : RENDER_API_KEY=... RENDER_SERVICE_ID=... npm run render:relink
// Les valeurs peuvent aussi être lues depuis .env (fichier gitignoré).
/* global URL, process, console, fetch */

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

function loadEnv() {
  const values = {};
  try {
    const content = readFileSync(new URL('../.env', import.meta.url), 'utf8');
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
    // .env optionnel : les variables d'environnement priment.
  }
  return values;
}

const env = { ...loadEnv(), ...process.env };
const apiKey = env.RENDER_API_KEY;
const serviceId = env.RENDER_SERVICE_ID;
const repo = env.RENDER_REPO || 'https://github.com/Mamaart80/Truevaluue.git';
const branch = env.RENDER_BRANCH || 'main';

if (!apiKey || !serviceId) {
  console.error('RENDER_API_KEY et RENDER_SERVICE_ID sont requis (dans .env ou l\'environnement).');
  process.exit(1);
}

const base = `https://api.render.com/v1/services/${serviceId}`;
const headers = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
  Authorization: `Bearer ${apiKey}`,
};

async function request(url, options) {
  const response = await fetch(url, { headers, ...options });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const message = body?.message || body?.error?.message || text;
    throw new Error(`HTTP ${response.status} sur ${options.method} ${url} : ${message}`);
  }
  return body;
}

try {
  const updated = await request(base, {
    method: 'PATCH',
    body: JSON.stringify({ repo, branch }),
  });
  console.log(`Service relié à : ${updated.repo || repo} (branche ${updated.branch || branch})`);

  if (env.THERUNDOWN_API_KEY) {
    await request(`${base}/env-vars/THERUNDOWN_API_KEY`, {
      method: 'PUT',
      body: JSON.stringify({ value: env.THERUNDOWN_API_KEY }),
    });
    console.log('THERUNDOWN_API_KEY synchronisée sur Render.');
  } else {
    console.warn('THERUNDOWN_API_KEY absente de .env : à renseigner manuellement dans le dashboard Render.');
  }

  for (const name of ['THERUNDOWN_SPORTS', 'LAB_BACKFILL_DAYS']) {
    if (!env[name]) continue;
    await request(`${base}/env-vars/${name}`, {
      method: 'PUT',
      body: JSON.stringify({ value: env[name] }),
    });
    console.log(`${name} synchronisée sur Render.`);
  }

  let commitId;
  try {
    commitId = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    // Sans dépôt Git local, Render déploie le dernier commit de la branche.
  }

  const deploy = await request(`${base}/deploys`, {
    method: 'POST',
    body: JSON.stringify(commitId ? { commitId } : {}),
  });
  console.log(`Deploy lancé : ${deploy?.id || '(id non renvoyé)'} — commit ${commitId || 'branche ' + branch}`);
} catch (error) {
  console.error(error.message);
  if (/403|repository|access|permission/i.test(error.message)) {
    console.error(
      'Render doit d\'abord être autorisé sur le compte GitHub Mamaart80 : Dashboard Render > Account Settings > GitHub, puis reconnecter le dépôt.'
    );
  }
  process.exit(1);
}
