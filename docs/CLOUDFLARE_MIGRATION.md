# Migration Cloudflare Workers (tier gratuit) — chantier Worker

> Cible : remplacer le service Render suspendu (facturation) par un Worker
> Cloudflare **gratuit**, sans carte bancaire. Le même stockage Supabase et
> les mêmes calculs sont réutilisés ; seul le runtime change (Express/Node
> → handler `fetch` Workers).
>
> État au 2026-12-10 : **code prêt et vérifié, non déployé** (aucun token
> Cloudflare dans cet environnement). Vérifications faites : suite
> `node --test` (dont `test/worker.test.js`), `wrangler deploy --dry-run`
> (bundle 184 Kio, assets OK), et démarrage réel dans workerd en local
> (SPA + CSP, pages légales, login admin, overview masqué, 410 Écarts,
> cron sans secret refusé). Reste à faire par l'utilisateur : secrets +
> `wrangler deploy` + repointage Telegram (voir « Bascule »).

## Correspondance Render → Workers

| Render (Express) | Worker (`worker/`) |
|---|---|
| `server.js` (routes, timers) | `worker/index.js` : routeur `fetch`, mêmes routes et mêmes calculs |
| `src/supabaseStorage.js` + fichiers `data/*.json` | `worker/store.js` : mêmes clés `app_state` (`lab-observations.json`, `lab-meta.json`, `store-meta.json`), aucun transfert de données |
| Cron Cloudflare externe toutes les 10 min → `POST /api/cron/sync` | Cron **natif** chaque minute (`worker/wrangler.toml`) : un micro-lot par tick ; `POST /api/cron/sync` reste accepté (compat, secret `CRON_SECRET`) |
| Collecte complète à chaque passage (~55 appels) | `worker/collect.js` : micro-lots de 6 cotes/tick (+ résultats 1 tick sur 5), progression persistée (`labProgress` dans la méta) |
| Fichiers statiques Express | Binding `ASSETS` sur `site/`, servi par le Worker d'abord (CSP, `X-Robots-Tag`), repli SPA sur `index.html` |
| Processus unique, mémoire partagée | État en cache d'isolate, rechargé depuis Supabase à froid ; lectures agrégées cachées par version de données |

`server.js` et le service Render restent **intacts** : c'est le chemin de
retour arrière (voir « Retour arrière »).

## Pourquoi le gratuit devient tenable — et ses limites restantes

Limites du tier gratuit : **10 ms CPU**/invocation, **50 subrequests**,
**128 Mo** de mémoire, 100 000 requêtes/jour.

Budget subrequests par tick cron (cible) :

| Étape | Subrequests |
|---|---|
| Hydratation (isolate chaud : 0 ; froid : 1 GET filtré sur les 3 clés) | 0–1 |
| Lot de cotes (feed 1 + ≤ 6 cotes + ≤ 6 mi-temps de matchs terminés) | ≤ 13 (+ refreshs rares hash/fsign) |
| Tick résultats (1 sur 5) | 1 |
| Flush Supabase (seulement les fichiers modifiés) | 0–3 |
| Alertes Telegram (borné par le plafond journalier par abonné) | selon livraisons |
| **Total typique** | **≈ 15–20 sur 50** |

CPU — mesures indicatives (V8/Node, jeu synthétique de 632 observations,
4,5 Mio de JSON ; le fichier réel fait ~8 Mio) :

| Opération | Mesure |
|---|---|
| Parser le fichier d'observations | ~25 ms |
| Le re-sérialiser (flush) | ~25 ms |
| `/overview` à froid (parse inclus) | ~60 ms |
| `/configurations` à froid | ~195 ms |
| `/performance` (cache chaud) | ~23 ms |
| `/movements` (cache chaud) | ~14 ms |
| `/matches` / `/patterns` (chaud) | ~2–5 ms |

Optimisations déjà appliquées pour rester sous les limites :

- **Chargement paresseux** : le gros fichier n'est parsé que pour les
  routes du Lab ; santé/auth/alertes d'un isolate froid ne le paient pas.
- Hydratation filtrée sur les 3 clés, **validation par parsing
  supprimée** pour le gros fichier (parsing unique, à la demande).
- Empreinte **SHA-256 native** au lieu d'une boucle JS ; flush construit
  le corps par concaténation (une seule sérialisation, zéro re-parsing).
- Enregistrements par observation en **cache WeakMap** : les requêtes par
  code/marge/ligue réutilisent le même travail au lieu de le refaire.
