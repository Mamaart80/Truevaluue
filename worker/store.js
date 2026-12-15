// Magasin Worker : mêmes fichiers app_state que le serveur Render
// (lab-observations.json, lab-meta.json, store-meta.json) via l'API REST
// Supabase, avec cache en mémoire d'isolate. Aucune donnée à migrer :
// le Worker lit et écrit les mêmes clés que le serveur historique.

import { createHash } from 'node:crypto';

import { PRO_GRACE_MS } from '../src/nowpayments.js';

export const STORE_FILES = ['lab-observations.json', 'lab-meta.json', 'store-meta.json'];

// Cles par jour (Phase 2) : meme table app_state, un fichier par date de
// match. L'ecriture d'un tick ne touche que le jour collecte, au lieu de
// reecrire le dataset complet a chaque passage.
export const dayKeyOf = (day) => `lab-day-${day}.json`;

// Empreinte native (SHA-256) : beaucoup plus rapide qu'une boucle JS sur
// des megabiets de JSON — le CPU est la ressource rare du tier gratuit.
const digestOf = (text) =>
  `${text.length}:${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;

export class SupabaseBlobStore {
  // Defaut : wrapper appelant le fetch global en fonction libre. Passer la
  // reference globale `fetch` puis l'appeler en methode (this.fetchImpl)
  // leve "Illegal invocation" sous workerd (contexte `this` exige).
  constructor(env = {}, fetchImpl = null) {
    this.url = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
    this.key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || null;
    this.fetchImpl = fetchImpl ?? ((...args) => fetch(...args));
    this.enabled = Boolean(this.url && this.key);
    this.texts = new Map();
    this.parsed = new Map();
    this.synced = new Map();
    this.dirty = new Set();
    this.loaded = null;
    this.lastError = null;
  }

  headers() {
    const headers = { apikey: this.key, Accept: 'application/json' };
    if (String(this.key).startsWith('eyJ')) headers.Authorization = `Bearer ${this.key}`;
    return headers;
  }

  async load() {
    if (this.loaded) return this.loaded;
    this.loaded = (async () => {
      if (!this.enabled) return { loaded: [] };
      const loaded = [];
      const fetchRows = async (keys) => {
        const encoded = keys.map((k) => encodeURIComponent(k)).join(',');
        const res = await this.fetchImpl(`${this.url}/rest/v1/app_state?select=key,raw&key=in.(${encoded})`, {
          headers: this.headers(),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`Supabase hydrate: HTTP ${res.status}`);
        return res.json();
      };
      const accept = (row, allowed, validate) => {
        if (!allowed.includes(row.key) || typeof row.raw !== 'string' || this.texts.has(row.key)) return;
        if (validate) {
          try {
            JSON.parse(row.raw);
          } catch {
            console.warn(`Supabase hydrate: JSON invalide pour ${row.key}, ligne ignorée`);
            return;
          }
        }
        this.texts.set(row.key, row.raw);
        this.synced.set(row.key, digestOf(row.raw));
        loaded.push(row.key);
      };
      // Phase 1 : meta + reglages (petits). La meta dit si le mode jours
      // est actif (dayIndex) ; dans ce cas le fichier unique legacy
      // (~plusieurs Mo) n'est meme pas telecharge sur un isolate froid.
      const coreKeys = ['lab-meta.json', 'store-meta.json'];
      for (const row of (await fetchRows(coreKeys)) || []) accept(row, coreKeys, true);
      let meta = null;
      try { meta = JSON.parse(this.texts.get('lab-meta.json') || 'null'); } catch { meta = null; }
      // Phase 2 : legacy seulement sans mode jours. Son contenu n'est pas
      // valide par parsing ici : getJson le parse une seule fois, a la demande.
      if (!meta?.dayIndex) {
        for (const row of (await fetchRows(['lab-observations.json'])) || []) {
          accept(row, ['lab-observations.json'], false);
        }
      }
      return { loaded };
    })().catch((err) => {
      this.lastError = err;
      this.loaded = null;
      throw err;
    });
    return this.loaded;
  }

  // Relecture des petits fichiers cœur (meta + réglages/abonnements) :
  // les isolats chauds gardent leur copie en mémoire indéfiniment — sans
  // relecture, un changement externe (autre isolat, webhook d'un pair,
  // seed manuel) reste invisible ici et peut même être écrasé au flush
  // suivant. Les fichiers modifiés localement (dirty) ne sont jamais
  // touchés : leurs changements partiront au prochain flush.
  async refreshCore() {
    if (!this.enabled) return { refreshed: [] };
    const keys = ['lab-meta.json', 'store-meta.json'];
    const encoded = keys.map((k) => encodeURIComponent(k)).join(',');
    const res = await this.fetchImpl(`${this.url}/rest/v1/app_state?select=key,raw&key=in.(${encoded})`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Supabase refreshCore: HTTP ${res.status}`);
    const refreshed = [];
    for (const row of (await res.json()) || []) {
      if (!keys.includes(row.key) || typeof row.raw !== 'string') continue;
      if (this.dirty.has(row.key)) continue;
      try { JSON.parse(row.raw); } catch { continue; }
      if (this.texts.get(row.key) === row.raw) continue;
      this.texts.set(row.key, row.raw);
      this.parsed.delete(row.key);
      this.synced.set(row.key, digestOf(row.raw));
      refreshed.push(row.key);
    }
    return { refreshed };
  }

  // Charge les textes des fichiers-jours manquants (une requete par lot de
  // 50 cles). Aucun parsing ici : getJson parse a la demande, par jour.
  async loadDays(days) {
    if (!this.enabled) return { loaded: [] };
    const wanted = [...new Set((days || []).map((d) => dayKeyOf(d)))].filter((k) => !this.texts.has(k));
    const loaded = [];
    for (let i = 0; i < wanted.length; i += 50) {
      const batch = wanted.slice(i, i + 50);
      const keys = batch.map((k) => encodeURIComponent(k)).join(',');
      const res = await this.fetchImpl(`${this.url}/rest/v1/app_state?select=key,raw&key=in.(${keys})`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Supabase hydrate jours: HTTP ${res.status}`);
      const rows = await res.json();
      for (const row of Array.isArray(rows) ? rows : []) {
        if (typeof row.raw !== 'string' || this.texts.has(row.key)) continue;
        this.texts.set(row.key, row.raw);
        this.synced.set(row.key, digestOf(row.raw));
        loaded.push(row.key);
      }
    }
    return { loaded };
  }

  // Libere le texte brut d'un fichier deja parse (memoire d'isolate) : la
  // valeur parsee reste en cache. JAMAIS sur un fichier sale : le flush
  // reconstruit le corps depuis texts.get(file) — apres un drop, ce
  // serait undefined et le corps JSON invalide (PGRST102 a chaque tick
  // pour les fichiers-jours dropText-es entre setJson et flush).
  dropText(file) {
    if (this.dirty.has(file)) return;
    this.texts.delete(file);
  }

  async deleteKey(file) {
    this.texts.delete(file);
    this.parsed.delete(file);
    this.synced.delete(file);
    this.dirty.delete(file);
    if (!this.enabled) return { deleted: true };
    try {
      const res = await this.fetchImpl(`${this.url}/rest/v1/app_state?key=eq.${encodeURIComponent(file)}`, {
        method: 'DELETE',
        headers: this.headers(),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Supabase delete ${file}: HTTP ${res.status}`);
      return { deleted: true };
    } catch (err) {
      this.lastError = err;
      return { deleted: false, error: err?.message || String(err) };
    }
  }

  getJson(file, fallback) {
    if (this.parsed.has(file)) return this.parsed.get(file);
    const text = this.texts.get(file);
    if (text === undefined) return fallback;
    try {
      const value = JSON.parse(text);
      this.parsed.set(file, value);
      return value;
    } catch {
      return fallback;
    }
  }

  setJson(file, value) {
    const text = JSON.stringify(value);
    this.texts.set(file, text);
    this.parsed.set(file, value);
    if (this.synced.get(file) !== digestOf(text)) this.dirty.add(file);
    else this.dirty.delete(file);
  }

  async flush() {
    const saved = [];
    const skipped = [];
    const errors = [];
    if (!this.enabled) return { saved, skipped, reason: 'supabase non configuré' };
    for (const file of STORE_FILES) if (!this.dirty.has(file)) skipped.push(file);
    // Ordre d'ecriture : les donnees d'abord, la meta en dernier (elle
    // pointe sur les fichiers-jours : un crash avant elle laisse un etat
    // coherent, la migration/le tick suivant reecriront les memes cles).
    const ordered = [
      ...STORE_FILES.filter((f) => this.dirty.has(f) && f !== 'lab-meta.json'),
      ...[...this.dirty].filter((f) => !STORE_FILES.includes(f)),
      ...(this.dirty.has('lab-meta.json') ? ['lab-meta.json'] : []),
    ];
    for (const file of ordered) {
      // Repli sur le cache parse si le texte brut a ete libere (dropText
      // historique) : sans texte, le corps serait du JSON invalide.
      const text = this.texts.get(file) ?? (this.parsed.has(file) ? JSON.stringify(this.parsed.get(file)) : undefined);
      if (text === undefined) {
        errors.push({ key: file, error: 'contenu absent au flush' });
        continue;
      }
      // Corps construit par concatenation : `text` est deja la forme
      // serialisee de la valeur, inutile de re-parser puis re-serialiser
      // des megabiets a chaque flush.
      const body = `{"key":${JSON.stringify(file)},"value":${text},"raw":${JSON.stringify(text)}}`;
      try {
        const res = await this.fetchImpl(`${this.url}/rest/v1/app_state`, {
          method: 'POST',
          headers: { ...this.headers(), Prefer: 'resolution=merge-duplicates,return=minimal', 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => '');
          throw new Error(`Supabase put ${file}: HTTP ${res.status} ${detail.slice(0, 240)}`);
        }
        this.synced.set(file, digestOf(text));
        this.dirty.delete(file);
        saved.push(file);
      } catch (err) {
        this.lastError = err;
        errors.push({ key: file, error: err?.message || String(err) });
      }
    }
    return { saved, skipped, ...(errors.length ? { errors } : {}) };
  }
}

