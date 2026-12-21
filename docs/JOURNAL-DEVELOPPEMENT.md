# Journal de développement

Tenue à chaque session de travail significative, par ordre chronologique.
Une entrée = objectif, fait, décisions, vérifications, état de déploiement,
reste à faire. Aucun secret dans ce fichier (voir l'hygiène dans
`AGENTS.md`). Le détail technique vit dans les docs de référence
(`OBSERVATOIRE.md`, `FLASHSCORE.md`, `DEPLOYMENT.md`, plans dans `docs/`) ;
ce journal garde la trace des sessions et des arbitrages.

## 2026-12-20 — Revue visuelle, Draw No Bet/Double Chance écartés, score exact ajouté

- Branche `fix/observatoire-finitions` (mi-temps/fin, 7e marché, commit
  `16ac49d` déjà poussé le matin).
- Revue visuelle du §1 de `RESTE-A-FAIRE.md` : captures 360 px et bureau
  (Accueil, Cotes, Explorer Marché/Ligue/Zone, fiches), fixtures
  `verify-ui.mjs` étendues à Mi-temps/fin (libellé + favori 1/1), contrôles
  Telegram du libellé. `verify:ui` et `audit:ui` verts.
- Mesures élargies (script de couverture, geo FR, délai 800 ms) :
  `DRAW_NO_BET` et `DOUBLE_CHANCE` complets en FT sur 17/17 matchs avec
  cotes le 20/12 et 19/19 le 21/12. **Décision utilisateur** : retirer ces
  deux candidats et ajouter plutôt `CORRECT_SCORE`.
- Implémenté `correct-score` (« Score exact ») comme 8e marché : grille
  commune 0:0–4:4 (25 issues) exigée complète et active chez chaque
  bookmaker retenu, scores hors grille ignorés, seuil conservé à 3 marchés
  requis (3/8). Moteur, Worker, serveur, Telegram, UI, i18n et docs alignés.
- Test local sur données réelles (6 événements sondés/en direct) : 6/6 en
  8/8 marchés avec score exact complet, ouverture 100 %, marge de grille
  moyenne 44,2 % ; écran Cotes local alimenté par 2 observations réelles.

## 2026-12-20 — Revue critique de l'exploitation des données

- Audit en lecture seule (collecte, moteur de schémas, écrans) : base
  statistique saine (Wilson, FDR, rétrécissement, scores vérifiés), mais
  exploitation limitée par la réduction au favori, le temps aplati en
  ouverture→dernier relevé, l'absence de validation hors échantillon,
  un Brier comparé entre marchés aux échelles incompatibles, et le ROI
  « meilleur marché » maximum a posteriori en tête d'affiche.
- Correctifs exécutés dans la foulée : fiche match `/6` → `/8`, tri
  d'accueil par borne basse d'IC95, Brier multiclasse sans étiquette
  qualitative (projections et mappings client enrichis), ROI poolé en
  tuiles/lignes/suivis, **validation temporelle des motifs** (découverte
  60 % / validation 40 %), q-values affichées en Explorer, barres de
  calibration en Cotes, glossaire et traductions alignés.

## 2026-12-21 — Schémas v2 : conception arbitrée, puis exécution des lots

- Conception (`docs/PLAN-SCHEMAS-V2.md`) arbitrée avec l'utilisateur :
  D1 bandes de probabilité absolue, D3 dérivation à la lecture (signature
  stockée v1 inchangée), D5 ordre C2→B1→A→C1 ; D2/D4/D6 selon les
  recommandations du plan.
- **C2** Cotes par ligue × marché dans l'agrégateur partagé et sélecteur
  de marché dans l'écran Cotes.
- **B1** Trajectoires : points, amplitude, volatilité, renversement dans
  `variationFromSnapshots`, propagés par les endpoints mouvements,
  mini-trajectoires en fiche match.
- **A** Motifs stratifiés par bande du favori Résultat (F1 <45 %,
  F2 45–60 %, F3 >60 %), même famille FDR et validation temporelle.
- **C1** Série hebdomadaire de taux (26 dernières semaines présentes) et
  sparklines SVG en fiches configuration/marché/ligue/zone.
- **B2** Motifs stratifiés par état de mouvement du favori Résultat ;
  **B3** `kickoffAt` explicite à la collecte (horodatage complet
  seulement) et délai avant coup d'envoi du dernier relevé dans les
  mouvements ; **C3** mouvements en mode détail (toutes issues du match,
  groupées par marché en fiche match).