- Cache de réponses borné (24 entrées) pour protéger les 128 Mo.
- **Rétention 90 jours** (`LAB_RETENTION_DAYS=90` dans
  `worker/wrangler.toml`) : à ~60 observations/jour, le fichier unique
  atteindrait ~70 Mio à 365 jours — ingérable en mémoire comme en CPU.

**Limite restante, à connaître** : à froid, les lectures agrégées
(`configurations`, `performance`, `movements`) et l'écriture du fichier
unique par tick dépassent encore les 10 ms CPU du gratuit sur un gros
jeu. En isolate chaud, les caches absorbent l'essentiel. C'est le
travail de la Phase 2 ci-dessous ; ne pas relever la rétention avant
mesure en production (`wrangler tail`, erreurs « CPU time limit
exceeded »).

### Phase 2 (implémentée : Supabase reste le magasin, pas de KV)

Le « JSON » historique est la ligne `lab-observations.json` de la table
Supabase `app_state` (tout le dataset dans une seule valeur). La Phase 2
le remplace progressivement, toujours dans Supabase :

1. **Fichiers par jour** `lab-day-<date>.json` (même table `app_state`) :
   chaque tick ne sérialise que le jour touché ; migration automatique
   depuis le fichier unique au premier tick (l'ancien fichier reste en
   place comme secours, la méta écrite en dernier fait foi).
2. **Compteurs par jour** dans `lab-meta.json` (`dayIndex` : total,
   complets, vérifiés/conflits, par marché, à venir/joués, évaluables,
   ligues…) → `/overview` et les comptes de `/matches` sans parser les
   observations. L'hydratation lit la méta (et les réglages) d'abord et
   saute le téléchargement du fichier legacy quand l'index est présent.
   Rétention : éviction d'un jour entier par tick au plus.
3. **Matches paresseux** : seuls les jours nécessaires à la page sont
   chargés (défaut récent et filtres date/à-venir/passés) ; tout autre
   filtre retombe sur le parcours complet, inchangé.
