# Branchement sur le service Render existant

Le module vit dans `historique/` : aucun fichier existant n'a été réécrit, à part
les **4 petites insertions** ci-dessous dans `server.js`.

## Ce qui a été ajouté à `server.js`

1. Import :
   ```js
   import { createHistorique } from './historique/index.mjs';
   ```
2. Initialisation près de `remoteStorage` (hydratation Supabase au démarrage) :
   ```js
   const historiquePromise = createHistorique({
     dataDir: path.dirname(calibration.filePath),
     cronSecret: cfg.cronSecret,
   }).then((module) => {
     app.use('/observatoire-historique', module.router);
     return module;
   }).catch((error) => { /* log */ return null; });
   ```
3. Dans `runSyncAndFlush()`, juste après la collecte Flashscore :
   ```js
   const historique = await historiquePromise;
   historiqueBatch = (await historique?.runBatch({ limit: 8 })) || null;
   ```
4. `historique: historiqueBatch` ajouté à la réponse du cron.

Le cron Cloudflare existant n'a **pas** été modifié : il appelle déjà
`/api/cron/sync`, qui déclenche maintenant aussi un lot historique.

## Stockage

Deux nouvelles clés dans la table `app_state` (aucune modification de
`src/supabaseStorage.js`) :

- `historique-observations.json` — tableau d'observations
- `historique-meta.json` — curseur `cursor`, `total`, `seasonUrl`, `htScores`, `lastBatch`

Elles utilisent `SUPABASE_URL` + `SUPABASE_SECRET_KEY` (ou
`SUPABASE_SERVICE_ROLE_KEY`) déjà configurés sur Render. Un fichier local
identique sert de cache ; Supabase fait foi au redémarrage.

## Page dédiée

`https://<service>/observatoire-historique` (GET) — page autonome, sans dépendance
avec `/site` :

- `GET api/status` — état du curseur et du stockage
- `GET api/observations?limit&offset&date&league&q` — observations filtrées
- `GET api/observation/:fixtureId` — fiche détail
- `GET api/metrics` — métriques par marché (moteur `labV2.js` vendored)
- `POST api/collect` — déclenche un lot manuel ; exige l'en-tête
  `X-Cron-Secret: <CRON_SECRET>` ; corps `{ "limit": 20, "htOdds": false }`

## Débit

Le cron prélève 8 matchs par passage (~50 s : 3 appels BetExplorer par match à
~2 s). Le curseur est persisté après chaque match ; un lot interrompu reprend au
match suivant. Une saison de 380 matchs met donc ~48 passages, soit ~8 h.
Le catalogue est mis en cache une heure en mémoire.

`htOdds` est désactivé par défaut dans le cron : les cotes mi-temps viennent
d'OddsPortal, qui rate-limit agressivement. Les scores mi-temps sont chargés une
seule fois depuis la première page d'archives (50 matchs). Les autres matchs
restent en signature partielle (`?`), sans valeur inventée.

## Vérification

```bash
cd historique && npm test      # 9 tests, aucun réseau
```

En local sans Supabase, le module fonctionne en stockage JSON local (`data/`).
