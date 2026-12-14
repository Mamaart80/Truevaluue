// Magasin applicatif résiduel après l'abandon de la fonctionnalité Écarts :
// abonnements Telegram, réglages (dont le hash du passcode admin) et statut
// de persistance. L'ancien journal d'observations/calibration Écarts
// (enregistrement, règlement ESPN/SportScore, rapports) a été supprimé avec
// la fonctionnalité ; ses jeux de données ont été sauvegardés avant purge
// (voir backups/ecarts-purge-2026-12-09/). Le nom CalibrationStore est
// conservé pour compatibilité avec les appelants existants.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { SubscriptionStore } from './subscriptions.js';

// `node:sqlite` n'existe qu'à partir de Node 22.5 (et demande un flag avant 22.13).
// On le charge donc à l'exécution : sans lui, le stockage bascule en JSON.
const requireModule = createRequire(import.meta.url);
function loadDatabaseSync() {
  try {
    return requireModule('node:sqlite').DatabaseSync || null;
  } catch {
    return null;
  }
}
const DatabaseSync = loadDatabaseSync();

export class CalibrationStore {
  constructor(filePath = path.resolve(process.cwd(), 'data', 'observations.json'), { forceJson = false } = {}) {
    // `filePath` ne sert plus qu'à ancrer le répertoire de données
    // (compatibilité des appelants) : plus aucun fichier d'observations
    // Écarts n'est lu ni écrit.
    this.filePath = filePath;
    this.metaFilePath = path.join(path.dirname(filePath), 'store-meta.json');
    this.dbPath = filePath.endsWith('.db')
      ? filePath
      : path.join(path.dirname(filePath), 'truevalue.db');
    this.persistenceStatus = { last_ok_at: null, last_error: null };
    this.db = forceJson ? null : this._openDb();
    this.storageMode = this.db ? 'sqlite' : 'json';
    this.subscriptions = new SubscriptionStore({
      db: this.db,
      metaFilePath: this.metaFilePath,
      writeJson: (target, value, operation) => this._writeJson(target, value, operation),
      reportError: (ok, operation, err) => this._recordPersistence(ok, operation, err),
    });
  }

  _openDb() {
    if (!DatabaseSync) return null;
    try {
      const dir = path.dirname(this.dbPath);
      fs.mkdirSync(dir, { recursive: true });
      const db = new DatabaseSync(this.dbPath);
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS subscriptions (
          telegram_user_id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          plan TEXT,
          expires_at TEXT,
          charge_id TEXT,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      return db;
    } catch (err) {
      console.error('SQLite indisponible, repli JSON :', err?.message || err);
      this._recordPersistence(false, 'open_sqlite', err);
      return null;
    }
  }

  _recordPersistence(ok, operation, err = null) {
    const at = new Date().toISOString();
    if (ok) {
      this.persistenceStatus.last_ok_at = at;
      this.persistenceStatus.last_error = null;
    } else {
      this.persistenceStatus.last_error = {
        operation,
        message: err?.message || String(err || 'erreur inconnue'),
        at,
      };
    }
  }

  getPersistenceStatus() {
    const error = this.persistenceStatus.last_error;
    return {
      storage_mode: this.storageMode,
      etat: error ? 'degrade' : 'ok',
      erreur_persistance: error ? { ...error } : null,
      derniere_reussite_at: this.persistenceStatus.last_ok_at,
    };
  }

  // Dernière collecte réussie par source (epoch ms), persistée dans store-meta.json
  // pour rester visible après un redémarrage (les caches HTTP sont en mémoire).
  getSourceHeartbeats() {
    return this.subscriptions.getSourceHeartbeats();
  }

  recordSourceHeartbeats(heartbeats) {
    return this.subscriptions.setSourceHeartbeats(heartbeats);
  }

  _writeJson(targetPath, value, operation = 'write_json') {
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
      this._recordPersistence(true, operation);
      return true;
    } catch (err) {
      console.error('Écriture JSON impossible:', err?.message || err);
      this._recordPersistence(false, operation, err);
      return false;
    }
  }

  // Façade conservée pour les routes existantes : le comportement est délégué
  // à SubscriptionStore, sans modifier les appels de server.js.
  _subscriptionStore() {
    this.subscriptions.db = this.db;
    return this.subscriptions;
  }

  getSetting(key) {
    return this._subscriptionStore().getSetting(key);
  }

  setSetting(key, value) {
    return this._subscriptionStore().setSetting(key, value);
  }

  claimSettingOnce(key, value) {
    return this._subscriptionStore().claimSettingOnce(key, value);
  }

  getSubscription(telegramUserId) {
    return this._subscriptionStore().getSubscription(telegramUserId);
  }

  upsertSubscription(options) {
    return this._subscriptionStore().upsertSubscription(options);
  }

  listSubscriptions() {
    return this._subscriptionStore().listSubscriptions();
  }

  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // Ignore close failure
      }
      this.db = null;
    }
  }
}
