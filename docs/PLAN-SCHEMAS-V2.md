# Plan — Schémas v2, trajectoires et visualisation temporelle

Brouillon local, 20 décembre 2026. Arbitrages du 20/12/2026 : D1
probabilité absolue, D3 dérivation à la lecture, D5 ordre C2→B1→A→C1 ;
D2/D4/D6 selon les recommandations ci-dessous (non contestés).

## Point de départ (constats de la revue critique du 20/12/2026)

Déjà livré : validation temporelle des motifs (découverte 60 % / validation
40 %), q-values exposées en Explorer, ROI poolé, Brier multiclasse sans
étiquette qualitative, barres de calibration en Cotes.

Restent trois limites de fond :

1. La signature ne retient que le **favori** de chaque bloc : deux matchs
   dans la même case peuvent avoir un favori à 35 % ou à 80 %.
2. Les **trajectoires** de probabilités (jusqu'à 50 relevés/issue stockés)
   sont réduites à ouverture → dernier relevé.
3. Aucune **série temporelle** n'est exposée (ni taux glissant, ni cotes
   par ligue hors 1X2), ce qui rend dérives et ruptures invisibles.

## Principes directeurs

- **Additif et compatible** : la signature stockée v1, les suivis Telegram,
  les URLs et les payloads actuels ne changent pas. Tout ce plan ajoute des
  champs/groupements dérivés, jamais de rupture de contrat.
- **Dériver à la lecture plutôt que migrer le stockage** quand les données
  brutes sont déjà là (probabilités par issue, snapshots) : les anciennes
  observations restent exploitables.
- **Parité Express/Worker** : toute fonction pure va dans `src/` (moteur ou
  odds) et tout endpoint est implémenté des deux côtés, comme aujourd'hui.
- **Tout nouveau motif** passe par la même discipline : FDR sur sa famille
  de tests + validation temporelle 60/40, seuils d'effectif affichés.
- Projections `view=app` : champs conditionnels (présents seulement quand
  calculables), comme pour `brier_multiclasse` livré le 20/12/2026.
- Rien n'invente de valeur : une bande/trajectoire non calculable reste
  absente (`null`/champ omis), jamais substituée.

## Inventaire : déjà stocké vs manquant

| Donnée | État |
|---|---|
| Probabilités par issue (`probPct`), cotes par book, ouvertures | Stockées par observation (8 marchés) |
| Snapshots ouverture + relevés (cap 50/issue, fusionnés entre passages) | Stockés |
| Variation ouverture→dernier relevé par issue | Calculée (`variationFromSnapshots`) |
| Série temporelle (taux par semaine) | **Manquante** : seul un agrégat « 30 derniers jours » existe |
| Cotes détaillées par ligue × marché | **Manquante** : Cotes par ligue = 1X2 seul (les cellules existent en performance, pas en cotes) |
| Heure de coup d'envoi dans l'observation | Indirecte : `date` ISO complète issue du feed pour les observations récentes ; format à auditer avant tout usage |
| Bandes de probabilité du favori | **Manquantes** : seul le drapeau « équilibré » (écart ≤ 4 pts) existe |

## Chantier A — Découverte stratifiée par force du favori

### Conception retenue (proposition)

Ne **pas** remplacer la signature stockée. Ajouter une stratification
dérivée à la lecture, sur le seul bloc qui pilote déjà les motifs : le
favori Résultat (1X2).

- Fonction pure `favoriteBand(probPct)` dans `src/observatoire.js` :
  3 niveaux sur la probabilité du favori 1X2 (seuils à valider, D1).
- Endpoint motifs (serveur + Worker) : candidats = configurations v1
  **× bande du favori 1X2**, testés contre le reste avec la même correction
  FDR, **une seule famille de tests** incluant motifs v1 et bandés,
  validation temporelle 60/40 inchangée. Seuil : ≥100 joués par cellule
  (découverte + validation affichées séparément).
- Libellé dérivé d'affichage uniquement, ex. `1 | Oui | 1 | G2 · F3`
  (F3 = favori fort). **Aucun suivi ne stocke ce libellé** au premier lot :
  « Suivre » depuis une carte motif bandé crée un suivi v1 classique
  (décision D2/D3).
- UI : la section Accueil liste les motifs significatifs v1 **et** bandés
  (même carte, mention de la bande) ; Explorer ne change pas au premier lot.

### Pourquoi pas une signature v2 stockée (alternative rejetée)

Remplacer le code stocké casserait les suivis existants (codes cfg en
base), les URLs de fiches, le matching Telegram (`signatureMatchesPattern`)
et rendrait l'historique incomparable. Le catalogue exploserait
(72 × bandes⁴ blocs). La dérivation à la lecture obtient l'essentiel —
tester si la force du favori module le taux d'une configuration — sans
rien casser.

