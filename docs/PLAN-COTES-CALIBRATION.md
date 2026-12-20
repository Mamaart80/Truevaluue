# Plan — Cotes, calibration et équilibre des dimensions

Brouillon local, 20 décembre 2026. Aucune décision n'est publiée sans accord.

## Principe

L'Observatoire décrit ce que le marché annonce et ce qui arrive. Il ne classe
pas des « meilleures configurations » comme des pronostics. Chaque dimension
(marché, ligue, configuration, cotes) est lue avec le même poids, toujours avec
son nombre de matchs, ses limites et aucun gain garanti.

## A — Vue « Cotes » de premier niveau

Objectif : montrer les cotes elles-mêmes, déjà collectées mais cachées dans
l'onglet « Mouvements ».

Données existantes utilisées :
- `snapshots` (`opening` / `close`, par marché et issue) : mouvement des
  probabilités entre l'ouverture et le dernier relevé.
- `openingOdds` par issue : part des matchs où l'ouverture est connue.
- `rawPct` par issue : marge du bookmaker (somme des probabilités implicites
  moins 100).
- `oddsByBookmaker` : nombre de bookmakers par match et dispersion (écart
  entre la probabilité la plus haute et la plus basse du favori).

Écran `#/cotes`, onglet « Cotes » :
1. **Par marché** : matchs observés, part avec ouverture, mouvement moyen
   absolu (points de %), part de hausses et de baisses, marge moyenne,
   bookmakers moyens, dispersion moyenne.
2. **Par ligue (Résultat 1X2)** : mêmes indicateurs pour les ligues ayant au
   moins 20 matchs, triées par volume, avec lien vers la fiche Ligue.
3. Rappel : la « clôture » est le dernier relevé collecté, pas une clôture
   réelle. La marge est celle des cotes affichées, pas un rendement.

API : `GET /api/observatoire/odds` (alias `/api/lab/v2/odds`), même calcul
dans le Worker et le serveur Express via `src/odds.js`. Accès public différé
de 48 h respecté (`retard`).

Critères d'acceptation :
- payload identique en structure Worker et Express ;
- aucune observation sans donnée n'invente de valeur (`null` si absent) ;
- au moins un test de route sur le mouvement, la marge et le filtre retard.

## B — Calibration par marché et par ligue

Objectif : comparer la probabilité annoncée par le marché à la fréquence
réelle du favori.

Données existantes utilisées :
- `probPct` du favori et `outcome` (score vérifié) via `computeLabRecords` ;
- `marketMetrics(...).calibration` (tranches 0–20, 20–40, 40–60, 60–80,
  80–100 : annoncé %, observé %, effectif), Brier et taux.

Écran `#/cotes`, sections suivantes :
1. **Par marché** : pour chaque marché, un tableau des tranches avec
   annoncé %, observé %, effectif et écart moyen en points.
2. **Par ligue (Résultat 1X2)** : ligues à ≥20 matchs, taux du favori, Brier,
   écart moyen, détail des tranches repliable.

API : même endpoint `GET /api/observatoire/odds`, bloc `calibration`.
Aucun recalcul des seuils : mêmes options `labOptions`.

Critères d'acceptation :
- les tranches servies par l'API sont celles de `marketMetrics` ;
- un marché ou une ligue sans résultat n'affiche aucune tranche inventée ;
- test unitaire sur l'écart moyen et la forme des tranches.

## C — Accueil et Explorer à égalité entre dimensions

Objectif : retirer le biais actuel qui met la configuration en avant et vide
la ligue.

Changements prévus :
1. **Accueil** : trois cartes égales (Marché, Ligue, Configuration) ; retirer
   la mention « Meilleure » de la configuration du héros.
2. **Bandeau de chiffres** : un chiffre par dimension (marchés, ligues,
   configurations, cotes suivies) au lieu de « Configurations ≥100 joués ».
3. **Explorer** : seuil par défaut par groupe — marché 20, ligue 10, zone 20,
   configuration 100 — et tri neutre (volume ou fiabilité) sans favoriser la
   configuration. La cause du vide actuel : `exp-group` force `min=100` pour
   tous les groupes, or aucune ligue ne dépasse 43 joués.
4. **Fiches** : premier onglet = la dimension de la fiche (marché → Marché et
   non Configurations).

Critères d'acceptation :
- Explorer → Ligue affiche des lignes sans réglage manuel ;
- aucune dimension n'est présentée comme « la meilleure » ;
- `verify:ui` et `audit:ui` passent après mise à jour des attentes.

## D — Élargir les marchés collectés (plus tard)

Objectif : ajouter des marchés du même fournisseur (Flashscore), seulement
si le volume et le risque de blocage restent maîtrisés.

Candidats déjà normalisés par Flashscore : score exact, handicap, mi-temps /
fin de match. Contraintes : volume par collecte (20 Mo par jour environ),
cadre des CGU, pas d'historique horaire continu (toujours ouverture + dernier
relevé).

Étapes :
1. Mesurer la couverture réelle de ces marchés sur un échantillon de matchs
   sans modifier la collecte.
2. Ajouter un marché à la fois, avec le même seuil, la même calibration et le
   même suivi que les six marchés actuels.
3. Vérifier le coût de collecte et le disjoncteur anti-blocage avant tout
   déploiement.

