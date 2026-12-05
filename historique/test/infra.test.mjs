import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createHistoriqueStore, OBS_KEY, META_KEY } from '../src/historique-store.mjs';
import { createHistoriqueRouter } from '../src/historique-router.mjs';
import { PAGE_HTML } from '../src/historique-page.mjs';

test('stockage Supabase : hydratation, écriture locale et upsert', async () => {
  const calls = [];
  const observations = [{ fixtureId: 'abc', date: '2025-05-25', source: 'betexplorer' }];
  const meta = { cursor: 1, seasonUrl: 'saison', htScores: {}, lastBatch: null };
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (options.method === 'POST') return { ok: true, status: 201 };
    return {
      ok: true,
      status: 200,
      json: async () => [
        { key: OBS_KEY, value: observations, raw: JSON.stringify(observations) },
        { key: META_KEY, value: meta, raw: JSON.stringify(meta) },
      ],
    };
  };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'historique-'));
  const store = createHistoriqueStore({
    config: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'secret' },
    dataDir: dir,
    fetchImpl: fakeFetch,
  });
  const status = await store.hydrate();
  assert.equal(status.enabled, true);
  assert.equal(status.observations, 1);
  assert.equal(store.getMeta().cursor, 1);
  assert.equal(JSON.parse(await readFile(path.join(dir, OBS_KEY), 'utf8')).length, 1);

  await store.setObservations([...observations, { fixtureId: 'def' }]);
  await store.setMeta({ ...meta, cursor: 2 });
  const flush = await store.flush();
  assert.deepEqual(flush.saved, [OBS_KEY, META_KEY]);
  const posts = calls.filter((c) => c.options.method === 'POST');
  assert.equal(posts.length, 2);
  assert.match(posts[0].options.headers.Prefer, /merge-duplicates/);
  assert.equal(JSON.parse(posts[0].options.body).key, OBS_KEY);
});

test('stockage local : repli sans Supabase', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'historique-local-'));
  const store = createHistoriqueStore({ config: {}, dataDir: dir });
  const status = await store.hydrate();
  assert.equal(status.enabled, false);
  assert.equal(status.observations, 0);
});

test('routeur et page dédiée', () => {
  const router = createHistoriqueRouter({ store: {}, collector: {} });
  assert.equal(typeof router, 'function');
  assert.match(PAGE_HTML, /Observatoire/);
  assert.match(PAGE_HTML, /api\/observations/);
});
