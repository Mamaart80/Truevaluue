# Laboratoire v2 — TheRundown comme source unique

Le Lab v2 n'utilise **que TheRundown**. API-Football n'est plus configuré ni collecté : la route `/api/lab/v2/collect` a été supprimée et les variables `API_FOOTBALL_*` retirées. Arbworld/Polymarket/ESPN restent en place pour les écarts et les alertes du site principal, pas pour le Lab.

## Modules

| Module | Fichier | Rôle |
|---|---|---|
| Data Hub | `src/theRundown.js` | Collecte quotidienne (events, scores, cotes), quota `X-Datapoints-*`, normalisation 1X2 / mi-temps / Over-Under. |
| Moteur pur | `src/labV2.js` | Retrait de marge (proportionnel / Shin / puissance), favori, drapeau d'équilibre, 72 signatures, profils de buts, variation ouverture→clôture, métriques (n, période, Wilson, Brier, log-loss, calibration, base rate), FDR Benjamini-Hochberg, ROI indicatif. |
| API | `server.js` (`/api/lab/v2/*`) | Vue générale, configurations filtrables, performance par marché/ligue, convergences, contradictions, mouvements, motifs, comparateur, collecte admin. |
| UI | `site/modules/views/labV2.js` | Onglet « Lab v2 » avec 8 vues reliées, recherche locale et fiches détail. |

Le stockage persistant ajoute deux fichiers dans Cloudflare KV : `lab-observations.json` et `lab-meta.json`. Chaque observation porte `source: 'therundown'` et la méta porte `collectedFrom: 'therundown'`. Les valeurs absentes restent `null` / « échantillon insuffisant » : aucune cote n'est inventée.

## Navigation et interactivité

L'UI est un tableau de bord navigable, pas une suite d'écrans isolés :

- les cartes du tableau de bord et les barres de couverture ouvrent directement la vue concernée, avec le filtre de marché appliqué ;
- chaque ligne (configuration, marché, motif, convergence, contradiction, mouvement, comparaison) a une fiche détail en feuille modale avec toutes ses données et des actions contextuelles ;
- un code de signature ou un marché peut être envoyé vers le comparateur, la vue Configurations ou la vue Performance en un clic ;
- la recherche locale filtre la liste affichée sans recharger les données, et les filtres restent actifs pendant la navigation ;
- le comparateur gère une sélection de 6 codes max avec retrait individuel.

Les réponses `/api/lab/v2/convergences`, `contradictions` et `movements` exposent `code` pour permettre ce lien vers la configuration correspondante.

## Variables d'environnement

```env
THERUNDOWN_API_KEY=          # obligatoire pour la collecte
THERUNDOWN_URL=https://therundown.io
THERUNDOWN_AFFILIATES=3,19,23
THERUNDOWN_MARKETS=1,3,4
THERUNDOWN_SPORTS=10,11,12,13,14,15,16,17,18,19,33,34
LAB_MARGIN_METHOD=proportional
LAB_BALANCED_THRESHOLD_PP=4
LAB_MIN_SIGNATURE_N=100
LAB_MIN_LEAGUE_N=20
LAB_BACKFILL_DAYS=7
```

Ne pas committer ces valeurs : `.env` reste gitignoré. Sur Render, renseigner `THERUNDOWN_API_KEY` dans le dashboard (déclaré en `sync: false` dans `render.yaml`).

## TheRundown

- Clé : `THERUNDOWN_API_KEY`, envoyée dans l'en-tête `X-TheRundown-Key`.
- Plan gratuit : **20 000 points/jour**, 3 bookmakers, délai d'environ 5 min, sans carte bancaire.
- Sports soccer par défaut : `10,11,12,13,14,15,16,17,18,19,33,34` (MLS, EPL, Ligue 1, Bundesliga, Liga, Serie A, UCL, UEL, FIFA, J-League, UEFA EL, Liga MX). `33` ne renvoie pas d'événements mais reste catalogué.
- Marchés : `1` = 1X2 (domicile/nul/extérieur), `4` = résultat première mi-temps, `3` = Over/Under (lignes 1,5 / 2,5 / 3,5).
- **BTTS n'est pas publié** dans les marchés documentés : le bloc reste `?`, jamais inventé.
- Collecte : `POST /api/lab/v2/collect-rundown` (admin) avec `{"date":"YYYY-MM-DD"}`.
- `/api/lab/v2/overview` expose `source` (alias `source_rundown`) avec `active`, `quota` et `sports`.
- Le quota est mesuré via les en-têtes `X-Datapoints-*` renvoyés par l'API.

La collecte est idempotente par `(fixtureId, date)` : relancer la même date écrase les observations correspondantes sans doubler le total.

## Collecte automatique et rattrapage

Le Worker Cloudflare appelle `POST /api/cron/sync` toutes les 10 minutes. Cette route appelle maintenant `runLabCollection()` **avant** le flush KV :

- elle collecte le jour courant si `lab-meta.json` ne contient pas encore cette date ;
- elle rattrape les jours manquants sur une fenêtre glissante de `LAB_BACKFILL_DAYS` jours (7 par défaut, 0–30) ;
- elle enregistre `collectedDays` dans la méta pour éviter de recolliger les mêmes dates à chaque passage du cron ;
- le flush Cloudflare KV qui suit rend les observations persistées immédiatement.

Le garde-fou est basé sur les dates UTC. Une collecte manuelle avec `collect-rundown` met aussi à jour `collectedDays`, donc le cron ne reprend pas la même date.

## Déclenchement manuel de la collecte

```bash
# 1. Se connecter comme admin (POST /api/auth/admin/login avec le passcode)
# 2. POST /api/lab/v2/collect-rundown  Authorization: Bearer <token>
#    {"date":"2026-11-29"}
```

La route `/api/lab/v2/collect` (API-Football) et `/api/lab/v2/egress-ip` (proxy dédié) ont été retirées.

## Limites assumées en Phase 1

- Un snapshot par jour : l'axe variation est **ouverture → clôture**, jamais une trajectoire horaire.
- Les signatures ne sont affichées avec statistiques qu'au-dessus de `LAB_MIN_SIGNATURE_N` (100 par défaut).
- Les cellules marché × ligue sous `LAB_MIN_LEAGUE_N` (20) sont marquées « échantillon insuffisant » ; entre 20 et 100, « fiabilité faible ».
- Les comparaisons de ligues utilisent une correction FDR et le nombre de tests explorés est affiché.
- Le ROI est indicatif uniquement (cotes de clôture, pas de cote réellement obtenue).
- L'intensité reste globale en v1 ; la segmentation par ligue n'est adoptée que si elle prouve un gain.

## Tests

`npm test` couvre les moteurs purs (normalisation, 72 signatures, incohérence des profils, Wilson/FDR/shrinkage, métriques, ROI), le client TheRundown (quota, sentinelles, collecte), les routes et la protection admin.