- Optimisation CPU Worker : série hebdomadaire en cache par date et
  désactivable (`serie: false`) sur les chemins qui ne l'affichent pas —
  un `Exceeded CPU Limit` sur `/configurations` à froid avait été observé
  au premier snapshot de logs post-déploiement.
- Vérifications : build, lint sans warning, 272 tests, `verify:ui`,
  `audit:ui` verts à chaque lot.

## 2026-12-21 — Déploiement production et surveillance

- Commits `89c502e` (lots du 20–21/12) puis `f8738c0` (optimisation CPU),
  poussés sur `fix/observatoire-finitions` puis mergés en fast-forward sur
  `main` et poussés. `marketing/` reste non suivi, hors périmètre.
- Worker Cloudflare déployé (`npm run worker:deploy`) : versions
  `035b4bad…` puis `00fc1011…` sur
  https://truevalue.ratdepromo80.workers.dev, cron chaque minute actif.
- Contrôles production : racine et `/api/health` HTTP 200, `/api/ready`
  200 (stockage Supabase ok), source active non bloquée, assets du nouveau
  code servis, `par_ligue_marche` présent dans l'API odds. En lecture seule
  Supabase : 1 observation avec score exact déjà enregistrée par les ticks
  du nouveau code ; le score exact n'apparaîtra en vue publique publique
  qu'après collecte + délai public de 48 h.
- Surveillance arrière-plan mise en place : automatisation toutes les
  6 heures jusqu'au 24/12/2026 (santé, ticks, erreurs CPU, tailles
  Supabase, comptage score exact), alerte uniquement en cas d'anomalie.
- Reste à faire : suivi coût/stockage réel à J+1/J+2 (comparer les tailles
  avant/après les 7e et 8e marchés, `RESTE-A-FAIRE.md` §3) ; la visibilité
  publique du score exact suit le délai de 48 h.
- Ce journal est créé à la demande de l'utilisateur le 21/12/2026, avec sa
  convention de tenue dans `AGENTS.md`.
- Surveillance arrière-plan activée le même jour : automatisation toutes
  les 6 heures jusqu'au 24/12 (santé, ticks, CPU, tailles Supabase, score
  exact), alerte uniquement en cas d'anomalie.

## 2026-12-21 — Densité de l'interface : sous-onglets Cotes et 4e onglet Suivis

- Constat utilisateur : 3 onglets, mais des écrans trop denses (surtout
  Cotes et Explorer). Arbitrage : garder une navigation resserrée, ajouter
  de la hiérarchie interne plutôt que multiplier les écrans.
- Écran Cotes scindé en deux sous-onglets internes, **Cotes** (mouvements,
  marges, ligues) et **Calibration** (par marché, par ligue), état de
  session `oddsTab`.
- Explorer : les 7 regroupements avancés sont repliés par défaut derrière
  « Plus de regroupements » (forcés ouverts si le groupe actif est avancé).
- Navigation portée à 4 onglets : **Suivis** pointe sur la page existante
  des suivis et alertes Telegram (`#/alertes`, titre « Suivis et
  alertes »), sans créer d'écran doublon ; l'icône cloche et la page
  Profil restent en place.
- Vérifications : build, lint, 272 tests, `verify:ui` (sous-onglets,
  repli Explorer, onglet Suivis actif), `audit:ui` — verts. Aperçu local
  sur données réelles du jour via tunnel temporaire avant déploiement ;
  déploiement en attente d'un go explicite.
- Correction dans la foulée (retour utilisateur) : le 4e onglet Suivis
  pointait sur la même page que la cloche existante — redondant, sans
  valeur d'exploration. Il est **retiré** ; navigation revenue à 3 onglets,
  la page reste accessible par la cloche (titre « Suivis et alertes »
  conservé, il décrit le contenu). Les sous-onglets Cotes/Calibration et
  le repli des regroupements avancés sont conservés.

## 2026-12-21 — Détecteur de schémas en direct (v1)

- Arbitrages utilisateur : double score (ROI espéré prudent **et** écart
  de calibration affichés côte à côte) et affichage immédiat en direct
  plutôt qu'attente d'un forward test — avec statuts de maturité
  (émergent / en validation / validé / en déclin) pour ne jamais présenter
  du provisoire comme du prouvé.
- Moteur pur `src/detecteur.js` : candidats dérivés à la lecture
  (configuration, × bande du favori, × état de mouvement, ligue × marché),
  découverte/validation 60/40, ROI de validation et sa borne basse
  normale, écart annoncé/observé, FDR sur la famille complète, série
  hebdomadaire par candidat.