### Seams de test

- Unitaire moteur : `favoriteBand` (bornes incluses/exclues, `null`).
- Routes : motifs bandés sur le seam existant
  (`test/observatoireRoutes.test.js`, groupes sur-représentés créés main ;
  un groupe à taux brut fort mais bande faible ne doit pas survivre à la
  validation), parité Worker (`test/worker.test.js` patterns).
- Navigateur : `scripts/verify-ui.mjs` (section motifs rendue, aucun motif
  ≥100 dans les fixtures : vérifier l'état vide inchangé).

### Risques

Cellules rares : ≥100 × 3 bandes sur une fenêtre glissante de 90 j
(Worker) — peu de motifs bandés émergeront ; c'est un comportement
assumé et affiché (effectifs), pas un échec silencieux. Les seuils de
bandes sont arbitraires : publier la sensibilité (les motifs dont le
statut change si un seuil bouge de ±5 pts) serait un second lot.

## Chantier B — Features de trajectoire

### B1. Enrichir la variation existante (données déjà stockées)

`variationFromSnapshots` (moteur pur) gagnerait, sans changer ses champs
actuels :

- `points` : série `{ at, probPct }` triée (capée aux snapshots stockés,
  ouverture toujours première) ;
- `amplitudePp` : max − min sur la série ;
- `volatilitePp` : moyenne des |Δ| entre relevés consécutifs ;
- `renversement` : signe du delta première moitié vs seconde moitié
  (seulement si ≥4 points, sinon `null`).

Endpoint mouvements (serveur + Worker) : mêmes champs par item, toujours
dédupliqué 1 ligne par match × marché (plus forte variation) pour les
listes ; nouveau mode détail par fixture (voir C3).

UI : fiche match, chaque ligne de mouvement affiche une **mini-trajectoire**
(barres ouverture→dernier relevé + amplitude), en plus du delta actuel.

Seams : tests unitaires de `variationFromSnapshots` (série fabriquée :
stable, monotone, en V, un seul relevé → `null` inchangé), routes
mouvements, `verify-ui` fiche match.

### B2. Grouper par état de mouvement (découverte)

Nouvelle famille de motifs : configuration v1 × état du mouvement du
favori 1X2 (`hausse_forte`, `hausse_faible`, `stable`, `baisse_faible`,
`baisse_forte`, déjà définis par `variationFromSnapshots`). Mêmes
disciplines que A (FDR sur la famille complète, validation 60/40,
≥100/cellule). Endpoint patterns uniquement au premier lot ; pas de
nouveau groupement Explorer avant preuve de valeur.

### B3. Délai avant le coup d'envoi (plus tard, conditionnel)

`obs.date` est l'ISO du feed (`startTimestamp`) pour les observations
récentes, une date seule pour d'anciennes. Avant toute feature
« relevé tardif », auditer le format réellement stocké en production ;
si mixte, ajouter un champ explicite à la collecte (nouvel horodatage
`kickoffAt`), sans rétro-inventaire. Décision D4.

## Chantier C — Visualisation temporelle et Cotes multi-marchés

### C1. Série hebdomadaire de taux (sparkline)

- Fonction pure `weeklySeries(records)` dans `src/observatoire.js` :
  buckets ISO hebdomadaires `{ debut, n, hits, taux }` sur les 26 dernières
  semaines présentes dans les données (pas de bucket inventé : seuls les
  buckets avec `n > 0` sont émis).
- Branched dans les agrégats qui ont déjà les records sous la main :
  entrées de configurations (sur leurs matchs évaluables 1X2), marchés et
  ligues (via `marketMetrics` avec option série), zones.
- Projection app : champ conditionnel `serie` (même discipline que
  `recent`).
- UI : sparkline SVG dans l'en-tête des fiches configuration/marché/
  ligue/zone (points grisés si `n < 5`, axe = temps, pas d'échelle forcée).
  Aucune librairie graphique : SVG construit en chaîne, comme les barres
  de calibration livrées.

Seams : unitaire `weeklySeries` (tri, bornes, semaines vides),
projection, `verify-ui` (sparkline présente dans une fiche fixture).

### C2. Cotes par ligue pour les 8 marchés

- `src/odds.js` : l'agrégateur calcule déjà des cellules par marché
  (`extractOddsFacts`) ; généraliser `leagueStats` (actuellement 1X2 seul,
  lignes 251–254) en `leagueMarketStats` clé `ligue|marché`, même
  `emptyStats`/`addCell`, filtre `n >= minLeagueN` inchangé.
- Payload additif : `cotes.par_ligue_marche`
  (`[{ ligue, marche, ...stats }]`), et symétriquement
  `calibration.par_ligue_marche` (les records par marché existent déjà).
  `par_ligue`/`calibration.par_ligue` 1X2 restent inchangés.
- UI Cotes : le bloc « Par ligue » gagne un sélecteur de marché (chips,
  défaut Résultat), réutilisant le rendu de lignes actuel. État du
  sélecteur dans `state` (pas d'URL nouvelle au premier lot).
- Parité : le Worker consomme le même agrégateur — un seul endroit à
  changer, double test (unitaire odds + route).

### C3. Trajectoires complètes en fiche match

Le détail match demande déjà les mouvements par fixture. En mode détail,
retourner toutes issues × points (B1) pour le seul match demandé
(cap : snapshots stockés), et afficher par marché un graphe d'ouverture→
dernier relevé par issue (petits multiples). Les listes (accueil,
configurations) gardent le format actuel dédupliqué.

## Séquencement proposé

1. **C2** Cotes par ligue multi-marchés (données déjà calculées, valeur
   immédiate, risque faible).
2. **B1** Features de trajectoire + mini-trajectoires en fiche match.
3. **A** Motifs stratifiés par bande du favori 1X2.
4. **C1** Série hebdomadaire + sparklines.
5. **B2** Motifs par état de mouvement, seulement si A/B1 montrent une
   valeur. **C3** si la fiche match le justifie après B1.

Chaque lot : build/lint/test complets, `verify:ui` + `audit:ui`,
parité Express/Worker prouvée par les tests de routes existants.

## État d'exécution (20/12/2026)

- **C2 fait** : `cotes.par_ligue_marche` + `calibration.par_ligue_marche`
  dans l'agrégateur (`src/odds.js`, parité Worker automatique), sélecteur
  de marché dans l'écran Cotes (défaut Résultat, état de session).
- **B1 fait** : `points`, `amplitudePp`, `volatilitePp`, `renversement`
  dans `variationFromSnapshots`, propagés par les endpoints mouvements
  (serveur + Worker) et mini-trajectoires en fiche match.
- **A fait** : motifs stratifiés par bande du favori Résultat
  (`favoriteBand`, probabilité absolue <45 / 45–60 / >60), dérivés à la
  lecture, même famille FDR + validation 60/40 que les motifs v1.
- **C1 fait** : `weeklySeriesFromOutcomes` (buckets du lundi, 26 dernières
  semaines présentes), champ `serie` dans les métriques/projections et
  les entrées de configurations, sparklines SVG en fiches
  configuration/marché/ligue/zone.
- **B2 fait** : motifs stratifiés par état de mouvement du favori Résultat
  (même famille FDR + validation 60/40), affichés sur les cartes motifs.
- **B3 fait** : `kickoffAt` explicite à la collecte (horodatage complet
  seulement, dates seules héritées → `null`), délai avant coup d'envoi du
  dernier relevé exposé dans les mouvements (`delaiAvantCoupEnvoiH`).
- **C3 fait** : mouvements `vue=detail` par fixture (toutes issues,
  groupées par marché en fiche match).

## Non-objectifs

- Aucun pronostic, aucun classement « meilleur pari » : on décrit des
  régularités passées validées, comme aujourd'hui.
- Pas de nouveau marché collecté (Draw No Bet / Double Chance restent
  écartés sur décision du 20/12/2026), pas de multi-géo.
- Pas de migration de stockage ni de rupture d'API v1 : champs et
  groupements nouveaux uniquement, en additif.

## Décisions à valider

- **D1 — Bandes du favori** : seuils absolus de probabilité
  (<45 % / 45–60 % / >60 %) [recommandé], ou bandes d'écart au 2e
  (≤4 pts / 4–15 / >15, prolonge le drapeau « équilibré »), ou quantiles
  par marché (instables dans le temps : déconseillé).
- **D2 — Portée des bandes** : bloc Résultat seul au premier lot
  [recommandé], ou les 4 blocs d'emblée (cellules beaucoup plus rares).
- **D3 — Nature de la v2** : dérivation à la lecture, signature stockée
  inchangée [recommandé], ou nouvelle version de signature stockée
  (migration + rupture suivis/URLs assumées).
- **D4 — Trajectoires** : B1 seul d'abord (sans délai avant coup d'envoi)
  [recommandé], ou audit/stockage explicite de l'heure de coup d'envoi
  dès ce lot.
- **D5 — Ordre des lots** : C2 → B1 → A → C1 [recommandé], ou A (cœur
  « découverte de schémas ») en premier.
- **D6 — Série temporelle (C1)** : buckets hebdomadaires (26 dernières
  semaines présentes) [recommandé], ou fenêtre glissante quotidienne
  (payload plus lourd, lecture plus fine).
