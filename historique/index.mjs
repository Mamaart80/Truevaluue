/* global process */
/** Point d'entrée unique pour le branchement dans server.js. */
import path from 'node:path';
import { createHistoriqueStore } from './src/historique-store.mjs';
import { createHistoriqueCollector } from './src/historique-collector.mjs';
import { createHistoriqueRouter } from './src/historique-router.mjs';

export async function createHistorique({
  config = process.env,
  dataDir = path.resolve('data'),
  cronSecret = null,
  seasonUrl,
  htUrl,
} = {}) {
  const store = createHistoriqueStore({ config, dataDir });
  const hydration = await store.hydrate();
  const collector = createHistoriqueCollector({ store, ...(seasonUrl ? { seasonUrl } : {}), ...(htUrl ? { htUrl } : {}) });
  const router = createHistoriqueRouter({ store, collector, secret: cronSecret });
  return {
    store,
    collector,
    router,
    hydration,
    runBatch: (options) => collector.runBatch(options),
    status: () => ({
      ...collector.latest(),
      storage: store.enabled ? 'supabase' : 'local',
      running: collector.isRunning(),
    }),
  };
}

export { createHistoriqueStore, createHistoriqueCollector, createHistoriqueRouter };
