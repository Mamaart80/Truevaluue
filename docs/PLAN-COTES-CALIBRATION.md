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

## Ordre de travail

1. A puis B sur `fix/observatoire-finitions` (ce lot).
2. C après revue de l'écran Cotes.
3. D uniquement sur accord explicite.

## Vérifications attendues

`npm run build`, `npm run lint`, `npm test`, puis `npm run verify:ui` et
`npm run audit:ui` après le lot UI.