- Endpoints `/detector` serveur Express et Worker (lecture seule, cache
  par version de données), écran « Détecteur » et 4e onglet de navigation
  (distinct de la cloche : liste de schémas scorés en direct).
- Vérifications : tests unitaires du moteur, route serveur, parité Worker,
  `verify:ui` (écran + état vide), `audit:ui` — verts. Aperçu local sur
  données réelles du jour via tunnel temporaire ; déploiement en attente
  d'un go explicite.
- Aperçu tunnel ensuite alimenté par un snapshot **lecture seule de la
  base de production** (1 089 observations déjà publiques >48 h, aucune
  écriture) : le détecteur y est peuplé (43 tests, candidats par famille).
  Correctif visuel au passage : libellés de navigation resserrés à
  ≤560 px (le 4e onglet tronquait à 390 px).

## 2026-12-21 — Refonte de l'interface, étape 2 : système de design

- Suite à l'audit livré (étape 1) et validé par l'utilisateur : ajout du
  système de design en fin de `site/style.css` (jetons couleur, typographie,
  espacement, rayons, ombres + composants `.card`, `.match-card`,
  `.stat-compare`, `.stat`, `.tabs`, `.help-btn`, `.tag`, `.state`).
- Calme visuel : palette neutre, accent unique bleu (`--accent`),
  `--volt` réduit à une teinte d'accent claire, titres droits sans italique
  ni capitales, en-tête/bandeau/pied clairs, dialogue et bandeaux noirs
  remplacés par des surfaces bordées.
- Aperçu local `/design` (route servie hors production uniquement) +
  documentation `docs/DESIGN-SYSTEM.md`. Version du CSS portée à `?v=12`.
- Constat : le littéral `\u00a0%` signalé pendant l'audit n'était pas un
  bug — la séquence d'échappement produit bien une espace insécable dans
  le navigateur (vérifié sur l'accueil rendu).
- Choix par défaut en attendant confirmation : « Forme » absente affichée
  « Non disponible » (pas de donnée inventée) ; « Marge » à renommer
  « Regroupement » lors de la refonte des écrans concernés.
- Vérifications : `npm run build` et `npm run lint` verts, `npm test`
  274/274 ; captures mobiles 390 px de `/design` et de l'accueil (pas de
  débordement horizontal, aucune erreur JS).
- Non déployé, aucun commit.

## 2026-12-21 — Refonte de l'interface, étape 3 : écran d'un match

- Choix par défaut validés par l'utilisateur : forme affichée « Non
  disponible » (aucune donnée inventée) ; « Marge » sera renommée
  « Regroupement » sur les écrans concernés dans la suite de l'étape 3.
- Fiche match (`renderMatchDetail` dans `site/modules/views.js`) réécrite en
  trois niveaux : N1 héros (équipes en titre, état, score, phrase clé
  construite sur les seuls champs présents, probabilités implicites 1/X/2 au
  dernier relevé, forme « Non disponible », bouton Suivre) ; N2 « Ce que
  disent les marchés » (marchés couverts, convergences/neutres/contradictions,
  mouvement du favori 1X2, configuration avec taux, IC95, échantillon et
  période) ; N3 onglets Résultat / Signature / Mouvements.
- Les probabilités 1X2 viennent de `/api/observatoire/movements` (déjà chargé
  pour la fiche) : aucun nouveau calcul, aucune valeur inventée. Champ
  `capturedAt` désormais transmis au client pour dater le relevé.
- Ajouts : composants CSS `.odds-grid`/`.odds-cell`, `.match-hero`,
  `.compare-fill.is-mid/.is-bad` ; glossaire « Probabilité implicite » ;
  traductions en/es/ru des nouveaux libellés ; `style.css?v=13` ; onglet
  par défaut `apercu` pour la route match (`app.js`) ; `verify-ui.mjs` clique
  l'onglet Mouvements et contrôle le niveau 1.
- Vérifications : `npm run build`, `npm run lint`, `npm test` (274/274) et
  `npm run verify:ui` verts ; captures 390 px d'un match à venir et d'un
  match joué, onglets Résultat / Signature / Mouvements (0 débordement,
  aucune erreur JS).
- Non déployé, aucun commit.

## 2026-12-21 — Refonte de l'interface, étape 3 : navigation entre les données

- Suite validée de la fiche match : même travail sur les écrans et composants
  qui servent à circuler entre les données (accueil, Explorer, Cotes,
  Détecteur, fiches liées).
