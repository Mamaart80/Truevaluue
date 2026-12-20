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

## À faire

### 1. Revue visuelle (non faite)

- Regarder Accueil, Explorer (Marché, Ligue, Zone), fiches Marché/Ligue/Zone
  et écran Cotes, sur mobile 360 px et bureau.
- Vérifier le libellé « Mi-temps / fin » et ses issues (`1/1`, `X/2`, …) dans
  l’écran Cotes, les fiches et les messages Telegram.
- Ajouter le nouveau marché aux fixtures de `scripts/verify-ui.mjs` si une
  vérification navigateur dédiée est souhaitée.

### 2. Déploiement (sur accord)

- Déployer le Worker et le serveur Express avec ce lot ; aucune variable
  nouvelle n’est obligatoire.
- Vérifier sur un passage de collecte réel que `half-full-time` est bien
  enregistré (9 issues, cote d’ouverture, détail bookmakers).
- Ne pas modifier `LAB_MIN_MARKETS` (3) ni la règle de collecte sans accord.

### 3. Coût réel et anti-blocage (D3)

- Après 1 à 2 jours de collecte, comparer la taille des observations et des
  fichiers-jours avant/après le 7e marché.
- Vérifier dans les logs l’absence de 403/429 répétés et le bon
  fonctionnement du disjoncteur (retry 429/5xx, coupure 30 min sur 403).
- Si le stockage augmente trop, revenir sur l’ajout plutôt que de changer les
  seuils.

### 4. Marchés suivants (D2 suite)

- Mesurer d’abord sur un échantillon plus large : `DRAW_NO_BET`, puis
  `DOUBLE_CHANCE`. Ils étaient complets sur 15/15 matchs avec cotes, mais
  l’échantillon reste petit.
- Pour chaque marché : normalisation des issues complètes, même seuil, même
  calibration, même suivi, tests et documentation.
- Faire valider le nouveau dénominateur du seuil (3/8 ?) avant de l’ajouter.
- `CORRECT_SCORE`, `EUROPEAN_HANDICAP` et `ASIAN_HANDICAP` : seulement après
  validation du coût de stockage (≈ 110 à 119 cotes par match).
- `ODD_OR_EVEN` reste écarté (8/15 matchs, aucune cote active).

### 5. Bookmakers non français (option, sur accord)

- Mesurer la couverture avec d’autres géos :
  `node scripts/flashscore-coverage.mjs --date 2026-12-20 --limit 80 --geo GB`
  (adapter `--date` à la date du jour).
- Comparer couverture des matchs, nombre de bookmakers et volume avant de
  changer `FLASHSCORE_GEO`.
- Pas de collecte multi-géo par match sans validation (requêtes en plus).
