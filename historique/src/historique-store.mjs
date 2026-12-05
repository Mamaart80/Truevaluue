/* global process, console, fetch */
/**
 * Stockage de l'Observatoire historique dans la table `app_state` de Supabase.
 * Clés dédiées : aucune modification du code de stockage existant n'est nécessaire.
 * Le fichier local sert de cache sur le disque volatile de Render.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const OBS_KEY = 'historique-observations.json';
export const META_KEY = 'historique-meta.json';

const DEFAULT_META = Object.freeze({ cursor: 0, seasonUrl: null, htScores: {}, lastBatch: null });

function readEnv(config, name) {
  const value = config?.[name];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function createHistoriqueStore({ config = process.env, dataDir = path.resolve('data'), fetchImpl = fetch } = {}) {
  const url = (readEnv(config, 'SUPABASE_URL') || '').replace(/\/+$/, '');
  const key = readEnv(config, 'SUPABASE_SECRET_KEY') || readEnv(config, 'SUPABASE_SERVICE_ROLE_KEY');
  const enabled = Boolean(url && key);
  const restUrl = `${url}/rest/v1/app_state`;
  const localPath = (name) => path.join(dataDir, name);
  const headers = () => ({
    apikey: key,
    ...(String(key).startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
    Accept: 'application/json',
    'Content-Type': 'application/json',
  });

  let observations = [];
  let meta = { ...DEFAULT_META };
  const dirty = new Set();

  const readLocal = async (name, fallback) => {
    try {
      return JSON.parse(await readFile(localPath(name), 'utf8'));
    } catch {
      return fallback;
    }
  };

  const hydrate = async () => {
    let fromRemote = null;
    if (enabled) {
      try {
        const res = await fetchImpl(`${restUrl}?select=key,raw,value`, { headers: headers() });
        if (!res.ok) throw new Error(`Supabase GET ${res.status}`);
        const rows = await res.json();
        fromRemote = new Map((Array.isArray(rows) ? rows : []).map((row) => [row.key, row]));
      } catch (error) {
        console.error(`[historique] hydratation Supabase impossible: ${error.message}`);
      }
    }
    const remoteObs = fromRemote?.get(OBS_KEY);
    const remoteMeta = fromRemote?.get(META_KEY);
    observations = remoteObs
      ? typeof remoteObs.raw === 'string'
        ? JSON.parse(remoteObs.raw)
        : remoteObs.value
      : await readLocal(OBS_KEY, []);
    meta = remoteMeta
      ? typeof remoteMeta.raw === 'string'
        ? JSON.parse(remoteMeta.raw)
        : remoteMeta.value
      : await readLocal(META_KEY, { ...DEFAULT_META });
    if (!Array.isArray(observations)) observations = [];
    meta = { ...DEFAULT_META, ...(meta && typeof meta === 'object' ? meta : {}) };
    await mkdir(dataDir, { recursive: true });
    await writeFile(localPath(OBS_KEY), JSON.stringify(observations, null, 2));
    await writeFile(localPath(META_KEY), JSON.stringify(meta, null, 2));
    return { enabled, observations: observations.length, cursor: meta.cursor, source: fromRemote ? 'supabase' : 'local' };
  };

  const persistLocal = async (name, value) => {
    await mkdir(dataDir, { recursive: true });
    await writeFile(localPath(name), JSON.stringify(value, null, 2));
  };

  const flush = async () => {
    const saved = [];
    const errors = [];
    if (!enabled) return { enabled: false, saved, reason: 'SUPABASE_URL ou clé service manquant' };
    for (const name of [...dirty]) {
      const value = name === OBS_KEY ? observations : meta;
      const body = JSON.stringify(value);
      try {
        const res = await fetchImpl(restUrl, {
          method: 'POST',
          headers: { ...headers(), Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({ key: name, value, raw: body }),
        });
        if (!res.ok) throw new Error(`Supabase PUT ${name}: HTTP ${res.status}`);
        saved.push(name);
        dirty.delete(name);
      } catch (error) {
        errors.push({ key: name, error: error.message });
      }
    }
    return { enabled: true, saved, errors };
  };

  return {
    enabled,
    keys: [OBS_KEY, META_KEY],
    hydrate,
    flush,
    getObservations: () => observations,
    getMeta: () => ({ ...meta }),
    setObservations(list) {
      observations = Array.isArray(list) ? list : [];
      dirty.add(OBS_KEY);
      return persistLocal(OBS_KEY, observations);
    },
    setMeta(next) {
      meta = { ...DEFAULT_META, ...(next || {}) };
      dirty.add(META_KEY);
      return persistLocal(META_KEY, meta);
    },
  };
}
