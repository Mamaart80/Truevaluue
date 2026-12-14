// Sauvegarde quotidienne de l'état critique (`store-meta.json` :
// réglages, abonnements, codes promo, affiliations, alertes) dans la
// même table `app_state`, sous une clé datée `backup-store-meta-…`.
// Aucun schéma nouveau : le document store existant suffit, et la
// restauration se fait par le script `backup:restore` (re-copie de la
// sauvegarde vers `store-meta.json`). Rétention : 14 jours, purge
// des vieilles sauvegardes au moment de la sauvegarde du jour.
//
// La sauvegarde est appelée depuis le tick cron du Worker : une fois
// par jour (claim `backup_done:<date>` dans les réglages), avant le
// flush de fin de tick qui persiste la sauvegarde et le claim ensemble.

export const BACKUP_RETENTION_DAYS = 14;
const DAY_MS = 86_400_000;
const INDEX_KEY = 'backup_keys';

export function backupDateKey(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function backupKeyForDate(dateStr) {
  return `backup-store-meta-${dateStr}.json`;
}

export function parseBackupKey(key) {
  const m = /^backup-store-meta-(\d{4}-\d{2}-\d{2})\.json$/.exec(String(key || ''));
  return m ? m[1] : null;
}

function cloneMeta(meta) {
  return JSON.parse(JSON.stringify(meta));
}

// Restauration (script + tests) : copie défensive du snapshot.
export function restoreMetaFromSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  return cloneMeta(snapshot);
}

// Sauvegarde du jour si pas encore faite. `blobStore` : getJson/setJson/
// deleteKey (MemoryBlobStore en test, SupabaseBlobStore en prod) ;
// `settings` : getSetting/setSetting/claimSettingOnce.
export async function runDailyBackup({ blobStore, settings, now = Date.now() } = {}) {
  if (!blobStore || !settings) return { done: false, reason: 'magasin_absent' };
  const day = backupDateKey(now);
  const claimKey = `backup_done:${day}`;
  if (settings.getSetting(claimKey)) return { done: false, reason: 'already_done', day };

  const meta = blobStore.getJson('store-meta.json', null);
  if (!meta || typeof meta !== 'object') return { done: false, reason: 'meta_absente', day };

  const key = backupKeyForDate(day);
  blobStore.setJson(key, cloneMeta(meta));
  settings.claimSettingOnce(claimKey, new Date(now).toISOString());

  // Index des sauvegardes + purge au-delà de la rétention.
  let index = [];
  try {
    const parsed = JSON.parse(settings.getSetting(INDEX_KEY) || '[]');
    if (Array.isArray(parsed)) index = parsed;
  } catch { index = []; }
  if (!index.includes(key)) index.push(key);
  const cutoff = new Date(now - BACKUP_RETENTION_DAYS * DAY_MS).toISOString().slice(0, 10);
  const kept = [];
  const removed = [];
  for (const k of index) {
    const d = parseBackupKey(k);
    if (d && d < cutoff) removed.push(k);
    else kept.push(k);
  }
  settings.setSetting(INDEX_KEY, JSON.stringify(kept));
  for (const oldKey of removed) {
    try { await blobStore.deleteKey(oldKey); } catch { /* purge best effort */ }
  }
  return { done: true, key, day, removed };
}