export class MemoryBlobStore {
  constructor(seed = {}) {
    this.texts = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
    this.parsed = new Map();
    this.dirty = new Set();
    this.enabled = false;
    this.flushCount = 0;
  }

  async load() { return { loaded: [...this.texts.keys()] }; }
  async refreshCore() { return { refreshed: [] }; }
  async loadDays(days) {
    return { loaded: (days || []).map((d) => dayKeyOf(d)).filter((k) => this.texts.has(k)) };
  }
  dropText(file) { if (!this.dirty.has(file)) this.texts.delete(file); }
  async deleteKey(file) {
    this.texts.delete(file);
    this.parsed.delete(file);
    this.dirty.delete(file);
    return { deleted: true };
  }
  getJson(file, fallback) {
    if (this.parsed.has(file)) return this.parsed.get(file);
    const text = this.texts.get(file);
    if (text === undefined) return fallback;
    const value = JSON.parse(text);
    this.parsed.set(file, value);
    return value;
  }
  setJson(file, value) {
    this.texts.set(file, JSON.stringify(value));
    this.parsed.set(file, value);
    this.dirty.add(file);
  }
  async flush() {
    this.flushCount += 1;
    const saved = [...this.dirty];
    this.dirty.clear();
    return { saved, skipped: [] };
  }
}

