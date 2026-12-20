# Architecture — Truevalue (Observatoire seul)

Truevalue est désormais l'**Observatoire des marchés** uniquement. L'ancienne
fonctionnalité Écarts (Arbworld × Polymarket, ESPN, SportScore) a été
abandonnée : ses routes répondent `410 Gone`, ses collecteurs et son
interface `/legacy` ont été supprimés, et ses jeux de données ont été
sauvegardés avant purge (`backups/ecarts-purge-2026-12-09/`).

## Flux des données

```
Flashscore (feed + GraphQL de cotes)
        │
        ▼
src/flashscore.js (Data Hub : collecte espacée, disjoncteur anti-ban)
        │
        ▼
src/observatoire.js (moteur pur : retrait de marge, signatures, métriques)
        │
        ▼
API /api/observatoire/* ──► interface site/ ──► alertes Telegram (Lab)
```

1. `src/flashscore.js` collecte le feed du jour et les cotes bookmakers
   (GraphQL), agrège une cote par issue, avec throttling et disjoncteur
   anti-ban. Source unique : aucun recoupement ESPN/SportScore.
2. `src/observatoire.js` calcule retrait de marge (proportionnel/Shin/
   puissance), favori, drapeau d'équilibre, les signatures, profils de buts,
   variation ouverture→dernière collecte et métriques (n, Wilson, Brier, log-loss,
   calibration, FDR Benjamini-Hochberg, ROI simulé).
3. La collecte Observatoire est lente par conception (délai plancher 200 ms,
   défaut 1 500 ms irrégulier) et tourne par lots via le cron externe
   (`POST /api/cron/sync`) ou la route admin de collecte.

## Stockage

| Support | Mode | Données |
|---|---|---|
| `node:sqlite` (`data/truevalue.db`) | `sqlite` (Node ≥ 22.5) | `subscriptions`, `app_settings` |
| Fichiers JSON | `json` (repli) + Lab | `store-meta.json` (réglages/abonnements), `lab-observations.json`, `lab-meta.json` |

Le mode est détecté à l'exécution. Toute erreur de persistance est remontée
dans `/api/ready`. En production, l'état est hydraté/persisté via Supabase
(`app_state`, clés `lab-observations.json`, `lab-meta.json`,
`store-meta.json` uniquement) ; les fichiers inchangés ne sont pas réécrits.

L'ancien `CalibrationStore` ne subsiste que comme façade abonnements/
réglages adossée à `SubscriptionStore` ; l'enregistrement et le règlement
Écarts ont disparu avec la fonctionnalité.

## Routes

| Route | Contenu |
|---|---|
| `GET /api/observatoire/overview` | Vue générale de l'Observatoire |

