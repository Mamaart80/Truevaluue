// Fusion des fichiers-jours Lab (`lab-day-<date>.json`) dans l'ancien
// fichier unique `lab-observations.json` (table Supabase `app_state`).
// Utile uniquement avant un retour arrière vers un code pré-Phase 2
// (qui ne sait lire que le fichier unique). Usage :
//   npm run merge:lab-days            # dry-run : affiche le plan
//   npm run merge:lab-days -- --apply # ecrit la fusion
// Les secrets sont lus depuis .env (jamais affiches).

import { readFileSync } from 'node:fs';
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
  // Pas de .env : variables d'environnement du process.
}

const url = String(process.env.SUPABASE_URL || env.SUPABASE_URL || '').replace(/\/+$/, '');
const key =
  process.env.SUPABASE_SECRET_KEY || env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL et SUPABASE_SECRET_KEY (ou SUPABASE_SERVICE_ROLE_KEY) sont requis.');
  process.exit(1);
}
const apply = process.argv.includes('--apply');
const headers = { apikey: key, Accept: 'application/json' };
if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;

const res = await fetch(`${url}/rest/v1/app_state?select=key,raw&key=like.lab-day-*`, {
  headers,
  signal: AbortSignal.timeout(60_000),
});
if (!res.ok) {
  console.error(`Lecture des fichiers-jours impossible : HTTP ${res.status}`);
  process.exit(1);
}
const rows = await res.json();
const dayRows = (Array.isArray(rows) ? rows : [])
  .filter((r) => typeof r.raw === 'string' && /^lab-day-.+\.json$/.test(r.key))
  .sort((a, b) => (a.key < b.key ? -1 : 1));

const merged = [];
for (const row of dayRows) {
  const list = JSON.parse(row.raw);
  if (Array.isArray(list)) merged.push(...list);
}
merged.sort((a, b) => {
  const da = String(a?.date || '');
  const db = String(b?.date || '');
  if (da !== db) return da < db ? -1 : 1;
  const fa = String(a?.fixtureId ?? '');
  const fb = String(b?.fixtureId ?? '');
  return fa < fb ? -1 : fa > fb ? 1 : 0;
});

console.log(`fichiers-jours: ${dayRows.length} | observations fusionnees: ${merged.length}`);
if (!apply) {
  console.log('dry-run : relancer avec --apply pour ecrire lab-observations.json');
  process.exit(0);
}
if (!merged.length) {
  console.error('Aucune observation a fusionner, abandon.');
  process.exit(1);
}
const raw = JSON.stringify(merged);
const put = await fetch(`${url}/rest/v1/app_state`, {
  method: 'POST',
  headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal', 'Content-Type': 'application/json' },
  body: JSON.stringify({ key: 'lab-observations.json', value: merged, raw }),
  signal: AbortSignal.timeout(60_000),
});
if (!put.ok) {
  console.error(`Ecriture de lab-observations.json impossible : HTTP ${put.status}`);
  process.exit(1);
}
console.log(`lab-observations.json ecrit (${(raw.length / 1048576).toFixed(1)} Mio). Pret pour un retour au code pre-Phase 2.`);