4. **Pas encore précalculés** : `configurations`/`performance`/
   `patterns`/`movements` assemblent toujours le dataset complet (cache
   d'isolate, textes bruts libérés après parsing pour tenir la mémoire).

Pourquoi pas Cloudflare KV : limite de 25 Mio/valeur (le blob historique
l'aurait atteint vers ~1 600 observations), quota d'écritures gratuit
(1 000/jour) incompatible avec un flush par tick, cohérence éventuelle
entre l'écriture du cron et les lectures immédiates.

## Secrets et variables

À créer avec `wrangler secret put <NOM> -c worker/wrangler.toml`
(jamais dans le dépôt). En local, `worker/.dev.vars` (gitignoré) :

| Secret | Rôle | Obligatoire |
|---|---|---|
| `ADMIN_PASSCODE` | Amorçage/secours admin (inchangé) | **oui** |
| `SESSION_SECRET` | Sessions stables entre isolates (≥ 16 car.) | **oui** |
| `SUPABASE_URL` | Même projet que Render | **oui** |
| `SUPABASE_SECRET_KEY` | Même clé que Render (`sb_secret_…` ou legacy) | **oui** |
| `CRON_SECRET` | Protège `POST /api/cron/sync` (compat) | oui si l'endpoint externe est utilisé |
| `TELEGRAM_BOT_TOKEN` | Auth Mini App, alertes, facturation | oui (alertes/auth) |
| `TELEGRAM_WEBHOOK_SECRET` | Vérifie le webhook bot | oui si webhook repointé |
| `TELEGRAM_ADMIN_CHAT_ID` | Alertes admin de santé de collecte | recommandé |
| `TELEGRAM_BOT_USERNAME` | Lien du bot dans l'interface | optionnel |
| `PUBLIC_BASE_URL` | URL publique finale (domaine workers.dev ou perso) | après 1er déploiement |

Variables non secrètes déjà dans `worker/wrangler.toml` :
`LAB_RETENTION_DAYS=90`, `WORKER_BATCH_SIZE=6`,
`FLASHSCORE_DELAY_MS=400` (mur d’un tick ~5 s au lieu de ~12–20 s). `PAYMENTS_ENABLED`
reste absent (= désactivé) tant que l'abonnement n'est pas lancé.

Prérequis d'accès (au choix, hors dépôt) : `npx wrangler login`, ou
`CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` dans l'environnement
d'exécution de la commande de déploiement.

## Bascule

```bash
# 1. Secrets (voir tableau), puis déploiement :
npm run worker:deploy            # wrangler deploy -c worker/wrangler.toml
# L'URL workers.dev est affichée à la fin (https://truevalue.<compte>.workers.dev)

# 2. Fixer l'URL publique canonique, puis redéployer n'est pas requis
#    pour un secret déjà défini à la création ; le créer avant le 1er
#    déploiement si l'URL workers.dev est déjà connue.
npx wrangler secret put PUBLIC_BASE_URL -c worker/wrangler.toml   # y coller l'URL https://...

# 3. Suivre les ticks cron :
npm run worker:tail
```

Puis, côté Telegram (token du bot, à exécuter par l'utilisateur) :

1. `setWebhook` → `https://<domaine>/api/billing/telegram-webhook` avec
   `secret_token` = `TELEGRAM_WEBHOOK_SECRET` (l'ancien webhook pointe
   encore sur Render).
2. Bouton Mini App du bot (BotFather) → nouvelle URL `https://<domaine>/`.

Enfin, éteindre l'ancien relais : supprimer le worker/cron
`truevalue-cron` (`cloudflare/`, toutes les 10 min vers Render) pour ne
pas doubler les appels ; ne **pas** le repointer vers le nouveau domaine.

Vérifications après bascule :

- `GET /api/health` → 200 ; `GET /api/ready` → 200 quand Supabase est
  configuré et la dernière collecte < 24 h (503 sinon, liste des causes).
- `GET /api/observatoire/overview` en anonyme : source réduite à
  `{active, blocked}` ; connecté admin : détail complet.
- Connexion admin (Mini App ou `/api/auth/admin/login`) puis collecte
  manuelle `POST /api/lab/v2/collect` sur une date : le compteur
  d'observations augmente dans l'overview suivant.
- `wrangler tail` : un tick par minute (`kind=odds`, sauf 1 sur 5
  `kind=results`), flush sans erreur, aucune erreur CPU. Une alerte
  Telegram admin part en cas de blocage/panne ≥ 2 h si
  `TELEGRAM_ADMIN_CHAT_ID` est défini.
- Anciennes routes Écarts : `410` avec en-tête `Link: successor-version`.

## Retour arrière

Le Worker écrit toujours dans la même table Supabase `app_state`.
Retour vers le serveur Render (pré-Phase 2) : le code historique ne lit
que `lab-observations.json`, figé depuis la migration. Avant de revenir
en arrière, fusionner les fichiers-jours dans ce fichier unique avec
`npm run merge:lab-days -- --apply`, puis résilier la suspension Render,
redéployer, et repointer webhook Telegram et bouton Mini App.

## Coût

0 $ : Worker gratuit (cron 1 440 invocations/jour + lectures ≪
100 000/jour), Supabase inchangé, aucun autre service. La seule
contrainte durable est le budget CPU de 10 ms, géré par les
optimisations ci-dessus puis la Phase 2.

## Stockage D1 (migration depuis Supabase, décembre 2026)

Le quota d'egress Supabase (5 Go/mois, épuisé sur le cycle du 30/11)
a mis les routes de données en 503 : chaque tick de cron et chaque
expiration de cache relisaient jusqu'à ~20 Mo de fichiers-jours. Le
magasin est donc passé à Cloudflare D1, en mode blob d'abord :
`D1BlobStore` (`worker/store.js`), table `kv_chunks` (une ligne par
chunk de 400 000 caractères, schéma dans `worker/d1-schema.sql`),
même découpage par clé que Supabase (`lab-meta.json`,
`store-meta.json`, `lab-day-<date>.json`). Le Worker choisit D1 dès
que `env.LAB_DB` existe, sinon R2 (`LAB_BUCKET`, code conservé en
repli), sinon Supabase.

Avantages pour ce problème : pas de facturation au Go transféré
(quotas en lignes lues/écrites par jour — notre régime est ~7 000
écritures/jour en conception bornée, très loin des 100 000 gratuites),
flush d'une clé en un batch transactionnel, et base prête pour la
phase normalisée (voir `PLAN-MIGRATION-D1.md`). Contrepartie : plafond
de 500 Mo par base en gratuit — tenir la rétention à 90 jours ou
passer en Workers Paid avant de l'augmenter.

En local : `wrangler dev -c worker/wrangler.toml` simule la base.
Import initial : génération d'un SQL d'inserts chunkés depuis un
export `app_state-*.json`, puis
`npx wrangler d1 execute truevalue-lab --remote --file=<import.sql>`.
Retrait des secrets `SUPABASE_URL` / `SUPABASE_SECRET_KEY` du Worker
après vérification post-bascule (ils restent le repli tant que le
binding D1 n'est pas en place).