// Adaptateur réglages/abonnements sur store-meta.json : même surface que
// CalibrationStore pour les appelants existants (alertes, auth, billing).
export class MiniSettings {
  constructor(store) {
    this.store = store;
  }

  _meta() {
    let meta = this.store.getJson('store-meta.json', null);
    if (!meta || typeof meta !== 'object') {
      meta = { settings: {}, subscriptions: {}, source_heartbeats: {} };
    }
    if (!meta.settings || typeof meta.settings !== 'object') meta.settings = {};
    if (!meta.subscriptions || typeof meta.subscriptions !== 'object') meta.subscriptions = {};
    if (!meta.source_heartbeats || typeof meta.source_heartbeats !== 'object') meta.source_heartbeats = {};
    return meta;
  }

  _save(meta) {
    this.store.setJson('store-meta.json', meta);
  }

  getSetting(key) {
    if (!key) return null;
    const value = this._meta().settings[String(key)];
    return value === undefined ? null : value;
  }

  setSetting(key, value) {
    if (!key) return false;
    const meta = this._meta();
    meta.settings[String(key)] = String(value);
    this._save(meta);
    return true;
  }

  // Flush immediat des fichiers dirty : le tick d'alertes rend l'etat
  // d'envoi durable apres chaque message, sans attendre la fin
  // d'invocation (sinon une invocation tuee perd les marques).
  async flush() {
    return this.store.flush();
  }

