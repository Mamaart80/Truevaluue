# Diagnostic — données de production qui ne s'affichent pas

Date : 2026-12-11 · Symptôme rapporté : « les données de l'app en production
ne s'affichent pas ».

## Preuves recueillies (aucun secret imprimé)

1. **Ancienne URL Render morte** : `https://truevalue-zsw1.onrender.com`
   répond HTTP 503 « Service Suspended » (HTML Render). API Render :
   service `suspended`, suspenders `["billing"]`. Toute visite par cette
   URL (favori, lien partagé, canonique) n'affiche aucune donnée.
2. **Production réelle = Worker Cloudflare** `truevalue`
   (`https://truevalue.ratdepromo80.workers.dev`, déployé et modifié le
   2026-12-11) : `/api/health` 200, `/api/ready` 200 (`supabase`, `ok`),
   `/api/observatoire/overview` 200 — **689 observations**, période
   2026-11-29 → 2026-12-11. Les données existent en base Supabase.
3. **Telegram déjà repointé** : `getWebhookInfo.url` et bouton Mini App
   (`getChatMenuButton`) pointent sur `workers.dev`. Secrets Worker
   présents (`ADMIN_PASSCODE`, `SESSION_SECRET`, `SUPABASE_*`,
   `TELEGRAM_*`, `CRON_SECRET`, `PUBLIC_BASE_URL`). Les pages légales
   servent bien le canonique `workers.dev`.
4. **UI vérifiée en navigateur (Playwright, prod chaude)** : l'accueil
   affiche bien les données (689 matchs, meilleure configuration, motifs).
   Donc pas de panne totale côté Worker chaud.
5. **Échec reproductible à froid — cause principale** :
   `GET /api/observatoire/configurations` (chargé à chaque accueil,
   `site/modules/core.js` `loadObservatoire`) :
   - payload **10 445 917 octets** décodés (578 Ko gzip) ;
   - 3 appels cache-bust à froid → **503 Error 1102 « Worker exceeded
     resource limits » ×2**, puis 200 au 3ᵉ (0,9–2,1 s par tentative) ;
   - ensuite `cf-cache-status: HIT` (cache edge 60 s) et tout passe.
   Le client ne retente qu'**une** fois les 5xx
   (`fetchRetryGet`, `site/modules/api.js`) puis `catch → null`
   (`core.js`) : sections configurations/marges **vides** pour le
   premier visiteur d'une colo/isolate froid ou après expiration du
   cache edge (60 s).
6. **Pourquoi 1102** : `buildStats` (parité `worker/index.js` /
   `server.js`) calcule `par_ligue_marche` pour les 19 configurations
   **et les 97 marges** : 7 808 041 octets sur 10 445 917 viennent des
   marges, dont chaque entrée ligue×marché répète le texte complet
   d'avertissement ROI (~190 caractères) de `simulatedRoi`. Calcul =
   filtres répétés records×ligues×marchés pour 116 groupes, à froid
   sur le tier gratuit (CPU/mémoire) → dépassement intermittent.
7. **Facteur aggravant** : `site/index.html` canonique/OG codé en dur
   sur l'URL Render suspendue (lignes 9, 13, 15, 19) ; défauts
   `PUBLIC_BASE_URL` idem dans `worker/index.js`, `src/config.js`,
   `server.js`, `site/legal.js`. Le secret Worker écrase le défaut
   (légal OK), mais l'accueil statique renvoie les partages vers la
   page « suspended ».

## Catégorie de cause

- Primaire : limites de ressources du Worker gratuit à froid sur un
  endpoint analytique surdimensionné (1102), amplifié par un cache
  edge court (60 s) et une seule retentative client.
- Secondaire : URL publique historique (Render suspendu pour
  facturation) encore canonique dans le HTML statique.

## Hors cause (vérifié)

Données Supabase présentes et fraîches ; collecte active (689 obs,
jusqu'à aujourd'hui) ; secrets Worker/Telegram présents et cohérents ;
auth anonyme OK ; `/api/ready` 200.
