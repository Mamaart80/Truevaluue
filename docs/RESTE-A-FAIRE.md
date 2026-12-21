# Reste à faire — Observatoire

Mise à jour : 20 décembre 2026. Branche : `fix/observatoire-finitions`.

## Fait

- A : vue Cotes (`#/cotes`) et endpoint `/api/observatoire/odds`.
- B : calibration par marché et par ligue.
- C : Accueil à trois cartes égales, Explorer avec seuils par groupe et défaut
  Marché, fiches dont le premier onglet est leur dimension.
- D1 : mesure de couverture des marchés candidats
  (`scripts/flashscore-coverage.mjs`).
- D2 : `half-full-time` (« Mi-temps / fin ») ajouté comme 7e marché, seuil
  inchangé de 3 marchés requis. Tous les bookmakers du pays configuré sont
  agrégés (`FLASHSCORE_GEO`, FR par défaut).
- D (suite) : `correct-score` (« Score exact », grille 0:0–4:4) ajouté comme
  8e marché, seuil inchangé de 3 marchés requis. `DRAW_NO_BET` et
  `DOUBLE_CHANCE`, mesurés complets sur échantillons élargis (17/17 le
  20/12/2026 et 19/19 le 21/12/2026 avec cotes), sont retirés des candidats
  sur décision utilisateur du 20/12/2026.
- Revue visuelle (§1 ci-dessous) faite le 20/12/2026.

## À faire

### 1. Revue visuelle (faite le 20/12/2026)

- Accueil, Explorer (Marché, Ligue, Zone), fiches Marché/Ligue/Zone et écran
  Cotes regardés en captures 360 px et bureau (1280 px) : aucun débordement
  horizontal, libellés lisibles dans les deux largeurs.
- Libellés « Mi-temps / fin » (favori 1/1) et « Score exact » (favori 1:0)
  vérifiés dans l’écran Cotes et les fiches ; messages Telegram vérifiés par
  tests (favori du marché suivi et ligne des marchés, pour les deux).
- Nouveaux marchés ajoutés aux fixtures de `scripts/verify-ui.mjs` (fiche
  dédiée et onglet Matchs pour chacun) ; `verify:ui` et `audit:ui` verts.

### 2. Déploiement (sur accord)

- Déployer le Worker et le serveur Express avec ce lot ; aucune variable
  nouvelle n’est obligatoire.
- Vérifier sur un passage de collecte réel que `half-full-time` (9 issues)
  et `correct-score` (grille 0:0–4:4 quand un book complet la propose) sont
  bien enregistrés, avec cote d’ouverture et détail bookmakers.
- Ne pas modifier `LAB_MIN_MARKETS` (3) ni la règle de collecte sans accord.

### 3. Coût réel et anti-blocage (D3)

- Après 1 à 2 jours de collecte, comparer la taille des observations et des
  fichiers-jours avant/après le 7e marché, puis le 8e (`correct-score`,
  grille de 25 issues quand il est présent).
- Vérifier dans les logs l’absence de 403/429 répétés et le bon
  fonctionnement du disjoncteur (retry 429/5xx, coupure 30 min sur 403).
- Si le stockage augmente trop, revenir sur l’ajout plutôt que de changer les
  seuils.

### 4. Marchés suivants (D suite)

- `DRAW_NO_BET` et `DOUBLE_CHANCE` : retirés des candidats sur décision
  utilisateur du 20/12/2026, après mesures élargies complètes (17/17 matchs
  avec cotes le 20/12/2026, 19/19 le 21/12/2026, FT et ouverture à 100 %).
  Ne pas les ajouter sans nouvelle décision explicite.
- `CORRECT_SCORE` : fait (8e marché, voir « Fait »). Son coût réel se suit
  dans le §3 ci-dessus.
- `EUROPEAN_HANDICAP` et `ASIAN_HANDICAP` : seulement après validation du
  coût de stockage (mesurés ≈ 121–126 cotes/match pour l'européen,
  ≈ 28–29 pour l'asiatique).
- `ODD_OR_EVEN` reste écarté (10/17 puis 11/19 matchs, aucune cote active).

### 5. Bookmakers non français (option, sur accord)

- Mesurer la couverture avec d’autres géos :
  `node scripts/flashscore-coverage.mjs --date 2026-12-20 --limit 80 --geo GB`
  (adapter `--date` à la date du jour).
- Comparer couverture des matchs, nombre de bookmakers et volume avant de
  changer `FLASHSCORE_GEO`.
- Pas de collecte multi-géo par match sans validation (requêtes en plus).