  claimSettingOnce(key, value) {
    if (!key) return false;
    const meta = this._meta();
    const id = String(key);
    if (Object.prototype.hasOwnProperty.call(meta.settings, id)) return false;
    meta.settings[id] = String(value);
    this._save(meta);
    return true;
  }

  getSubscription(telegramUserId) {
    if (!telegramUserId) return null;
    const row = this._meta().subscriptions[String(telegramUserId)];
    if (!row) return null;
    // Parité src/subscriptions.js : grâce de 3 j après la date payée.
    const expiry = Date.parse(row.expires_at || '');
    const active =
      row.status === 'active' &&
      (!row.expires_at || (Number.isFinite(expiry) && expiry > Date.now() - PRO_GRACE_MS));
    return { ...row, active };
  }

  // Tous les abonnements connus (rappels d'échéance), parité Express.
  listSubscriptions() {
    return Object.values(this._meta().subscriptions).map((row) => this.getSubscription(row.telegram_user_id) || row);
  }

  upsertSubscription({ telegramUserId, status = 'active', plan = 'pro_monthly', expiresAt = null, chargeId = null } = {}) {
    if (!telegramUserId) return null;
    const meta = this._meta();
    const id = String(telegramUserId);
    const previous = meta.subscriptions[id] || {};
    meta.subscriptions[id] = {
      telegram_user_id: id,
      status: String(status),
      plan: plan ? String(plan) : null,
      expires_at: expiresAt ? String(expiresAt) : null,
      charge_id: chargeId ? String(chargeId) : previous.charge_id || null,
      updated_at: new Date().toISOString(),
    };
    this._save(meta);
    return this.getSubscription(id);
  }

  getSourceHeartbeats() {
    return { ...this._meta().source_heartbeats };
  }

  recordSourceHeartbeats(heartbeats) {
    const meta = this._meta();
    const clean = {};
    for (const [name, at] of Object.entries(heartbeats || {})) {
      if (Number.isFinite(at)) clean[String(name)] = Number(at);
    }
    meta.source_heartbeats = clean;
    this._save(meta);
    return true;
  }

  getPersistenceStatus() {
    const err = this.store.lastError;
    return {
      storage_mode: this.store.enabled ? 'supabase' : 'local',
      etat: err ? 'degrade' : 'ok',
      erreur_persistance: err ? { operation: 'store', message: err?.message || String(err), at: new Date().toISOString() } : null,
      derniere_reussite_at: null,
    };
  }
}