- Styles seulement (`site/style.css`, bloc « ÉTAPE 3 — NAVIGATION ENTRE LES
  DONNÉES » en fin de fichier ; aucun changement de markup, de logique ni de
  données) :
  - listes `.card-list` / `.locked-wrap` / `.led` en carte bordée, lignes
    `.mrow` et `.grow-row` séparées par un filet, bande de couleur ramenée de
    8 px à 3 px, survol sans décalage, titres en police d'affichage, chiffres
    alignés ;
  - en-têtes de jour et de section : sous-titre sous le titre sur mobile ;
  - cartes « meilleurs résultats » (`.best-card`) et `.bc` : surface claire
    bordée, plus de cadre noir 2 px ni de vert néon au survol ;
  - filtres de l'Explorer : panneau et tuiles `.fcell` en carte, choix actif
    en bleu clair, bouton « Réinitialiser » et chevron sobres ;
  - champ de recherche bordé, chiffres clés `.kpi-value` en police d'affichage.
- Version du CSS portée à `?v=14`.
- Vérifications : `npm run build`, `npm run lint`, `npm test` (274/274) et
  `npm run verify:ui` (83 contrôles, aucun échec) verts ; captures 390 px de
  l'accueil, de l'Explorer (filtres et résultats), des Cotes et du Détecteur
  (0 débordement horizontal, aucune erreur JS).
- Non déployé, aucun commit.

## 2026-12-21 — Refonte de l'interface, étape 3 : pages dédiées par élément

- Demande : une page dédiée pour chaque élément du Détecteur, et pour les
  autres éléments qui n'en ont pas, de façon pertinente.
- Détecteur (`site/modules/views.js`, `site/app.js`) : chaque schéma détecté a
  désormais sa page `#/detecteur/<id>` (statut, échantillon, taux de
  validation et de découverte, ROI de validation et borne basse, calibration,
  série par semaine détaillée, bouton Suivre, liens vers la configuration, le
  croisement Marché × Ligue, le marché et la ligue). La liste affiche les
  20 premiers schémas puis replie les autres dans « Voir les {n} autres
  schémas » : les 75 candidats restent accessibles. Route directe, bouton
  retour vers le Détecteur et état « Schéma introuvable » testés.
- Accueil : chaque motif significatif ouvre sa page `#/motif/<code||bande||mouvement>`
  (q FDR, taux de confirmation, taux de référence 1X2, validation temporelle,
  liens vers la configuration et le schéma du Détecteur). Données déjà
  chargées (`patterns`), aucun appel supplémentaire.
- Cotes : les lignes « Mouvements et marges par marché » et « Calibration
  par marché » renvoient à la fiche marché ; la calibration par ligue renvoie
  à la fiche ligue. La fiche marché charge les cotes à la demande
  (`ensureOdds` étendu à la route `marche`) et affiche une section « Cotes et
  calibration » qui reprend les chiffres de l'écran Cotes, sans nouveau
  calcul. Un échec de chargement propose « Réessayer ».
- Glossaire : quatre termes ajoutés (Schéma détecté, Validation temporelle,
  Bande du favori (F1–F3), Statut d'un schéma). Traductions en/es/ru des
  nouveaux libellés. Aucune donnée inventée, aucune logique métier modifiée.
- Vérifications : `npm run build`, `npm run lint`, `npm test` (275/275) et
  `npm run verify:ui` verts ; parcours navigateur 390 px sur l'aperçu local :
  Détecteur → page schéma (accès direct, retour, schéma inconnu), Accueil →
  page motif, Cotes → fiche marché (0 débordement horizontal, aucune erreur JS).
- Audit strict (`npm run audit:ui`) : 1 erreur de contraste dans le glossaire
  (ancien bloc `.dialog` qui redéfinissait les jetons de texte en clair sur un
  fond blanc). Correctif : suppression des redéfinitions locales `--ink`,
  `--muted`, `--line`, `--bg` dans `.dialog` (`site/style.css`) ; l'audit passe
  ensuite à 0 erreur / 0 avertissement.
- Déployé sur le Worker Cloudflare `truevalue`
  (https://truevalue.ratdepromo80.workers.dev) avec `wrangler deploy`,
  version `44c93b09-b2d6-4f71-9406-19c3840194d4`. Vérifié après déploiement :
  `/api/health` 200, `/api/ready` 200 (`storage: supabase`,
  `persistence: ok`), accueil 200, `/app.js` contient les nouvelles vues,
  `/api/lab/v2/detector` 200.
- Commit et push sur la branche `fix/observatoire-finitions` (exclut le
dossier `marketing/`, hors périmètre).