**Accès public et Pro** : quand `PAYMENTS_ENABLED=1`, un visiteur non abonné
(isPro faux, non admin) lit les mêmes routes mais ne voit que les
observations dont le coup d'envoi date d'au moins **48 h** (`src/publicDelay.js`).
Chaque réponse retardée porte `retard: { actif, heures, visible_jusqua }` et
les caches (isolate et edge) séparent les variantes `full` et `delayed`. Les
abonnés Pro (et l'admin) voient le temps réel et les matchs à venir. Les
alertes Telegram (`/api/v2/alertes`, envois du tick) sont réservées aux
abonnés Pro actifs. Avec `PAYMENTS_ENABLED=0` (défaut), aucun filtrage.
| `GET /api/observatoire/configurations` | Configurations filtrables (n, taux, métriques) |
| `GET /api/observatoire/performance` | Performance par marché/ligue |
| `GET /api/observatoire/convergences` · `contradictions` · `movements` · `patterns` | Motifs, mouvements, compositions |
| `GET /api/observatoire/compare?codes=` | Comparateur de configurations (6 codes max) |
| `GET /api/observatoire/matches` | Matchs enregistrés (compact, paginé) |
| `POST /api/observatoire/collect-flashscore` | Déclenche une collecte (admin) |
| `GET/POST /api/v2/alertes` | État et activation/désactivation des alertes Telegram (utilisateur authentifié) |
| `POST /api/cron/sync` | Collecte Lab, tick d'alertes, flush distant (secret cron) |
| `GET /api/health` · `/api/ready` | Liveness / readiness (stockage, persistance, fraîcheur Lab) |

Les routes historiques `/api/lab/v2/*` restent servies telles quelles (alias
de l'Observatoire). Les anciennes routes Écarts (`/api/compare`,
`/api/signals`, `/api/calibration`, `/api/configurations`,
`/api/v2/ecarts…`, `/api/sources…`) répondent `410 Gone` avec un en-tête
`Link: </api/observatoire/…>; rel="successor-version"`.

## Interface

- `site/` : ES modules sans framework ni build. Trois écrans — Découvrir,
  Explorer, Mon espace — navigation par ancres (`#/…`), alias des anciennes
  routes de fiches conservés. L'interface historique `/legacy` a été
  supprimée avec les Écarts.
- États obligatoires sur chaque écran : chargement (squelette), erreur
  réseau (bouton Réessayer), aucun résultat.
- Thème clair/sombre via `prefers-color-scheme` et `themeParams` Telegram,
  jetons CSS, cibles tactiles natives, `aria-label`, focus visible,
  `safe-area-inset-*`.

## Alertes Telegram

Uniquement les nouveautés Observatoire : observation jamais signalée,
signature complète d'intensité forte/extrême, match du jour non terminé,
découverte récente (< 6 h ; les périmètres suivis sont dispensés de cette
fenêtre et reçoivent les matchs à venir déjà en base). Anti-spam par abonné
et par fixture — bucket du jour du match (plafond
`ALERT_DAILY_CAP` + réglages validés/bornés côté serveur), filtre optionnel
« suivis Observatoire », opt-out par abonné (`observatoire: false`), heures
calmes 22 h–8 h (`ALERT_QUIET_TZ`), désabonnement immédiat via `/stop` ou
`POST /api/v2/alertes {actif:false}`. Le `chat_id` ne vient que des commandes
du bot. Dans le chat, `/start` et `/alertes` ouvrent un menu à boutons
inline (un seul message édité en place) : activation, liste des suivis
avec détail et retrait en deux temps, réglages (suivis uniquement,
nouveautés, heures calmes, plafond quotidien cyclique) et message test ;
les callbacks (`callback_query`) suivent les mêmes garde-fous que les
commandes texte (chat privé, dédup `update_id`). La création de suivis
reste dans la Mini App (bouton web_app quand `PUBLIC_BASE_URL` est connu).
Un lien profond `https://t.me/truvaluebot?start=alertes` lie le chat et active les alertes en un seul message (même effet que `/alertes`), et le menu du bot propose un bouton direct de retour dans la Mini App quand `PUBLIC_BASE_URL` est connu. `/api/auth/status` expose un résumé agrégé public `usage: { telegram_opens, alerts_sent }` (compteurs déjà décrits dans la politique de confidentialité), utilisé comme preuve d'usage réelle uniquement au-delà de seuils fixés ; aucun identifiant n'est exposé. Les messages d'alerte joignent un bloc Statistiques — configuration du
match (taux 1X2, Brier, meilleur marché ROI ≥10 paris cotés), ligue, marché
suivi, favoris des sept marchés, concordance et intensité — alimenté par un
instantané d'agrégats persisté (`alert_stats_snapshot`, rafraîchi au plus
toutes les 30 min depuis les observations jouées) ; sans instantané, seuls
les éléments du match lui-même sont affichés, rien n'est inventé. `PAYMENTS_ENABLED=0` reste la valeur par défaut ; les paiements
Stars ne sont pas modifiés. Une alerte admin distincte (chat privé
configuré par `TELEGRAM_ADMIN_CHAT_ID`) signale les épisodes de santé de
collecte — blocage anti-abus, absence de succès depuis 2 h, désactivation —
une fois par épisode, avec notification de rétablissement.
