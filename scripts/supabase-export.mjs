// Export de sauvegarde de la table Supabase `app_state` (source de vérité
// unique de l'application) vers backups/app_state-<horodatage>.json.
// Usage : npm run backup:supabase
// Les secrets sont lus depuis .env (jamais affichés). Le dossier backups/
// est gitignoré : les exports contiennent l'état complet (abonnements,
// réglages, observations) et ne doivent jamais être committés.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';

/* global process, console, fetch, AbortSignal */
const env = {};
try {
  for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#') || !s.includes('=')) continue;
    const i = s.indexOf('=');
    env[s.slice(0, i).trim()] = s.slice(i + 1).trim().replace(/^['"]|['"]$/g, '');
  }
} catch {
  // Pas de .env : on se rabat sur l'environnement du process (CI, Render…).
}

const url = String(process.env.SUPABASE_URL || env.SUPABASE_URL || '').replace(/\/+$/, '');
const key =
  process.env.SUPABASE_SECRET_KEY || env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL et SUPABASE_SECRET_KEY (ou SUPABASE_SERVICE_ROLE_KEY) sont requis dans .env ou l’environnement.');
  process.exit(1);
}

const res = await fetch(`${url}/rest/v1/app_state?select=key,raw,value,updated_at&order=key`, {
  headers: {
    apikey: key,
    ...(String(key).startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
    Accept: 'application/json',
  },
  signal: AbortSignal.timeout(30_000),
});
if (!res.ok) {
  console.error(`Supabase export : HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  process.exit(1);
}
const rows = await res.json();
if (!Array.isArray(rows)) {
  console.error('Supabase export : réponse inattendue (tableau attendu)');
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'backups');
mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, `app_state-${stamp}.json`);
writeFileSync(
  outPath,
  `${JSON.stringify({ exported_at: new Date().toISOString(), source: url, rows }, null, 2)}\n`,
  'utf8'
);
console.log(`${rows.length} ligne(s) exportée(s) -> ${path.relative(process.cwd(), outPath)}`);
