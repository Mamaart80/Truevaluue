// Stockage distant (Supabase / Postgres) pour un déploiement Render sans disque
// persistant. Aucune dépendance runtime : uniquement fetch + node:fs.
//
// Chaque fichier JSON du serveur est une ligne de la table `app_state` :
//   key   text PRIMARY KEY
//   value jsonb          -- contenu parsé
//   raw   text           -- octets exacts, pour une hydratation sans reformattage
//
// La clé `service_role` reste côté serveur : elle n'est jamais exposée au client.
// Les secrets sont lus depuis la config (eux-mêmes issus de .env / Render).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Le Lab passe en premier : son fichier doit être persisté même si un autre
// document (notamment gap_snapshots.json, très volumineux) échoue.
export const SUPABASE_FILES = Object.freeze([
  'lab-observations.json',
  'lab-meta.json',
  'observations.json',
  'signal_history.json',
  'store-meta.json',
  'gap_snapshots.json',
  // Dernier jeu de données /api/v2 : évite une collecte réseau au cold start.
  'api-snapshot.json',
]);

export function createSupabaseStorage({ cfg = {}, fetchImpl = fetch } = {}) {
  const url = String(cfg.supabaseUrl || '').replace(/\/+$/, '');
  const key = cfg.supabaseServiceKey || null;
  const enabled = cfg.storageBackend === 'supabase' && Boolean(url && key);
  const restUrl = `${url}/rest/v1/app_state`;
  const timeoutMs =
    Number.isFinite(Number(cfg.supabaseTimeoutMs)) && Number(cfg.supabaseTimeoutMs) > 0
      ? Number(cfg.supabaseTimeoutMs)
      : 30_000;
  const hydrateTimeoutMs =
    Number.isFinite(Number(cfg.supabaseHydrateTimeoutMs)) && Number(cfg.supabaseHydrateTimeoutMs) > 0
      ? Number(cfg.supabaseHydrateTimeoutMs)
      : Math.max(timeoutMs, 90_000);
  const withTimeout = (ms = timeoutMs) => AbortSignal.timeout(ms);

  const missing = [];
  if (cfg.storageBackend === 'supabase') {
    if (!url) missing.push('SUPABASE_URL');
    if (!key) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  }

  // Empreinte du dernier contenu connu : un fichier inchangé n'est pas
  // réécrit. Évite d'user inutilement la bande passante et les écritures.
  const synced = new Map();
  const digest = (body) => crypto.createHash('sha256').update(body).digest('hex');

  // Les clés secrètes (sb_secret_...) vont dans le header `apikey`. Les
  // anciennes clés service_role sont des JWT et acceptent aussi Bearer.
  const isLegacyJwt = String(key).startsWith('eyJ');
  const headers = () => ({
    apikey: key,
    ...(isLegacyJwt ? { Authorization: `Bearer ${key}` } : {}),
    Accept: 'application/json',
    'Content-Type': 'application/json',
  });

  const check = async (res, operation, rowKey) => {
    if (res.ok) return true;
    if (res.status === 404 && operation === 'get') return false;
    const text = typeof res.text === 'function' ? await res.text() : '';
    throw new Error(`Supabase ${operation} ${rowKey}: HTTP ${res.status} ${text.slice(0, 200)}`);
  };

  return {
    enabled,
    missing,
    backend: enabled ? 'supabase' : 'local',
    async hydrate(dataDir) {
      const loaded = [];
      if (!enabled) {
        return { loaded, reason: missing.length ? `config manquante: ${missing.join(', ')}` : 'backend local' };
      }
      // On ne récupère que `raw` (les octets exacts) : `value` fait double
      // emploi en transfert à chaque démarrage. Toutes les écritures du
      // flush incluent `raw`, donc aucune ligne légitime n'en est dépourvue.
      // Téléchargement complet de l'état : délai dédié, large, et un second
      // essai sur échec réseau avant d'abandonner l'hydratation.
      let res = null;
      let lastError = null;
      for (let attempt = 0; attempt < 2 && !res; attempt += 1) {
        try {
          res = await fetchImpl(`${restUrl}?select=key,raw`, {
            headers: headers(),
            signal: withTimeout(hydrateTimeoutMs),
          });
        } catch (err) {
          lastError = err;
          if (attempt === 0) console.warn(`Supabase hydrate: tentative 1 échouée (${err?.message || err}), nouvel essai…`);
        }
      }
      if (!res) throw lastError || new Error('Supabase hydrate: réseau indisponible');
      await check(res, 'get', 'app_state');
      const rows = await res.json();
      const byKey = new Map((Array.isArray(rows) ? rows : []).map((row) => [row.key, row]));
      for (const file of SUPABASE_FILES) {
        const row = byKey.get(file);
        if (!row) continue;
        if (typeof row.raw !== 'string') {
          console.warn(`Supabase hydrate: pas de contenu raw pour ${file}, ligne ignorée`);
          continue;
        }
        const text = row.raw;
        // Un document distant illisible ne doit ni écraser le fichier local
        // ni être marqué synchronisé : sinon le prochain flush pousserait
        // un état de repli par-dessus des données saines.
        try {
          JSON.parse(text);
        } catch {
          console.warn(`Supabase hydrate: JSON invalide pour ${file}, ligne ignorée`);
          continue;
        }
        const target = path.join(dataDir, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text, 'utf8');
        synced.set(file, digest(text));
        loaded.push(file);
      }
      return { loaded };
    },
    async flush(dataDir, { continueOnError = false } = {}) {
      const saved = [];
      const skipped = [];
      const errors = [];
      if (!enabled) {
        return { saved, skipped, reason: missing.length ? `config manquante: ${missing.join(', ')}` : 'backend local' };
      }
      for (const file of SUPABASE_FILES) {
        const target = path.join(dataDir, file);
        if (!fs.existsSync(target)) continue;
        const body = fs.readFileSync(target, 'utf8');
        const hash = digest(body);
        if (synced.get(file) === hash) {
          skipped.push(file);
          continue;
        }
        let value;
        try {
          value = JSON.parse(body);
        } catch {
          // Un JSON invalide ne doit pas être poussé : on le signale et on
          // continue pour ne pas bloquer la synchronisation des autres clés.
          console.warn(`Supabase flush: JSON invalide pour ${file}`);
          continue;
        }
        const res = await fetchImpl(restUrl, {
          method: 'POST',
          headers: { ...headers(), Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({ key: file, value, raw: body }),
          signal: withTimeout(),
        });
        try {
          await check(res, 'put', file);
        } catch (err) {
          if (!continueOnError) throw err;
          errors.push({ key: file, error: err?.message || String(err) });
          continue;
        }
        synced.set(file, hash);
        saved.push(file);
      }
      return { saved, skipped, ...(errors.length ? { errors } : {}) };
    },
  };
}
