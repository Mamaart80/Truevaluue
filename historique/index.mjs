/* global process, console */
/** Point d'entrée unique pour le branchement dans server.js. */
import path from 'node:path';
import { createHistoriqueStore } from './src/historique-store.mjs';
import { createHistoriqueCollector } from './src/historique-collector.mjs';
import { createHistoriqueRouter } from './src/historique-router.mjs';

/**
 * Le routeur est construit immédiatement (montage synchrone dans Express,
 * avant le gestionnaire 404) ; l'hydratation Supabase continue en tâche de fond
 * et est attendue par les lectures/écritures qui en dépendent.
 */
export function createHistorique({
  config = process.env,
  dataDir = path.resolve('data'),
  cronSecret = null,
  seasonUrl,
  htUrl,
} = {}) {
  const store = createHistoriqueStore({ config, dataDir });
  const hydration = store.hydrate();
  const hydrationReady = hydration.catch((error) => {
    console.error('[historique] hydratation impossible:', error?.message || error);
    return null;
  });
  const collector = createHistoriqueCollector({
    store,
    hydration: hydrationReady,
    ...(seasonUrl ? { seasonUrl } : {}),
    ...(htUrl ? { htUrl } : {}),
  });
  const router = createHistoriqueRouter({ store, collector, secret: cronSecret, hydration: hydrationReady });
  return {
    store,
    collector,
    router,
    hydration: hydrationReady,
    runBatch: (options) => collector.runBatch(options),
    status: () => ({
      ...collector.latest(),
      storage: store.enabled ? 'supabase' : 'local',
      running: collector.isRunning(),
    }),
  };
}

export { createHistoriqueStore, createHistoriqueCollector, createHistoriqueRouter };
