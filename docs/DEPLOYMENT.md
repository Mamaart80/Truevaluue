# Déploiement — Render (gratuit) + Supabase (base de données)

> État : **déployé**. Le code est poussé sur `Mamaart80/Truevaluue` (`main`) et Render déploie automatiquement la branche.
>
> **Migration en préparation** : le service Render gratuit est suspendu
> (facturation/heures+bande passante épuisées). La cible gratuite sans
> carte est le Worker Cloudflare dans `worker/` — voir
> [`CLOUDFLARE_MIGRATION.md`](CLOUDFLARE_MIGRATION.md) (secrets, bascule,
> budgets de limites, Phase 2). Le présent document reste la référence
> du chemin Render (retour arrière) tant que la bascule n'a pas eu lieu.

## Architecture cible

```
Cloudflare Cron Trigger (toutes les 10 min)
        │ POST /api/cron/sync  (X-Cron-Secret)
        ▼
Render Web Service (plan gratuit, Node >= 22)
        │  JSON local éphémère (cache)
        │  hydrate au démarrage ◀── Supabase Postgres (table app_state)
        └──> alertes Telegram (bot token)
```

Le plan gratuit Render n'a **pas de disque persistant** : les fichiers `data/*.json` sont hydratés depuis Supabase au démarrage, puis réécrits dans Supabase à chaque synchronisation. Le timer intégré au process est désactivé (`SYNC_MODE=external`) : c'est le cron Cloudflare qui déclenche les synchronisations. Le flush compare une empreinte SHA-256 : un fichier inchangé n'est pas réenvoyé.

## Base de données Supabase

Un seul modèle : la table `app_state` (`key text PRIMARY KEY`, `value jsonb`, `raw text`, `updated_at`) contient les six documents persistés :

| Clé | Contenu |
|---|---|
| `store-meta.json` | réglages, abonnements, heartbeats des sources |
| `lab-observations.json` | observations Observatoire (Flashscore) |
| `lab-meta.json` | curseurs et état de collecte Observatoire |

Le serveur utilise **exclusivement la clé `service_role`**, côté serveur. RLS est activée sans politique anon/authenticated : aucune clé publique ne peut lire ou écrire ces données. La clé anon n'est pas utilisée par le projet.

### Mise en place

1. Créer le projet Supabase.
2. Exécuter [`supabase/schema.sql`](../supabase/schema.sql) dans le SQL Editor.
3. Si le serveur tournait déjà avec des données locales, importer l'existant :
   ```bash
   node scripts/supabase-import.mjs
   ```
