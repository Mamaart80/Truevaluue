# Déploiement — Render (gratuit) + Supabase (base de données)

> État : **déployé**. Le code est poussé sur `Mamaart80/Truevaluue` (`main`) et Render déploie automatiquement la branche.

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
| `observations.json` | historique des écarts et règlements (calibration) |
| `signal_history.json` | historique des signaux |
| `store-meta.json` | réglages, abonnements, heartbeats des sources |
| `gap_snapshots.json` | points historiques des écarts |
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
- `CRON_SECRET` — secret partagé avec le Worker.
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` — base de données.
- Optionnels : `SPORTSCORE_API_KEY`, `SCRAPER_CONTACT`.
- Observatoire : `FLASHSCORE_ENABLED`, `FLASHSCORE_GEO`, `FLASHSCORE_DELAY_MS`, `LAB_BACKFILL_DAYS`, `LAB_BATCH_SIZE`.

`PAYMENTS_ENABLED=0` reste la valeur par défaut. `SHOW_PM_LINKS` doit être validé par le propriétaire.

## Vérification

```bash
curl -X POST https://truevalue-zsw1.onrender.com/api/cron/sync \
  -H "X-Cron-Secret: …" -H 'Content-Type: application/json' -d '{}'
```

La réponse contient `stockage: {saved: [...], skipped: [...]}` et `lab.dates[]`.

## Limites

- Si Supabase est indisponible au démarrage, le serveur démarre avec un état local vide et affiche un avertissement ; le cron suivant tentera une nouvelle hydratation.
- Les écritures sont des upserts par clé : elles sont idempotentes. Plusieurs synchronizeurs concurrents peuvent se succéder, le dernier gagne.
- Le cron Cloudflare reste nécessaire pour déclencher `/api/cron/sync` ; seule la persistance a changé (KV → Supabase).
- Le scraping Arbworld et la disponibilité de Polymarket restent des décisions du propriétaire (`docs/AUDIT.md` §6).

## Changer le compte GitHub connecté à Render

Voir la procédure dans l'historique du dépôt : autoriser le compte GitHub `Mamaart80` dans Render, puis `npm run render:relink` avec `RENDER_API_KEY` et `RENDER_SERVICE_ID` dans `.env`. Le script relie le service au dépôt et déclenche un deploy du commit local.
