// Sauvegarde quotidienne de store-meta : snapshot daté dans le même
// document store, claim journalier, clone défensif, purge à 14 jours,
// restauration par re-copie du snapshot (flux du script backup:restore).

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BACKUP_RETENTION_DAYS,
  backupDateKey,
  backupKeyForDate,
  parseBackupKey,
  restoreMetaFromSnapshot,
  runDailyBackup,
} from '../src/backup.js';
import { MemoryBlobStore, MiniSettings } from '../worker/store.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-06-01T12:00:00.000Z');

function makeStore(meta) {
  const store = new MemoryBlobStore({
    'store-meta.json': meta,
    'lab-meta.json': {},
    'lab-observations.json': [],
  });
  return { store, settings: new MiniSettings(store) };
}

test('sauvegarde quotidienne : créée une fois par jour, clone isolé des mutations', async () => {
  const meta = {
    settings: { promo_codes: '{"X":{}}' },
    subscriptions: { '42': { telegram_user_id: '42', status: 'active', plan: 'owner', expires_at: '2999-01-01T00:00:00.000Z' } },
    source_heartbeats: {},
  };
  const { store, settings } = makeStore(meta);

  const r1 = await runDailyBackup({ blobStore: store, settings, now: T0 });
  assert.equal(r1.done, true);
  assert.equal(r1.key, 'backup-store-meta-2026-06-01.json');
  assert.deepEqual(store.getJson(r1.key), meta);

  const r2 = await runDailyBackup({ blobStore: store, settings, now: T0 + 3_600_000 });
  assert.deepEqual([r2.done, r2.reason], [false, 'already_done'], 'même jour : pas de seconde sauvegarde');

  // Mutation ultérieure de l'état courant : le snapshot ne bouge pas.
  settings.setSetting('apres_backup', 'valeur');
  assert.equal(store.getJson(r1.key).settings.apres_backup, undefined);
  assert.equal(settings.getSetting('apres_backup'), 'valeur');

  // Jour suivant : nouvelle sauvegarde.
  const r3 = await runDailyBackup({ blobStore: store, settings, now: T0 + DAY });
  assert.equal(r3.done, true);
  assert.equal(r3.key, 'backup-store-meta-2026-06-02.json');
  assert.equal(store.getJson(r3.key).settings.apres_backup, 'valeur');
});

test('purge : les sauvegardes au-delà de la rétention sont supprimées et désindexées', async () => {
  const { store, settings } = makeStore({ settings: {}, subscriptions: {}, source_heartbeats: {} });
  const oldDay = backupDateKey(T0 - (BACKUP_RETENTION_DAYS + 2) * DAY);
  const oldKey = backupKeyForDate(oldDay);
  store.setJson(oldKey, { settings: { veille: '1' }, subscriptions: {}, source_heartbeats: {} });
  settings.setSetting('backup_keys', JSON.stringify([oldKey]));
  await store.flush();

  const r = await runDailyBackup({ blobStore: store, settings, now: T0 });
  assert.equal(r.done, true);
  assert.deepEqual(r.removed, [oldKey]);
  assert.equal(store.texts.has(oldKey), false, 'vieille sauvegarde supprimée du magasin');
  const index = JSON.parse(settings.getSetting('backup_keys'));
  assert.deepEqual(index, [r.key], 'index purgé, sauvegarde du jour présente');
});

test('restauration : re-copie du snapshot dans store-meta (simulation du script)', async () => {
  const original = {
    settings: { promo_codes: '{"BIENVENUE20":{}}' },
    subscriptions: { '42': { telegram_user_id: '42', status: 'active', plan: 'monthly', expires_at: '2026-07-01T00:00:00.000Z' } },
    source_heartbeats: {},
  };
  const { store, settings } = makeStore(original);
  const r = await runDailyBackup({ blobStore: store, settings, now: T0 });
  assert.equal(r.done, true);

  // État courant corrompu/perdu, puis restauration depuis le snapshot.
  store.setJson('store-meta.json', { settings: {}, subscriptions: {}, source_heartbeats: {} });
  const restored = restoreMetaFromSnapshot(store.getJson(r.key));
  assert.deepEqual(restored, original);
  store.setJson('store-meta.json', restored);
  assert.deepEqual(store.getJson('store-meta.json'), original);
  assert.equal(restoreMetaFromSnapshot(null), null);
  assert.equal(restoreMetaFromSnapshot('texte'), null);
  assert.equal(parseBackupKey(r.key), '2026-06-01');
  assert.equal(parseBackupKey('store-meta.json'), null);
  assert.equal(backupDateKey(T0), '2026-06-01');
});