Critères d'acceptation :
- un nouveau marché n'entre que s'il est complet sur un échantillon suffisant ;
- aucun changement de seuil ni de règle de collecte sans validation.

### Étape 1 — Mesure effectuée le 20/12/2026

Script de diagnostic en lecture seule : `scripts/flashscore-coverage.mjs`
(délai 800 ms entre appels, disjoncteur après 3 refus consécutifs, aucun
changement de la collecte).

Commande : `node scripts/flashscore-coverage.mjs --date 2026-12-20 --limit 80 --geo FR`.

- Feed : 717 matchs, 80 événements sondés (un par compétition en priorité),
  80 réponses valides, 0 échec, 1,35 Mo pour le feed et 2,5 Mo pour les cotes
  (32 Ko par réponse en moyenne).
- 15 événements sur 80 (19 %) ont au moins une cote. Les 15 couvrent des
  compétitions variées (CAF, A-League, Azerbaïdjan, Belgique, Bosnie, Croatie,
  Chypre, Premier League, Coupe de France, D1 féminine, Bundesliga, 2.
  Bundesliga, Grèce, Hongrie, Israël). Les autres événements (52 à venir, 11
  terminés, 2 en direct) n'ont aucune cote pour la géo FR.
- Sur ces 15 événements avec cotes :

| Type | Présent (FT ou autre) | Cotes actives | Cote d'ouverture |
|---|---|---|---|
| `HOME_DRAW_AWAY` (existant) | 15/15 | 94 % | 100 % |
| `BOTH_TEAMS_TO_SCORE` (existant) | 15/15 | 86 % | 100 % |
| `OVER_UNDER` (existant) | 15/15 | 95 % | 100 % |
| `HALF_FULL_TIME` | 15/15 (FT seul) | 94 % | 100 % |
| `CORRECT_SCORE` | 15/15 | 95 % | 100 % |
| `EUROPEAN_HANDICAP` | 15/15 | 89 % | 100 % |
| `ASIAN_HANDICAP` | 15/15 | 91 % | 100 % |
| `DRAW_NO_BET` | 15/15 | 87 % | 100 % |
| `DOUBLE_CHANCE` | 15/15 | 94 % | 100 % |
| `ODD_OR_EVEN` | 8/15 | 0 % (suspendu) | 100 % |

- `ODD_OR_EVEN` est écarté : présent sur 8 matchs sur 15 seulement et aucune
  cote active.
- Les marchés candidats sont fournis par le même appel que les six marchés
  actuels : les ajouter ne crée aucune requête ni volume réseau
  supplémentaire, seulement du traitement et du stockage.
- Volume par livre : `HALF_FULL_TIME` ≈ 3,5 lignes et 31,8 cotes par match
  (≈ 9 issues par bookmaker, complet) ; `DRAW_NO_BET` ≈ 19,9 cotes ;
  `DOUBLE_CHANCE` ≈ 33,4 cotes ; `CORRECT_SCORE` ≈ 110 cotes et
  `EUROPEAN_HANDICAP` ≈ 119 cotes par match, donc les plus coûteux à
  normaliser et stocker.

Conclusion : `HALF_FULL_TIME`, `DRAW_NO_BET` et `DOUBLE_CHANCE` sont complets
sur cet échantillon avec ouverture et cotes actives. Proposition d'ordre :
`HALF_FULL_TIME` d'abord (marché indépendant du 1X2, 9 issues, volume
faible), puis `DRAW_NO_BET` et `DOUBLE_CHANCE`. `CORRECT_SCORE` et les
handicaps européens sont réservés après validation du coût de stockage.
Aucun seuil ni règle de collecte n'est modifié à cette étape.

### Étape 2 — `half-full-time` ajouté le 20/12/2026

Accord utilisateur : ajouter `HALF_FULL_TIME` comme 7e marché observé en
conservant le minimum de 3 marchés requis (3/7 au lieu de 3/6). Les
bookmakers dépendent de `FLASHSCORE_GEO` (FR par défaut) : tous ceux renvoyés
pour le pays choisi sont agrégés, sans filtre français.

- Clé Observatoire : `half-full-time`, libellé « Mi-temps / fin ».
- 9 issues `issue MT / issue FT` (`1/1`, `1/X`, …, `2/2`) ; un bookmaker ne
  compte que s'il fournit les 9 issues actives.
- Normalisation (`src/flashscore.js`), moteur (`src/odds.js`,
  `worker/collect.js`, `server.js`, `worker/index.js`), alertes Telegram
  (`src/telegramAlerts.js`) et UI (`site/modules/core.js`, `views.js`) mis à
  jour. Les libellés « 6 marchés » deviennent « 7 marchés ».
- Coût : même appel GraphQL qu'avant, aucune requête ni volume réseau
  supplémentaire ; seul le stockage des 9 issues par match augmente.
- Disjoncteur anti-blocage inchangé (retry 429/5xx, coupure 30 min sur 403,
  tests Flashscore existants verts).
- Prochaine cible possible : `DRAW_NO_BET` puis `DOUBLE_CHANCE`, après
  observation en production de la taille réelle du stockage.

## Ordre de travail

1. A puis B sur `fix/observatoire-finitions` (ce lot).
2. C après revue de l'écran Cotes.
3. D uniquement sur accord explicite.

## Vérifications attendues

`npm run build`, `npm run lint`, `npm test`, puis `npm run verify:ui` et
`npm run audit:ui` après le lot UI.
