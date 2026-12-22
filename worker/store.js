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
    this.kind = 'supabase';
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

  // Libere texte + copie parsee d'un fichier-jour deja agrege (flux par
  // jour des routes lourdes) : le distant peut le recharger au besoin.
  // Jamais sur un fichier sale (son contenu partirait au flush).
  releaseDay(file) {
    if (this.dirty.has(file)) return false;
    this.texts.delete(file);
    this.parsed.delete(file);
    return true;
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

  // Flush fusionne d'un seul fichier : relecture distante puis application
  // des surcharges locales (mergeFn) avant écriture. Sans fusion, un
  // isolat à la copie périmée réécrivait le fichier entier et perdait
  // les écritures des pairs intervenues depuis son chargement.
  async mergeFlush(file, mergeFn) {
    if (!this.enabled) return { saved: [], skipped: [file], reason: 'supabase non configuré' };
    try {
      const res = await this.fetchImpl(`${this.url}/rest/v1/app_state?select=raw&key=eq.${encodeURIComponent(file)}`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Supabase mergeFlush relecture ${file}: HTTP ${res.status}`);
      const rows = await res.json();
      const remoteRaw = Array.isArray(rows) && rows.length ? rows[0].raw : null;
      let remote = null;
      if (typeof remoteRaw === 'string') {
        try { remote = JSON.parse(remoteRaw); } catch { throw new Error(`Supabase mergeFlush ${file}: JSON distant invalide`); }
      }
      const localText = this.texts.get(file) ?? (this.parsed.has(file) ? JSON.stringify(this.parsed.get(file)) : undefined);
      if (localText === undefined) throw new Error(`Supabase mergeFlush ${file}: contenu local absent`);
      let local;
      try { local = JSON.parse(localText); } catch { throw new Error(`Supabase mergeFlush ${file}: JSON local invalide`); }
      const merged = mergeFn(remote, local);
      const text = JSON.stringify(merged);
      const body = `{"key":${JSON.stringify(file)},"value":${text},"raw":${JSON.stringify(text)}}`;
      const put = await this.fetchImpl(`${this.url}/rest/v1/app_state`, {
        method: 'POST',
        headers: { ...this.headers(), Prefer: 'resolution=merge-duplicates,return=minimal', 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(30_000),
      });
      if (!put.ok) {
        const detail = await put.text().catch(() => '');
        throw new Error(`Supabase mergeFlush put ${file}: HTTP ${put.status} ${detail.slice(0, 240)}`);
      }
      this.texts.set(file, text);
      this.parsed.set(file, merged);
      this.synced.set(file, digestOf(text));
      this.dirty.delete(file);
      return { saved: [file], skipped: [] };
    } catch (err) {
      this.lastError = err;
      return { saved: [], skipped: [], errors: [{ key: file, error: err?.message || String(err) }] };
    }
  }
}

// Magasin Worker sur Cloudflare R2 : meme surface que SupabaseBlobStore,
// un objet par cle (lab-meta.json, store-meta.json, lab-day-<date>.json,
// lab-observations.json). Le binding R2 fournit get/put/delete/list ; la
// coherence est forte et la sortie de donnees n'est pas facturee.
export class R2BlobStore {
  constructor(env = {}) {
    this.bucket = env.LAB_BUCKET || null;
    this.enabled = Boolean(this.bucket && typeof this.bucket.get === 'function' && typeof this.bucket.put === 'function');
    this.kind = 'r2';
    this.texts = new Map();
    this.parsed = new Map();
    this.synced = new Map();
    this.dirty = new Set();
    this.loaded = null;
    this.lastError = null;
  }

  async _getText(file) {
    if (!this.enabled) return null;
    const obj = await this.bucket.get(file);
    if (obj === null || obj === undefined) return null;
    if (typeof obj === 'string') return obj;
    if (typeof obj.text === 'function') return obj.text();
    return null;
  }

  async _putText(file, text) {
    await this.bucket.put(file, text);
  }

  async load() {
    if (this.loaded) return this.loaded;
    this.loaded = (async () => {
      if (!this.enabled) return { loaded: [] };
      const loaded = [];
      const accept = (key, text, validate) => {
        if (typeof text !== 'string' || this.texts.has(key)) return;
        if (validate) {
          try {
            JSON.parse(text);
          } catch {
            console.warn(`R2 hydrate: JSON invalide pour ${key}, objet ignoré`);
            return;
          }
        }
        this.texts.set(key, text);
        this.synced.set(key, digestOf(text));
        loaded.push(key);
      };
      const coreKeys = ['lab-meta.json', 'store-meta.json'];
      for (const key of coreKeys) accept(key, await this._getText(key), true);
      let meta = null;
      try { meta = JSON.parse(this.texts.get('lab-meta.json') || 'null'); } catch { meta = null; }
      // Fichier unique legacy seulement sans mode jours.
      if (!meta?.dayIndex) accept('lab-observations.json', await this._getText('lab-observations.json'), false);
      return { loaded };
    })().catch((err) => {
      this.lastError = err;
      this.loaded = null;
      throw err;
    });
    return this.loaded;
  }

  async refreshCore() {
    if (!this.enabled) return { refreshed: [] };
    const refreshed = [];
    for (const key of ['lab-meta.json', 'store-meta.json']) {
      if (this.dirty.has(key)) continue;
      const raw = await this._getText(key);
      if (typeof raw !== 'string') continue;
      try { JSON.parse(raw); } catch { continue; }
      if (this.texts.get(key) === raw) continue;
      this.texts.set(key, raw);
      this.parsed.delete(key);
      this.synced.set(key, digestOf(raw));
      refreshed.push(key);
    }
    return { refreshed };
  }

  async loadDays(days) {
    if (!this.enabled) return { loaded: [] };
    const wanted = [...new Set((days || []).map((d) => dayKeyOf(d)))].filter((k) => !this.texts.has(k));
    const loaded = [];
    for (const key of wanted) {
      const raw = await this._getText(key);
      if (typeof raw !== 'string' || this.texts.has(key)) continue;
      this.texts.set(key, raw);
      this.synced.set(key, digestOf(raw));
      loaded.push(key);
    }
    return { loaded };
  }

  dropText(file) {
    if (this.dirty.has(file)) return;
    this.texts.delete(file);
  }

  releaseDay(file) {
    if (this.dirty.has(file)) return false;
    this.texts.delete(file);
    this.parsed.delete(file);
    return true;
  }

  // Lecture brute du distant (fusion d'etat avant flush), meme role que
  // la requete REST Supabase pour le Worker.
  async readRemoteRaw(file) {
    if (!this.enabled) return null;
    try {
      const raw = await this._getText(file);
      return typeof raw === 'string' ? raw : null;
    } catch (err) {
      this.lastError = err;
      return null;
    }
  }

  async deleteKey(file) {
    this.texts.delete(file);
    this.parsed.delete(file);
    this.synced.delete(file);
    this.dirty.delete(file);
    if (!this.enabled) return { deleted: true };
    try {
      await this.bucket.delete(file);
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
    if (!this.enabled) return { saved, skipped, reason: 'r2 non configuré' };
    for (const file of STORE_FILES) if (!this.dirty.has(file)) skipped.push(file);
    // Meme ordre que Supabase : donnees d'abord, meta en dernier.
    const ordered = [
      ...STORE_FILES.filter((f) => this.dirty.has(f) && f !== 'lab-meta.json'),
      ...[...this.dirty].filter((f) => !STORE_FILES.includes(f)),
      ...(this.dirty.has('lab-meta.json') ? ['lab-meta.json'] : []),
    ];
    for (const file of ordered) {
      const text = this.texts.get(file) ?? (this.parsed.has(file) ? JSON.stringify(this.parsed.get(file)) : undefined);
      if (text === undefined) {
        errors.push({ key: file, error: 'contenu absent au flush' });
        continue;
      }
      try {
        await this._putText(file, text);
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

  async mergeFlush(file, mergeFn) {
    if (!this.enabled) return { saved: [], skipped: [file], reason: 'r2 non configuré' };
    try {
      const remoteRaw = await this._getText(file);
      let remote = null;
      if (typeof remoteRaw === 'string') {
        try { remote = JSON.parse(remoteRaw); } catch { throw new Error(`R2 mergeFlush ${file}: JSON distant invalide`); }
      }
      const localText = this.texts.get(file) ?? (this.parsed.has(file) ? JSON.stringify(this.parsed.get(file)) : undefined);
      if (localText === undefined) throw new Error(`R2 mergeFlush ${file}: contenu local absent`);
      let local;
      try { local = JSON.parse(localText); } catch { throw new Error(`R2 mergeFlush ${file}: JSON local invalide`); }
      const merged = mergeFn(remote, local);
      const text = JSON.stringify(merged);
      await this._putText(file, text);
      this.texts.set(file, text);
      this.parsed.set(file, merged);
      this.synced.set(file, digestOf(text));
      this.dirty.delete(file);
      return { saved: [file], skipped: [] };
    } catch (err) {
      this.lastError = err;
      return { saved: [], skipped: [], errors: [{ key: file, error: err?.message || String(err) }] };
    }
  }
}

// Magasin Worker sur Cloudflare D1 : meme surface que les autres magasins,
// un fichier = une suite de lignes kv_chunks (key, idx, text) jointes dans
// l'ordre. Le decoupage borne chaque ligne sous le plafond D1 de 2 Mo
// (un fichier-jour de pic depasse ce seuil en JSON d'un tenant). Le flush
// d'une cle est un batch transactionnel (delete + inserts).
const D1_CHUNK = 400000;

export class D1BlobStore {
  constructor(env = {}) {
    this.db = env.LAB_DB || null;
    this.enabled = Boolean(this.db && typeof this.db.prepare === 'function');
    this.kind = 'd1';
    this.texts = new Map();
    this.parsed = new Map();
    this.synced = new Map();
    this.dirty = new Set();
    this.loaded = null;
    this.lastError = null;
  }

  _chunksOf(text) {
    const chunks = [];
    if (!text) return [''];
    for (let i = 0; i < text.length; i += D1_CHUNK) chunks.push(text.slice(i, i + D1_CHUNK));
    return chunks;
  }

  async _getText(file) {
    if (!this.enabled) return null;
    const { results } = await this.db.prepare('SELECT text FROM kv_chunks WHERE key = ? ORDER BY idx').bind(file).all();
    if (!results?.length) return null;
    return results.map((r) => String(r.text ?? '')).join('');
  }

  async _getTexts(keys) {
    const out = new Map();
    if (!this.enabled) return out;
    const wanted = [...new Set(keys)];
    for (let i = 0; i < wanted.length; i += 80) {
      const batch = wanted.slice(i, i + 80);
      const placeholders = batch.map(() => '?').join(',');
      const { results } = await this.db.prepare(`SELECT key, idx, text FROM kv_chunks WHERE key IN (${placeholders}) ORDER BY key, idx`).bind(...batch).all();
      const acc = new Map();
      for (const row of results || []) {
        if (!acc.has(row.key)) acc.set(row.key, []);
        acc.get(row.key).push(String(row.text ?? ''));
      }
      for (const [k, parts] of acc) out.set(k, parts.join(''));
    }
    return out;
  }

  async _putText(file, text) {
    const chunks = this._chunksOf(text);
    const stmts = [
      this.db.prepare('DELETE FROM kv_chunks WHERE key = ?').bind(file),
      ...chunks.map((chunk, idx) => this.db.prepare('INSERT INTO kv_chunks (key, idx, text) VALUES (?, ?, ?)').bind(file, idx, chunk)),
    ];
    if (typeof this.db.batch === 'function') await this.db.batch(stmts);
    else for (const s of stmts) await s.run();
  }

  async load() {
    if (this.loaded) return this.loaded;
    this.loaded = (async () => {
      if (!this.enabled) return { loaded: [] };
      const loaded = [];
      const accept = (key, text, validate) => {
        if (typeof text !== 'string' || this.texts.has(key)) return;
        if (validate) {
          try {
            JSON.parse(text);
          } catch {
            console.warn(`D1 hydrate: JSON invalide pour ${key}, ligne ignorée`);
            return;
          }
        }
        this.texts.set(key, text);
        this.synced.set(key, digestOf(text));
        loaded.push(key);
      };
      const coreKeys = ['lab-meta.json', 'store-meta.json'];
      const coreTexts = await this._getTexts(coreKeys);
      for (const key of coreKeys) accept(key, coreTexts.get(key), true);
      let meta = null;
      try { meta = JSON.parse(this.texts.get('lab-meta.json') || 'null'); } catch { meta = null; }
      if (!meta?.dayIndex) accept('lab-observations.json', await this._getText('lab-observations.json'), false);
      return { loaded };
    })().catch((err) => {
      this.lastError = err;
      this.loaded = null;
      throw err;
    });
    return this.loaded;
  }

  async refreshCore() {
    if (!this.enabled) return { refreshed: [] };
    const refreshed = [];
    const keys = ['lab-meta.json', 'store-meta.json'].filter((k) => !this.dirty.has(k));
    const raws = await this._getTexts(keys);
    for (const key of keys) {
      const raw = raws.get(key);
      if (typeof raw !== 'string') continue;
      try { JSON.parse(raw); } catch { continue; }
      if (this.texts.get(key) === raw) continue;
      this.texts.set(key, raw);
      this.parsed.delete(key);
      this.synced.set(key, digestOf(raw));
      refreshed.push(key);
    }
    return { refreshed };
  }

  async loadDays(days) {
    if (!this.enabled) return { loaded: [] };
    const wanted = [...new Set((days || []).map((d) => dayKeyOf(d)))].filter((k) => !this.texts.has(k));
    const raws = await this._getTexts(wanted);
    const loaded = [];
    for (const key of wanted) {
      const raw = raws.get(key);
      if (typeof raw !== 'string' || this.texts.has(key)) continue;
      this.texts.set(key, raw);
      this.synced.set(key, digestOf(raw));
      loaded.push(key);
    }
    return { loaded };
  }

  dropText(file) {
    if (this.dirty.has(file)) return;
    this.texts.delete(file);
  }

  releaseDay(file) {
    if (this.dirty.has(file)) return false;
    this.texts.delete(file);
    this.parsed.delete(file);
    return true;
  }

  async readRemoteRaw(file) {
    if (!this.enabled) return null;
    try {
      const raw = await this._getText(file);
      return typeof raw === 'string' ? raw : null;
    } catch (err) {
      this.lastError = err;
      return null;
    }
  }

  async deleteKey(file) {
    this.texts.delete(file);
    this.parsed.delete(file);
    this.synced.delete(file);
    this.dirty.delete(file);
    if (!this.enabled) return { deleted: true };
    try {
      await this.db.prepare('DELETE FROM kv_chunks WHERE key = ?').bind(file).run();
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
    if (!this.enabled) return { saved, skipped, reason: 'd1 non configuré' };
    for (const file of STORE_FILES) if (!this.dirty.has(file)) skipped.push(file);
    const ordered = [
      ...STORE_FILES.filter((f) => this.dirty.has(f) && f !== 'lab-meta.json'),
      ...[...this.dirty].filter((f) => !STORE_FILES.includes(f)),
      ...(this.dirty.has('lab-meta.json') ? ['lab-meta.json'] : []),
    ];
    for (const file of ordered) {
      const text = this.texts.get(file) ?? (this.parsed.has(file) ? JSON.stringify(this.parsed.get(file)) : undefined);
      if (text === undefined) {
        errors.push({ key: file, error: 'contenu absent au flush' });
        continue;
      }
      try {
        await this._putText(file, text);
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

  async mergeFlush(file, mergeFn) {
    if (!this.enabled) return { saved: [], skipped: [file], reason: 'd1 non configuré' };
    try {
      const remoteRaw = await this._getText(file);
      let remote = null;
      if (typeof remoteRaw === 'string') {
        try { remote = JSON.parse(remoteRaw); } catch { throw new Error(`D1 mergeFlush ${file}: JSON distant invalide`); }
      }
      const localText = this.texts.get(file) ?? (this.parsed.has(file) ? JSON.stringify(this.parsed.get(file)) : undefined);
      if (localText === undefined) throw new Error(`D1 mergeFlush ${file}: contenu local absent`);
      let local;
      try { local = JSON.parse(localText); } catch { throw new Error(`D1 mergeFlush ${file}: JSON local invalide`); }
      const merged = mergeFn(remote, local);
      const text = JSON.stringify(merged);
      await this._putText(file, text);
      this.texts.set(file, text);
      this.parsed.set(file, merged);
      this.synced.set(file, digestOf(text));
      this.dirty.delete(file);
      return { saved: [file], skipped: [] };
    } catch (err) {
      this.lastError = err;
      return { saved: [], skipped: [], errors: [{ key: file, error: err?.message || String(err) }] };
    }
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
  // Magasin de test adossé à sa propre mémoire : rien à libérer (pas de
  // distant à recharger), on conserve les données seedées.
  releaseDay() { return false; }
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
  async mergeFlush(file, mergeFn) {
    const localText = this.texts.get(file) ?? (this.parsed.has(file) ? JSON.stringify(this.parsed.get(file)) : undefined);
    if (localText === undefined) return { saved: [], skipped: [], errors: [{ key: file, error: 'contenu absent au flush' }] };
    let local;
    try { local = JSON.parse(localText); } catch { return { saved: [], skipped: [], errors: [{ key: file, error: 'JSON local invalide' }] }; }
    let merged;
    try { merged = mergeFn(JSON.parse(JSON.stringify(local)), local); } catch (err) {
      return { saved: [], skipped: [], errors: [{ key: file, error: err?.message || String(err) }] };
    }
    const text = JSON.stringify(merged);
    this.texts.set(file, text);
    this.parsed.set(file, merged);
    this.dirty.delete(file);
    return { saved: [file], skipped: [] };
  }
}

// Adaptateur réglages/abonnements sur store-meta.json : même surface que
// CalibrationStore pour les appelants existants (alertes, auth, billing).
export class MiniSettings {
  constructor(store) {
    this.store = store;
    // Surcharges locales depuis le dernier flush réussi : au flush,
    // elles sont appliquées sur la copie distante relue (merge)
    // plutôt que d'écraser le fichier entier depuis notre copie.
    this._dirtySettingKeys = new Set();
    this._dirtySubscriptionIds = new Set();
    this._dirtyHeartbeatNames = new Set();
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
    this._dirtySettingKeys.add(String(key));
    return true;
  }

  _mergeOverlay(remote, local, overlay) {
    if (!remote || typeof remote !== 'object') return local;
    const merged = remote;
    if (!merged.settings || typeof merged.settings !== 'object') merged.settings = {};
    if (!merged.subscriptions || typeof merged.subscriptions !== 'object') merged.subscriptions = {};
    if (!merged.source_heartbeats || typeof merged.source_heartbeats !== 'object') merged.source_heartbeats = {};
    const localSettings = local?.settings && typeof local.settings === 'object' ? local.settings : {};
    const localSubs = local?.subscriptions && typeof local.subscriptions === 'object' ? local.subscriptions : {};
    const localHeartbeats = local?.source_heartbeats && typeof local.source_heartbeats === 'object' ? local.source_heartbeats : {};
    for (const key of overlay.settings) {
      if (Object.hasOwn(localSettings, key)) merged.settings[key] = localSettings[key];
    }
    for (const id of overlay.subscriptions) {
      if (Object.hasOwn(localSubs, id)) merged.subscriptions[id] = localSubs[id];
    }
    if (overlay.heartbeats.length) merged.source_heartbeats = { ...localHeartbeats };
    return merged;
  }

  // Flush immediat des fichiers dirty : le tick d'alertes rend l'etat
  // d'envoi durable apres chaque message, sans attendre la fin
  // d'invocation (sinon une invocation tuee perd les marques).
  // Pour store-meta.json, les surcharges locales sont fusionnées sur
  // la copie distante relue (mergeFlush) : les écritures des isolats
  // pairs intervenues depuis notre chargement survivent à notre flush.
  async flush() {
    const overlay = {
      settings: [...this._dirtySettingKeys],
      subscriptions: [...this._dirtySubscriptionIds],
      heartbeats: [...this._dirtyHeartbeatNames],
    };
    const hasOverlay = overlay.settings.length || overlay.subscriptions.length || overlay.heartbeats.length;
    if (!hasOverlay || typeof this.store.mergeFlush !== 'function') return this.store.flush();
    const merged = await this.store.mergeFlush('store-meta.json', (remote, local) => this._mergeOverlay(remote, local, overlay));
    if (merged.errors?.length) {
      // Merge impossible : ne surtout pas laisser le flush restant
      // réécrire la copie locale périmée par-dessus la distante.
      this.store.dirty.delete('store-meta.json');
      const rest = await this.store.flush();
      this.store.dirty.add('store-meta.json');
      return {
        saved: rest.saved || [],
        skipped: rest.skipped || [],
        errors: [...merged.errors, ...(rest.errors || [])],
      };
    }
    const rest = await this.store.flush();
    const errors = [...(merged.errors || []), ...(rest.errors || [])];
    const reason = merged.reason || rest.reason || null;
    if (!errors.length && !reason) {
      for (const key of overlay.settings) this._dirtySettingKeys.delete(key);
      for (const id of overlay.subscriptions) this._dirtySubscriptionIds.delete(id);
      for (const name of overlay.heartbeats) this._dirtyHeartbeatNames.delete(name);
    }
    return {
      saved: [...new Set([...(merged.saved || []), ...(rest.saved || [])])],
      skipped: rest.skipped || [],
      ...(errors.length ? { errors } : {}),
      ...(reason ? { reason } : {}),
    };
  }

  claimSettingOnce(key, value) {
    if (!key) return false;
    const meta = this._meta();
    const id = String(key);
    if (Object.prototype.hasOwnProperty.call(meta.settings, id)) return false;
    meta.settings[id] = String(value);
    this._save(meta);
    this._dirtySettingKeys.add(id);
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
    this._dirtySubscriptionIds.add(id);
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
    for (const name of Object.keys(clean)) this._dirtyHeartbeatNames.add(name);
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
