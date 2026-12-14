// Restauration de `store-meta.json` depuis une sauvegarde quotidienne
// (`backup-store-meta-<date>.json`, produite par le tick du Worker).
// Usage :
//   RESTORE_CONFIRM=1 npm run backup:restore                (la plus récente)
//   RESTORE_CONFIRM=1 npm run backup:restore -- --date=2026-06-01
// Garde-fous : confirmation explicite obligatoire, et l'état courant
// est d'abord recopié sous `backup-store-meta-pre-restore-<horodatage>`
// pour permettre un retour arrière. Les secrets viennent de .env.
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
} catch { /* repli sur l'environnement du process */ }

const url = String(process.env.SUPABASE_URL || env.SUPABASE_URL || '').replace(/\/+$/, '');
const key =
  process.env.SUPABASE_SECRET_KEY || env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL et SUPABASE_SECRET_KEY (ou SUPABASE_SERVICE_ROLE_KEY) sont requis.');
  process.exit(1);
}
if (process.env.RESTORE_CONFIRM !== '1') {
  console.error('Refus : pose RESTORE_CONFIRM=1 pour confirmer la restauration de store-meta.json.');
  process.exit(1);
}
const headers = {
  apikey: key,
  ...(String(key).startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
  Accept: 'application/json',
};
const dateArg = (process.argv.find((a) => a.startsWith('--date=')) || '').split('=')[1] || null;

async function rest(pathName, init = {}) {
  const res = await fetch(`${url}/rest/v1/app_state${pathName}`, {
    headers,
    signal: AbortSignal.timeout(30_000),
    ...init,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res;
}

// 1) Choisir la sauvegarde.
const listRes = await rest('?select=key,updated_at&key=like.' + encodeURIComponent('backup-store-meta-%.json') + '&order=updated_at.desc&limit=50');
const backups = await listRes.json();
const dated = (backups || []).filter((r) => /^\d{4}-\d{2}-\d{2}\.json$/.test(String(r.key).slice('backup-store-meta-'.length)));
if (!dated.length) {
  console.error('Aucune sauvegarde backup-store-meta-* trouvée.');
  process.exit(1);
}
const chosen = dateArg
  ? dated.find((r) => r.key === `backup-store-meta-${dateArg}.json`)
  : dated[0];
if (!chosen) {
  console.error(`Sauvegarde du ${dateArg} introuvable. Disponibles : ${dated.map((r) => r.key).join(', ')}`);
  process.exit(1);
}

// 2) Lire la sauvegarde et l'état courant.
const snapRes = await rest(`?select=value&key=eq.${encodeURIComponent(chosen.key)}`);
const snapRows = await snapRes.json();
const snapshot = snapRows?.[0]?.value;
if (!snapshot || typeof snapshot !== 'object') {
  console.error(`Sauvegarde ${chosen.key} illisible.`);
  process.exit(1);
}
const curRes = await rest('?select=value&key=eq.store-meta.json');
const curRows = await curRes.json();
const current = curRows?.[0]?.value || null;

async function upsertRow(rowKey, value) {
  const text = JSON.stringify(value);
  const res = await rest('', {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal', 'Content-Type': 'application/json' },
    body: `{"key":${JSON.stringify(rowKey)},"value":${text},"raw":${JSON.stringify(text)}}`,
  });
  return res.status;
}

// 3) Copie de l'état courant (retour arrière), puis restauration.
let preKey = null;
if (current) {
  preKey = `backup-store-meta-pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  await upsertRow(preKey, current);
}
await upsertRow('store-meta.json', snapshot);
console.log(`Restauré depuis ${chosen.key}${preKey ? ` ; état précédent copié sous ${preKey}` : ''}.`);
