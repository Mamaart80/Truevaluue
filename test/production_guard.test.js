import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'production';
const { startServer } = await import('../server.js');

test('la production refuse de démarrer sans ADMIN_PASSCODE', async () => {
  const sources = {
    cfg: { port: 0, adminPasscode: null },
    scraper: {},
    polymarket: {},
  };
  await assert.rejects(() => startServer(sources), /ADMIN_PASSCODE/);
});

const LONG_SECRET = 'session-secret-de-test-suffisamment-long';

test('la production refuse de démarrer sans SESSION_SECRET exploitable', async () => {
  const sources = {
    cfg: { port: 0, adminPasscode: 'admin-test', sessionSecret: 'court' },
    scraper: {},
    polymarket: {},
  };
  await assert.rejects(() => startServer(sources), /SESSION_SECRET/);
});

test('la production refuse STORAGE_BACKEND=supabase sans URL/clé', async () => {
  const sources = {
    cfg: {
      port: 0,
      adminPasscode: 'admin-test',
      sessionSecret: LONG_SECRET,
      storageBackend: 'supabase',
      supabaseUrl: null,
      supabaseServiceKey: null,
    },
    scraper: {},
    polymarket: {},
  };
  await assert.rejects(() => startServer(sources), /STORAGE_BACKEND=supabase/);
});

test("la production refuse SYNC_MODE=external sans CRON_SECRET", async () => {
  const sources = {
    cfg: {
      port: 0,
      adminPasscode: 'admin-test',
      sessionSecret: LONG_SECRET,
      syncMode: 'external',
      cronSecret: null,
    },
    scraper: {},
    polymarket: {},
  };
  await assert.rejects(() => startServer(sources), /CRON_SECRET/);
});
