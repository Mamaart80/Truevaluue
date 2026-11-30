// Import initial des fichiers JSON locaux dans Supabase (table app_state).
// Usage : node scripts/supabase-import.mjs
// Les secrets sont lus depuis .env (jamais affichés).
// Exécuter supabase/schema.sql avant ce script.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { SUPABASE_FILES } from '../src/supabaseStorage.js';

const env = {};
for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split(/\r?\n/)) {
  const s = line.trim();
  if (!s || s.startsWith('#') || !s.includes('=')) continue;
  const i = s.indexOf('=');
  env[s.slice(0, i).trim()] = s.slice(i + 1).trim().replace(/^['"]|['"]$/g, '');
}

/* global process, console, fetch */
const url = String(process.env.SUPABASE_URL || env.SUPABASE_URL || '').replace(/\/+$/, '');
const key =
  process.env.SUPABASE_SECRET_KEY || env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL et SUPABASE_SECRET_KEY (ou SUPABASE_SERVICE_ROLE_KEY) sont requis dans .env ou l’environnement.');
  process.exit(1);
}

const dataDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', env.DATA_DIR || 'data');
let imported = 0;
for (const file of SUPABASE_FILES) {
  const target = path.join(dataDir, file);
  let raw;
  try {
    raw = readFileSync(target, 'utf8');
  } catch {
    console.log(`${file} : absent localement, ignoré`);
    continue;
  }
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    console.error(`${file} : JSON invalide, import interrompu`);
    process.exit(1);
  }
  const res = await fetch(`${url}/rest/v1/app_state`, {
    method: 'POST',
    headers: {
      apikey: key,
      ...(String(key).startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({ key: file, value, raw }),
  });
  if (!res.ok) {
    console.error(`${file} : HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    process.exit(1);
  }
  console.log(`${file} : importé`);
  imported += 1;
}
console.log(`${imported} fichier(s) importé(s) dans Supabase.`);