4. Renseigner `SUPABASE_URL` et `SUPABASE_SECRET_KEY` (clé `sb_secret_...`, ou l'ancienne `service_role` en legacy) dans Render (dashboard) et, pour les tests locaux, dans `.env` (gitignoré). Le serveur envoie la clé dans le header `apikey` ; pour une clé JWT legacy il ajoute aussi `Authorization: Bearer`.

## Secrets à fournir

À placer dans `.env` en local **et** dans le dashboard Render :

- `ADMIN_PASSCODE` — obligatoire en production (garde-fou au démarrage).
- `SESSION_SECRET` — sessions signées.
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` — alertes et validation `initData`.
- `TELEGRAM_ADMIN_CHAT_ID` — optionnel : chat privé de l’administrateur avec le bot pour les alertes de santé de collecte (blocage, panne ≥ 2 h, rétablissement ; une fois par épisode).
- `CRON_SECRET` — secret partagé avec le Worker.
- `NOWPAYMENTS_ENABLED`, `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`, `NOWPAYMENTS_SANDBOX` — paiement crypto (interrupteur séparé ; `PAYMENTS_ENABLED` reste le maître de l'accès). Tester en sandbox d'abord (`NOWPAYMENTS_SANDBOX=1`, clés du compte sandbox), garder « Do not process wrong-asset deposits » actif dans le dashboard au départ ; l'IPN n'active l'abonnement que sur statut `finished` (signature `x-nowpayments-sig` vérifiée). Prix USD : `NOWPAYMENTS_PRICE_WEEK_USD` / `_MONTH_USD` / `_YEAR_USD` (défauts 6,5 / 26 / 190).
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` — base de données.
- Observatoire : `FLASHSCORE_ENABLED`, `FLASHSCORE_GEO`, `FLASHSCORE_DELAY_MS`, `LAB_BACKFILL_DAYS`, `LAB_BATCH_SIZE`.

`PAYMENTS_ENABLED=0` reste la valeur par défaut.

En production, le démarrage **échoue explicitement** si `ADMIN_PASSCODE`, `SESSION_SECRET` (≥ 16 caractères) ou — selon le mode — les variables Supabase / `CRON_SECRET` manquent, plutôt que de servir un état dégradé silencieux. `GET /api/ready` (503 si stockage incohérent, persistance en erreur ou aucune source fraîche passé le délai de grâce) complète `GET /api/health` (liveness).

Sauvegarde applicative de `app_state` : `npm run backup:supabase` exporte toutes les lignes vers `backups/app_state-<horodatage>.json` (dossier gitignoré). En complément, le tick cron du Worker écrit chaque jour une sauvegarde de `store-meta.json` (réglages, abonnements, promos, commissions) sous la clé `backup-store-meta-<date>.json` (rétention 14 jours) ; restauration : `RESTORE_CONFIRM=1 npm run backup:restore [-- --date=YYYY-MM-DD]` (l'état courant est d'abord recopié en `backup-store-meta-pre-restore-…`). Les observations de l'Observatoire terminées sont purgées au-delà de `LAB_RETENTION_DAYS` (défaut 365, 0 = désactivé).

## Alertes Telegram

Une seule famille, anti-spam par abonné et plafond quotidien (`ALERT_DAILY_CAP`, mergé avec les réglages par abonné validés et bornés côté serveur) :

- **Observatoire** : uniquement les nouveautés — observation jamais signalée (`firstCapturedAt` il y a moins de 6 h), match du jour non terminé, signature complète d'intensité forte/extrême ; désactivable par abonné (`observatoire: false`), filtre optionnel « suivis Observatoire » (configuration/marché/ligue/niveau).

Le `chat_id` d'un abonné ne vient que des commandes du bot (`/start` le mémorise sans activer, `/alertes` active) : l'API `/api/v2/alertes` refuse une activation sans chat connu (409) et n'accepte jamais un `chat_id` fourni par le client. Heures calmes optionnelles par abonné : 22 h–8 h dans `ALERT_QUIET_TZ` (défaut `Europe/Paris`). Un échec 403/400 de Telegram désactive l'abonnement concerné au lieu de réessayer indéfiniment ; les journaux d'envoi des jours anciens sont purgés à chaque tick.

## Vérification

```bash
curl -X POST https://truevalue-zsw1.onrender.com/api/cron/sync \
  -H "X-Cron-Secret: …" -H 'Content-Type: application/json' -d '{}'
```

La réponse contient `stockage: {saved: [...], skipped: [...]}` et `lab.dates[]`.

## Vérification UI dans un navigateur distant (Browserless)

`npm run verify:ui` peut exécuter le parcours Playwright dans un navigateur managé Browserless au lieu du Chromium local.

1. Copier un jeton depuis le dashboard Browserless (https://browserless.io/account/).
2. Le placer dans `.env` (gitignoré) ou dans l'environnement : `BROWSERLESS_TOKEN=…`.
3. Contrôler la connexion seule : `npm run browserless:smoke` (charge https://example.com).
4. Lancer le parcours complet : `npm run verify:ui`.

Le reste des scripts (`audit:ui`, tests) ne change pas. Sans `BROWSERLESS_TOKEN`, `verify:ui` garde le Chromium local ; `browserless:smoke` exige le jeton. La région se règle avec `BROWSERLESS_ENDPOINT` (défaut `wss://production-sfo.browserless.io`, Europe : `wss://production-lon.browserless.io`). Le jeton ne va que dans l'URL de connexion : ne jamais le commiter, l'afficher ou le journaliser.

## Limites

- Si Supabase est indisponible au démarrage (délai d'hydratation `SUPABASE_HYDRATE_TIMEOUT_SECS`, défaut 90 s avec un second essai ; flush borné par `SUPABASE_TIMEOUT_SECS`, défaut 30 s), le serveur démarre sur l'état local mais **désactive tout flush distant** : un état non hydraté ne doit jamais écraser l'historique distant. `/api/ready` passe en 503 dans ce cas ; un redémarrage resynchronisera.
- Les écritures sont des upserts par clé : elles sont idempotentes. Plusieurs synchronizeurs concurrents peuvent se succéder, le dernier gagne.
- Le cron Cloudflare reste nécessaire pour déclencher `/api/cron/sync` ; seule la persistance a changé (KV → Supabase).
- La collecte Flashscore reste volontairement espacée (throttle + disjoncteur anti-ban intégrés).

## Changer le compte GitHub connecté à Render

Voir la procédure dans l'historique du dépôt : autoriser le compte GitHub `Mamaart80` dans Render, puis `npm run render:relink` avec `RENDER_API_KEY` et `RENDER_SERVICE_ID` dans `.env`. Le script relie le service au dépôt et déclenche un deploy du commit local.
