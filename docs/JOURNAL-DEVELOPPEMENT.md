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

## 2026-12-21 — Migration du stockage Supabase vers Cloudflare R2 (local)

- Panne constatée en prod : toutes les routes de données renvoient 503
  « Stockage temporairement indisponible ». Cause : le projet Supabase
  `edkpnygommpshwwtdjkw` répond 402 `exceed_egress_quota` (quota de sortie
  dépassé, service restreint côté facturation). Aucun correctif possible
  côté code tant que Supabase bloque le projet.
- Solution retenue (gratuite, même compte que le Worker) : stockage sur
  Cloudflare R2 (10 Go gratuits, pas de coût de sortie). Travail fait en
  local uniquement, aucun déploiement, aucune clé Supabase retirée.
- `worker/store.js` : nouvelle classe `R2BlobStore`, même surface que
  `SupabaseBlobStore` (load, refreshCore, loadDays, dropText, releaseDay,
  deleteKey, getJson, setJson, flush, mergeFlush, readRemoteRaw), un objet
  par clé (`lab-meta.json`, `store-meta.json`, `lab-day-<date>.json`,
  `lab-observations.json`). `kind` vaut `supabase` ou `r2`.
- `worker/index.js` : binding `env.LAB_BUCKET` prioritaire sur Supabase ;
  `/api/ready` affiche `storage: "r2"` ; la fusion d'état des alertes
  avant flush lit le distant via `readRemoteRaw` (R2) ou la requête REST
  Supabase (inchangé).
- `worker/wrangler.toml` : binding R2 `LAB_BUCKET` / bucket `truevalue-lab`
  déclaré (commentaire : créer le bucket distant avant tout déploiement).
  En local, `wrangler dev` simule le bucket.
- Vérification avec le vrai backup local
  (`backups/app_state-2026-12-21T19-25-49-276Z.json`, 29 objets importés
  dont 26 fichiers-jours) dans un bucket mémoire : `/api/ready` 200
  (`storage: r2`), `/api/lab/v2/overview` 200 (1 316 observations,
  8 marchés), `/api/lab/v2/matches` 200, `/api/lab/v2/detector` 200
  (65 candidats).
- Tests : `test/worker-r2.test.js` (5 tests : chargement/flush/relecture,
  fichiers-jours et suppression, mergeFlush, Worker R2 de bout en bout,
  erreur d'écriture). `npm run build`, `npm run lint`, `npm test`
  (280/280) verts.
- Reste à faire : créer le bucket distant, importer les objets du backup,
  vérifier en préprod, puis déployer et retirer les secrets Supabase du
  Worker.

## 2026-12-22 — Diagnostic du quota de sortie Supabase et préparation de la refonte SQL

- Constat : 34,39 Go de sortie consommés sur 5 Go (cycle du 30/11 au 30/12),
  environ 2 à 4 Go par jour récemment. Le projet Supabase répond toujours
  402 `exceed_egress_quota`.
- Mesure locale sur le backup du 21/12 (26 jours, 1 653 observations,
  20,58 Mo de fichiers-jours) et lecture du code `worker/`, `src/`,
  `server.js`. Aucun accès aux journaux de production ; aucune action sur
  la base de production.
- Sources de sortie identifiées :
  - cron chaque minute (~1,8 Mo/tick, ~2,6 Go/jour) : jours futurs pour les
    alertes retéléchargés à chaque tick (`loadDays` puis `dropText`,
    1,22 Mo/tick ≈ 1,76 Go/j) ; `alert_stats_snapshot` périmé toutes les
    30 min recharge tous les jours (20,58 Mo × 48 ≈ 0,99 Go/j) ;
    `refreshCore` 48,9 Ko par tick (70 Mo/j) ; `store-meta.json` relu deux
    fois par tick (59 Mo/j) ; chargements pour la collecte (~30–60 Mo/j).
  - requêtes HTTP : `refreshCore` 48,9 Ko à chaque requête ; routes
    `configurations`, `performance`, `patterns`, `odds`, `detector`
    retéléchargent tous les fichiers-jours (20,58 Mo) à chaque requête
    même à chaud (`releaseDay` vide le cache) ; `overview`, `matches`,
    `movements`, `convergences`, `contradictions`, `compare` chargent tous
    les jours au premier appel d'isolat (le drapeau
    `dayIndexCrossDayDupes=true` désactive le chemin compteurs).
- Constat vérifié dans le code : le mouvement du favori est perdu sur le
  Worker pour les motifs et le Détecteur (`lightObservation` supprime
  `snapshots` dans `forEachDayLight`, donc `variationFromSnapshots` renvoie
  toujours `null`). `handleMovements` garde les snapshots complets.
- Proposé (en attente de validation, aucun code modifié) :
  - hotfix immédiat sans changement de schéma : cache des jours futurs
    d'alertes, seuil des stats d'alertes porté à 24 h, écriture
    `store-meta` seulement si changement (et une seule lecture par tick),
    `refreshCore` limité à 1×/5 min par isolat, TTL du cache edge des
    routes lourdes à 1 h et cache edge des routes publiques ; option
    temporaire : cron toutes les 5 min.
  - refonte Supabase : tables `matches`, `odds`, `snapshots`,
    `subscriptions`, `settings`, alertes, paiements, agrégats ; RLS activée
    partout, accès `service_role` uniquement ; agrégats SQL + `pg_cron`
    (p-values et FDR gardés en JavaScript sur des totaux compacts) ;
    pagination côté base ; plan de migration en commits (schéma, import,
    double écriture, comparaison, bascule route par route, retour arrière).
- Vérifications : aucune modification de code, aucun commit, aucun
  déploiement. La migration R2 locale non commitée reste dans l'arbre de
  travail, séparée de ce travail Supabase.
- Reste à faire : validation de l'utilisateur, puis hotfix immédiat ;
  ensuite schéma SQL et taille estimée (90 et 365 jours) à valider avant
  toute implémentation.

## 2026-12-22 — Étude de migration des données vers Cloudflare D1

- À la demande de l'utilisateur : étude avant tout code (`docs/PLAN-MIGRATION-D1.md`),
  limites officielles D1/R2 vérifiées le jour même, volumes mesurés sur le
  backup local (1 316 observations uniques dédupliquées, ~50/jour, 14,2
  issues et 80,7 snapshots par match, 12,1 Ko de JSON par match).
- Résultat chiffré : en gratuit, D1 plafonne à 500 Mo/base, 5 M de lectures
  et 100 000 écritures par jour. Notre régime normalisé borné tiendrait en
  ~7 000 écritures/jour (pic ~20 000) et ~60–90 Mo à rétention 90 j ;
  le mode blob tient en ~26 lignes lues par requête lourde. Le vrai risque
  n'est pas le stockage mais les scans complets en lecture (d'où les
  agrégats incrémentaux en phase 2) et l'append-all des snapshots les jours
  de pic.
- Recommandation de l'étude : phase 1 en mode blob D1 (même interface que
  le store R2 déjà en place) pour éviter une double migration de support,
  ou R2 si la priorité est de rouvrir la prod au plus vite ; phase 2 en
  normalisé + agrégats, bascule route par route, élagage budgété.
  Arbitrage utilisateur en attente (support de phase 1, rétention
  90 j vs 365 j/Workers Paid, politique snapshots).

## 2026-12-22 — Bascule du stockage de production vers D1 (blob)

- Décision utilisateur : pas de R2 (activation impossible sans moyen de
  paiement sur le compte) → phase 1 D1 blob de `PLAN-MIGRATION-D1.md`,
  rétention 90 j conservée, politique snapshots bornée réservée à la
  phase normalisée.
- `D1BlobStore` (`worker/store.js`) : même interface que R2/Supabase,
  table `kv_chunks` découpée en chunks de 400 000 caractères (plafond D1
  2 Mo/ligne), flush par clé en batch transactionnel. Binding `LAB_DB`
  prioritaire, repli R2 puis Supabase. Schéma dans `worker/d1-schema.sql`.
- Base `truevalue-lab` créée, schéma appliqué, import du backup Supabase
  du 21/12 (28 clés lab/store-meta/fichiers-jours, 428 chunks, 20,6 Mo ;
  le fichier legacy `lab-observations.json` n'est pas importé : > plafond
  de ligne et inutile en mode jours).
- Tests : `test/worker-d1.test.js` (faux binding mémoire : chargement,
  découpage gros fichiers, refreshCore, mergeFlush, bout-en-bout Worker,
  erreur d'écriture) ; suite complète 286/286, `verify:ui`/`audit:ui` verts.
- Déployé : version Worker `772a1faf-af42-4947-96d5-19c2e8c0b6bb` sur
  https://truevalue.ratdepromo80.workers.dev. Vérifié après déploiement :
  `/api/ready` → `storage: "d1"`, overview 200 (1 204 observations
  publiques), configurations 200, détecteur 200 (52 tests, candidats
  peuplés), tick cron « terminé » écrivant en D1 (tail). Un premier
  `/overview` à froid est passé en 503 transitoire puis 200 (assemblage
  froid déjà connu, sans rapport avec le magasin).
- Surveillance arrière-plan adaptée à D1 (compteurs `kv_chunks` via
  wrangler, `storage` attendu à `d1`), mêmes cadence et expiration.
- Reste à faire : phase 2 normalisée (tables + agrégats, bascule route par
  route) selon `PLAN-MIGRATION-D1.md` ; retrait des secrets Supabase du
  Worker après période d'observation ; la couverture « score exact »
  publique suit la collecte D1 des ticks (observations du 21/12 entrant
  dans la fenêtre publique >48 h).

## 2026-12-22 — D1 phase 2a : tables normalisées et double écriture

- Schéma `worker/d1-normalized-schema.sql` appliqué en distant :
  `matches` (PK fixture+jour, index jour/ligue/code/coup d'envoi),
  `sides` (PK fixture+jour+marché+issue), `snapshots` (PK + phase +
  horodatage). Le blob `kv_chunks` reste la source lue.
- Writer `worker/d1-normalized.js` : upserts idempotents (matchs/côtés) et
  snapshots en `INSERT OR IGNORE` sur clé naturelle — un re-passage ne
  réécrit que les points nouveaux. Branché en double écriture tolérante
  (échec loggé, jamais bloquant) dans tous les chemins de collecte du
  Worker : lots de cotes (mode jours et legacy), ticks résultats
  (jour + inter-jours), suppressions de jours purgés.
- Backfill depuis le backup du 21/12 : 1 316 matchs, 19 197 issues,
  35 809 snapshots **élagués à l'import** (ouverture + dernier point par
  issue, pour tenir le quota d'écritures du jour ; les re-collectes
  suivantes ré-appendent les points intermédiaires au fil de l'eau).
  Comptes distants vérifiés égaux aux attendus.
- Tests : `test/worker-d1.test.js` étendu (conversion `obsToRows`,
  idempotence, suppression par jour sur faux D1 mémoire) ; suite complète
  286/286, `verify:ui`/`audit:ui` verts.
- Déployé : version Worker `86ecf549-297f-4bfb-abfe-764fb919f310`.
  Vérifié en post-déploiement : tick « terminé » sans erreur de double
  écriture dans les logs, +1 002 snapshots écrits par un tick (re-collectes),
  lectures toujours servies par le blob (aucun changement visible).
- Reste à faire : bascule des lectures route par route (overview/compteurs,
  matchs, mouvements, configurations/performance, patterns/détecteur) avec
  comparaisons avant/après, agrégats incrémentaux si les scans SQL
  menacent le quota de lectures, puis arrêt de la double écriture blob et
  retrait des secrets Supabase.

## 2026-12-22 — D1 phase 2b : lecture SQL de l'overview

- `worker/d1-reads.js` : `overviewFromD1` reproduit les définitions du
  handler blob (compteurs, couverture par marché sur les probabilités
  présentes, périodes jouées, masquées de la vue retardée) en 2–3 requêtes
  agrégées indexées sur `matches`/`sides`. Le filtre public 48 h SQL
  équivaut à `isPubliclyVisible` (date complète si présente, sinon fin du
  jour UTC).
- Bascule dans `handleOverview` du Worker : tentative SQL d'abord, tout
  échec journalisé puis repli automatique sur les chemins blob existants
  (compteurs `dayIndex` puis chargement complet). Aucun changement visible
  côté client.
- Parité vérifiée avant déploiement sur les données réelles : agrégats SQL
  distants = overview blob (1 204 observations publiques, 1 186 signatures
  complètes, 829 résultats vérifiés). Tests : unité `overviewFromD1` sur
  faux D1, bout-en-bout Worker servi par SQL, repli blob inchangé quand les
  tables sont vides ; suite 289/289, `verify:ui`/`audit:ui` verts.
- Déployé : version Worker `57159cf0-a859-4ea1-b2a2-59e3bf0e7f09`.
  Vérifié en prod : overview 200 avec les mêmes comptes, détecteur
  toujours servi par le blob, aucune erreur « overview SQL » dans les logs
  pendant un appel réel tracé au tail.
- Reste à faire : bascule des lectures suivantes route par route (matchs,
  mouvements, configurations/performance, patterns/détecteur), agrégats
  incrémentaux si les scans SQL menacent le quota de lectures, puis arrêt
  de la double écriture blob et retrait des secrets Supabase.

## 2026-12-22 — D1 phase 2b : lecture SQL de la liste des matchs

- Colonnes générées `sig0`–`sig3` (migration `d1-normalized-schema-v2.sql`
  appliquée en distant, découpage vérifié sur lignes réelles) pour les
  filtres signature positionnels en SQL.
- `matchesFromD1` (`worker/d1-reads.js`) : même sémantique que le handler
  blob — filtres date/ligue/fixture/signature/marché/zone, phase
  à-venir/passé (`matchPhase` : score présent ou coup d'envoi + grâce 3 h),
  comptes sur la base pré-phase (évaluables, hits, Brier du favori 1X2),
  tri date+fixture, pagination, lignes au format `toMatchSummary`
  (favori 1X2 et du marché filtré par sous-requête max). Source autre que
  flashscore → repli blob ; toute erreur SQL → repli blob journalisé.
- Tests sur vrai SQLite en mémoire (schémas réels appliqués) : comptes,
  phases, filtres ligue/signature/marché (mi-temps manquante exclue sur
  match joué), pagination, fenêtre publique 48 h ; bout-en-bout Worker.
  Suite complète 291/291, `verify:ui`/`audit:ui` verts.
- Parité prod avant/après déploiement sur 4 requêtes : mi-temps (905
  total, mêmes comptes) et signature (87) identiques au chiffre près ;
  défaut/passés +15 observations non évaluables apparues entre les deux
  captures pendant les ticks (évaluables/hits/Brier et premières pages
  identiques).
- Déployé : version Worker `07100334-9177-41ab-8e4f-ab0e1b6d13f8`.
  Vérifié en prod : `/matches` 200 pendant un tail, aucun repli SQL loggé.
- Reste à faire : mouvements, configurations/performance,
  patterns/détecteur en SQL (agrégats incrémentaux si les scans menacent
  le quota de lectures), puis arrêt de la double écriture blob et retrait
  des secrets Supabase.

## 2026-12-22 — D1 phase 2b : mouvements SQL et mesures de tenue

- `movementsFromD1` (`worker/d1-reads.js`) : détail par fixture exact
  (points complets, `variationFromSnapshots` partagé) ; liste filtrée par
  code en agrégats par issue (ouverture/fermeture/min/max, déduplication
  plus forte variation côté JS — volatilité/renversement non calculables
  depuis les agrégats, `points` omis en liste) ; liste sans filtre →
  repli blob (scan évité). Index `idx_matches_sig` ajouté : la requête
  liste filtrée passe de 76 050 à 2 271 lignes lues (mesuré en distant).
- Correctif de parité : les issues sans point d'ouverture perdaient leur
  variation côté SQL (import élagué ouverture+dernier) — appoints ciblés
  du premier point (2 874 lignes en `OR IGNORE`) : total liste revenu
  exactement à la référence blob (252, détail 14 inchangé). Arrondis
  alignés sur le blob (2 décimales).
- Basculement dans `handleMovements` (chemin async, repli blob journalisé,
  chargement blob seulement en repli) ; patterns/détecteur/mouvements au
  TTL edge 300 s des routes lourdes. Tests sur SQLite réel (détail, liste,
  repli sans filtre) et bout-en-bout Worker ; suite 292/292.
- Déployé : versions `ebe5fc54…` puis `5dc8ddc3…` (arrondis). Vérifié en
  prod : liste code et détail identiques au blob, aucun repli SQL loggé.
- **Mesures de tenue (méta `rows_read` D1, base réelle du 22/12)** :
  overview retardée 1 320 lignes/exécution, page de matchs ~374,
  mouvements liste filtrée 2 271 (détail ~57), blob lourd 411 chunks par
  rechargement complet. Base : 32,7 Mo au total pour 1 320 matchs /
  19 457 issues / 40 954 snapshots. Projections à rétention 90 j
  (~4 600 matchs) : stockage ~130–160 Mo (< 500 Mo/base gratuite),
  écritures ~15 000/j en double écriture (~15 % du quota gratuit),
  lectures dominées par le trafic (overview ~4 600 lignes/exécution à
  90 j → ~1 000 exécutions/jour avant le quota ; les routes lourdes JS
  restent sur le blob, où le coût est le CPU d'agrégation déjà borné par
  le cache edge, pas un quota de lignes). Conclusion : l'hybride actuel
  (SQL pour overview/matchs/mouvements, blob pour les agrégations JS)
  tient en gratuit à 90 j ; à 365 j le stockage normalisé approcherait
  le plafond de 500 Mo/base — rester à 90 j ou passer en Workers Paid.
- Reste à faire : configurations/performance/patterns/détecteur en SQL
  (agrégats incrémentaux si le trafic les menace), puis arrêt de la
  double écriture blob et retrait des secrets Supabase.

## 2026-12-22 — D1 phase 2 terminée : lectures lourdes SQL, arrêt du blob, secrets retirés

- Routes lourdes basculées sur les tables normalisées via
  `fetchLightObservations` (`worker/d1-reads.js`) : reconstruction des
  observations légères (matchs + issues + snapshots 1X2 pour les familles
  mouvement) puis **agrégations JS existantes inchangées** — parité par
  construction, repli blob automatique en cas d'erreur SQL. Configurations,
  performance, patterns et détecteur lisent désormais D1 normalisé ;
  meta/réglages restent en `kv_chunks`.
- Parité prod avant/après (avant déploiement = blob, après = SQL) :
  configurations (20 entrées, première `1 | Oui | 1 | G3` n=202, taux
  60,2), performance 1X2 (n=1 160, taux 54,1, Brier 0,2269, ROI −11,72),
  patterns (6 tests, premier significatif `1 | Oui | X | G3` q=0,0006) —
  identiques. Détecteur : mêmes 52 tests et premier candidat ; les
  familles mouvement, inactives en blob (snapshots retirés par la
  projection légère), restent sans candidat ≥30 à ce jour.
- Arrêt de la double écriture blob : en mode jours, `persistLab` ne
  réécrit plus les fichiers-jours quand la double écriture normalisée est
  active (compteurs `dayIndex` toujours maintenus pour la méta).
  Vérifié en prod : tick « terminé » avec `stockage: []`, nombre de
  chunks blob inchangé (411), snapshots normalisés en croissance
  continue (+1 002 sur un tick observé en phase 2a). Rollback éventuel :
  redéployer la version précédente (les fichiers-jours blob sont figés au
  22/12, les tables normalisées restent la donnée à jour).
- Secrets `SUPABASE_URL` / `SUPABASE_SECRET_KEY` supprimés du Worker
  (vérifié après coup : `/api/ready` toujours `storage: "d1"`,
  overview 200). Le code conserve le repli Supabase/R2 si un binding
  réapparaît, sans effet en l'absence d'env.
- Suite complète 293/293, `verify:ui`/`audit:ui` verts avant chaque
  déploiement. Versions déployées : `30463527` (lourdes SQL), `474e9a14`
  (arrêt blob) — tête `main`=`fix/observatoire-finitions` alignées.
- Reste à faire (conditionnel, non bloquant) : agrégats incrémentaux si
  les lectures mesurées approchent le quota gratuit au trafic réel ;
  politique snapshots bornée déjà en place côté écritures (points complets
  des re-collectes, élagage historique à l'import).

## 2026-12-22 — Export des résultats agrégés depuis le début (aperçu local)

- À la demande de l'utilisateur : génération d'un fichier d'**agrégats
  uniquement** (aucune observation brute) depuis le snapshot local du
  21/12 (1 316 observations dédupliquées, période jouée 29/11 → 21/12) —
  résumé/couverture, métriques par marché (taux, Brier multiclasse, ROI
  simulé, série hebdomadaire), par ligue (1X2, ≥20), motifs FDR avec
  validation temporelle, candidats du détecteur, cotes/calibration
  (`summarizeOdds`). Recalculés avec les fonctions de l'app
  (`marketMetrics`, `simulatedRoi`, `detectSchemas`, `summarizeOdds`).
- Fichiers servis en téléchargement par le serveur d'aperçu local
  (tunnel temporaire) : `resultats-depuis-debut.json` (~200 Ko) et
  `resultats-depuis-debut.md` (résumé lisible) — vérifiés en HTTP 200
  via le tunnel. Aucun endpoint ajouté en production, aucun commit de
  données : les fichiers vivent hors dépôt, régénérables par le script
  d'export local.

## 2026-12-23 — Onglet Cotes : mouvements lisibles et reliés aux résultats (prototype)

- Retour utilisateur : dans Cotes, le mouvement ne disait pas ce qu'il
  mesure ni s'il parle des résultats, et les liens menaient à des pages
  muettes sur les cotes. Diagnostic vérifié dans le code et en prod :
  mouvement affiché en valeur absolue seule (le signé existait dans le
  payload), fiche ligue sans aucune section cotes, section cotes de la
  fiche marché reléguée en bas, aucun lien mouvement→résultat ni vers les
  schémas `cfg-mouv` du Détecteur (10 candidats en prod, invisibles
  depuis Cotes).
- Décisions grillées (4 rounds, réponses utilisateur) : les trois jobs
  (lire les mouvements, lien mouvement→résultat, schémas et matchs
  liés) ; enrichir les fiches existantes ; les deux variantes affichées
  (« avant coup d'envoi » prédictive / « tous relevés » descriptive) ;
  migration de la route odds du Worker vers SQL D1 ; exemples de matchs
  dans l'agrégat ; lot complet, prototype jetable d'abord, aucun
  déploiement sans feu vert séparé. Glossaire : État de mouvement du
  favori, Mouvement avant coup d'envoi, Mouvement tous relevés.
- Moteur (`src/odds.js`) : nouvel agrégat `mouvements_resultat`
  (par marché et ligue × marché ≥20, par état, par variante : n, hits,
  taux, probabilités annoncée/ouverture moyennes, jusqu'à 3 exemples de
  matchs par bucket). Mêmes définitions que l'existant (favori final,
  seuils de `variationFromSnapshots`) ; la variante avant coup d'envoi
  garde l'ouverture puis le dernier point au plus tard au coup d'envoi
  (coup d'envoi = `kickoffAt`, sinon `date` horodatée).
- Worker : `handleOdds` migré du blob figé vers `fetchLightObservations`
  SQL (nouvelle option `withAllSnapshots` : tous marchés, trois points
  par issue — ouverture, dernier pré-coup d'envoi, dernier relevé),
  repli blob inchangé en cas d'erreur.
- UI : Cotes affiche le mouvement signé (+ absolu en secondaire), les
  parts par état sur les lignes marché, et une section « Mouvements et
  résultats » (sélecteurs variante/marché, exemples cliquables vers les
  fiches matchs). Fiche marché : section cotes en tête d'aperçu, lignes
  mouvements→résultats des deux variantes, exemples, et candidats
  `cfg-mouv` du marché (route `marche` charge aussi le détecteur).
  Fiche ligue : nouvelle section « Cotes et mouvements » par marché.
  Libellé de retour « Cotes » ajouté (le retour suivait déjà
  `_prevHash`). i18n en/es/ru des nouveaux libellés.
- Verdict prototype (question : l'utilisateur voit-il ce que le
  mouvement raconte ?) : captures avant/après
  (`/tmp/opencode/truevalue-cotes.png`, parcours `verify:ui`). Avant :
  absolu seul, aucune lecture résultat, destination ligue muette.
  Après : signé, parts par état, annoncé vs confirmé par état avec
  exemples. Ajustement issu du prototype + mesure prod : défaut de
  variante passé de « avant coup d'envoi » à « tous relevés » — en prod,
  283 matchs 1X2 ont un point post-ouverture avant le coup d'envoi
  contre 1 285 mesurables tous relevés (les `kickoff_at` historiques
  sont quasi absents, mais `date` est horodatée partout).
- Vérifications : `npm run build`, `npm run lint`, `npm test`
  (298/298, dont 3 tests agrégat et 2 tests Worker SQL/odds),
  `npm run verify:ui` (88 contrôles, dont mouvements signés, section
  mouvements→résultats, cotes en tête de fiche marché, section ligue),
  `npm run audit:ui` (0 erreur / 0 avertissement).
- Déployé : non. Implémentation ramenée en local sur
  `fix/observatoire-finitions` (branche prototype supprimée après
  fusion squash), en attente du feu vert utilisateur.
- Reste à faire : déploiement (go explicite requis) puis mesurer les
  `rows_read` D1 de la route odds SQL en prod ; la couverture « avant
  coup d'envoi » croîtra avec les collectes horodatées ; les schémas
  `cfg-mouv` ne couvrent aujourd'hui que le marché 1X2 (périmètre du
  Détecteur).

## 2026-12-23 — Retours aperçu Cotes : exemples stylés, onglet conservé, formats de cotes, prochains matchs

- Retour utilisateur sur l'aperçu tunnel du prototype Cotes, quatre points.
- Exemples de matchs restylés : pastilles `.mouv-ex` (équipes en gras,
  date, delta coloré vert/rouge) dans un conteneur flexible, au lieu de
  liens texte enchaînés.
- Bug d'onglet corrigé (`renderNav`) : la section mémorisée ne retenait
  que Accueil/Explorer ; depuis Cotes, une fiche retombait sur Accueil.
  `navSection` couvre désormais les quatre onglets (sessionStorage et
  repli du bouton retour Telegram alignés).
- Format des cotes : préférence persistée `oddsFormat` (% défaut,
  décimal, fractionnel, américain) avec sélecteur sur l'écran Cotes.
  Conversion depuis les probabilités annoncées (cote équitable
  100 ÷ probabilité, avant marge — dit dans la note de section) ;
  appliquée aux annoncés des mouvements→résultats, aux tranches de
  calibration, au favori des lignes matchs, aux trajectoires de fiche
  match et aux cotes moyennes du Détecteur.
- Prochains matchs : section « Prochains matchs » sur l'écran Cotes
  (réutilise `upcomingHtml` et les matchs à venir déjà chargés au
  démarrage, avec les mêmes gardes Pro/retard que l'Accueil).
- Vérifications : build, lint, 298/298 tests, `verify:ui` 91 contrôles
  (nouveaux : section prochains matchs, conversion décimale 60 % → 1,67,
  onglet Cotes conservé sur la fiche), `audit:ui` 0/0.
- Déployé : non. Aperçu tunnel relancé sur la version corrigée, en
  attente du verdict utilisateur avant tout déploiement.
- Correctif aperçu (retour « même chose qu'avant ») : le bord
  Cloudflare du quick tunnel réécrivait le `Cache-Control: no-cache`
  d'origine des JS/CSS en `public, max-age=14400` — le navigateur
  resservait les anciens modules. `sendAsset` sert désormais
  `public, max-age=0, must-revalidate` hors prod (comme le Worker),
  versions d'entrée bumpées (`app.js?v=12`, `style.css?v=15`), et
  nouvel aperçu sur une URL de tunnel fraîche (aucun cache client
  contaminé). Vérifié via le tunnel : en-tête préservé, contenu neuf
  servi, 298/298 tests.

## 2026-12-23 — Écran Cotes : blocs compacts

- Retour utilisateur sur l'aperçu : « les éléments sont trop gros » sur
  l'écran Cotes. Choix confirmé : réduire tous les nouveaux blocs de
  l'écran Cotes, sans toucher au reste de l'application.
- Changement : `renderOdds` enveloppe l'écran dans `.cotes-screen` et le
  bloc CSS `ÉCRAN COTES — BLOCS COMPACTS` (fin de `site/style.css`)
  réduit, sous ce sélecteur uniquement : titre d'écran et de section,
  notes, sélecteurs `.fcell` (44 px min, libellés plus petits), grille
  des chiffres clés (2 colonnes sur mobile, 4 sur large), lignes
  `.grow-row` (padding, titres et textes secondaires), métriques,
  badges, pastilles d'exemples `.mouv-ex`, barres de calibration et
  marges internes. Aucune logique ni donnée modifiée. Versions d'entrée
  bumpées (`app.js?v=13`, `style.css?v=16`).
- Vérifications : `npm run build`, `npm run lint`, `npm test` (298/298),
  `npm run verify:ui` (91 contrôles, dont tous les contrôles Cotes) ;
  capture `/tmp/opencode/truevalue-cotes.png` revue à 390 px.
- Déployé : non. En attente du verdict utilisateur sur le nouvel aperçu.

## 2026-12-23 — Retour à l'ancienne esthétique (« stade »)

- Demande utilisateur après l'aperçu : revenir à l'ancien style graphique
  du site, celui d'avant la refonte « calme » du 21/12 (titres en
  italique et capitales, vert volt, en-tête noir, bandes défilantes,
  bordures encre, angles nets). Choix confirmé : tout le site.
- Changement : `site/style.css` restauré depuis `7ac19aa` (feuille
  d'avant la refonte, 1 644 lignes), ce qui retire la couche « SYSTÈME
  DE DESIGN — étape 2 » et le compactage `.cotes-screen`. Ajout en fin
  de feuille : le bloc des pastilles d'exemples `.mouv-ex` (adapté au
  style « stade ») et un bloc de compatibilité pour les 39 classes
  apparues après la refonte (fiche match `.card`, `.match-hero`,
  `.odds-grid`, `.stat-compare`, `.tag`, `.help-btn`, blocs Pro, etc.),
  stylées avec les jetons « stade ». Aucune logique, route ni donnée
  modifiée. `docs/DESIGN-SYSTEM.md` marqué comme archive. Versions
  d'entrée bumpées (`app.js?v=14`, `style.css?v=17`).
- Vérifications : `npm run build`, `npm run lint`, `npm test` (298/298),
  `npm run verify:ui` (91 contrôles), `npm run audit:ui` (0 erreur /
  0 avertissement). Captures revues à 390 px : Accueil, Explorer, Cotes,
  fiche marché, fiche match, Profil.
- Aperçu tunnel relancé (instantané local `backups/preview-data`,
  serveur local port 3123). Déployé : non, en attente du verdict
  utilisateur.

## 2026-12-23 — Lisibilité : moins dense, plus aéré (tout le site)

- Retour utilisateur après le retour à l'esthétique « stade » : « mieux
  organiser, rendre moins dense et fatigant ». Périmètre confirmé :
  tout le site ; points retenus : notes explicatives, espacement entre
  blocs, quantité de chiffres.
- CSS (`site/style.css`, bloc « LISIBILITÉ ») : titres d'écran et de
  section réduits, sections séparées par un filet encre et une respiration
  (`section + section` 28 px, h2 avec bordure haute), notes explicatives
  discrètes (petites, grisées, filet fin), bandeau de chiffres clés
  compact (2 colonnes sur mobile), lignes de liste plus aérées avec
  chiffres secondaires plus petits, valeurs `facts` réduites. Couleurs,
  polices et bordures « stade » conservées.
- Notes longues repliées (`foldLongNotes` dans `site/app.js` après rendu) :
  les paragraphes `.note` et `.section-sub` de plus de 220 caractères
  deviennent un `<details class="note-fold">` résumé « Comment lire ces
  chiffres » (traductions en/es/ru ajoutées). Les avertissements courts,
  blocs Pro, alertes, dialogues et notes avec bouton d'action restent
  visibles tels quels.
- Cotes (`site/modules/views.js`) : lignes par marché ramenées de 4 à 2
  lignes (mouvement signé, ouverture, marge, part en hausse/baisse) ;
  parts par état, bookmakers et dispersion retirés de la ligne (déjà
  présents dans « Mouvements et résultats » et la fiche marché) ; ligne
  « Par état » retirée de la fiche marché. Fonction `mouvSharesHtml`
  supprimée (devenue inutile).
- Vérifications : `npm run build`, `npm run lint`, `npm test` (298/298),
  `npm run verify:ui`, `npm run audit:ui` (0/0). Captures Accueil et Cotes
  revues à 390 px. Versions `app.js?v=15`, `style.css?v=18`.
- Déployé : non. Aperçu tunnel actif sur le serveur local (port 3123,
  instantané `backups/preview-data`).

## 2026-12-23 — Navigation verticale (menu + sélecteurs) et équilibre

- Demande utilisateur : rendre la navigation plus verticale dans les
  différents onglets, pour rendre l'app plus agréable, en équilibrant.
  Choix confirmé : les deux (menu principal en colonne et sélecteurs
  internes en listes verticales).
- CSS (`site/style.css`, bloc « NAVIGATION VERTICALE ») :
  - Grand écran (≥861 px) : `.app-shell` en grille, barre latérale noire
    de 240 px collante à gauche (marque, date, menu vertical avec icônes,
    rafraîchir / cloche / profil en pied), bande défilante et contenu à
    droite. Listes `.exp-grid` bornées à 560 px et `.seg.detail-selector`
    à 460 px pour rester lisibles.
  - Mobile (≤860 px) : en-tête non collant, marque et actions sur une
    ligne, menu vertical pleine largeur dessous (4 lignes de 44 px avec
    icônes, onglet actif en vert volt).
  - Sélecteurs internes : `.exp-grid` / `.exp-grid-4` en une colonne
    (`.fcell` en ligne label + sous-valeur à droite, 46 px min, repère
    gauche sur le choix actif) ; onglets de fiches `.seg.detail-selector`
    en colonne pleine largeur. Les groupes de pastilles (langue, thème,
    alertes) restent horizontaux.
  - Aucune logique ni donnée modifiée. Versions `app.js?v=16`,
    `style.css?v=19`.
- Vérifications : `npm run build`, `npm run lint`, `npm test` (298/298),
  `npm run verify:ui`, `npm run audit:ui` (0 erreur / 0 avertissement).
  Captures revues : Accueil et Cotes à 1280 px (barre latérale) et
  390 px (menu vertical), Explorer à 1280 px, fiche match à 390 px.
  Aucun débordement horizontal dans ces vues.
- Déployé : non. Aperçu tunnel actif (serveur local port 3123, instantané
  `backups/preview-data`).

## 2026-12-23 — Correctif navigation : menu vertical, sélecteurs inchangés

- Précision utilisateur : la demande portait sur la navigation des
  onglets (Accueil, Cotes, Explorer, Détecteur), pas sur les sélecteurs
  internes (format des cotes, marchés, filtres, onglets de fiches).
- Changement : suppression du bloc CSS de verticalisation des sélecteurs
  (`.exp-grid`, `.exp-grid-4`, `.fcell`, `.seg.detail-selector` et leurs
  largeurs max sur grand écran). Les sélecteurs reviennent en grille à
  2 colonnes / barre défilante comme avant. Le menu des onglets reste en
  colonne : barre latérale noire collante à gauche sur grand écran,
  menu vertical pleine largeur sous l'en-tête sur mobile.
- Vérifications : `npm run build`, `npm run lint`, `npm test` (298/298),
  `npm run verify:ui`, `npm run audit:ui` (0 erreur / 0 avertissement).
  Captures revues : Cotes à 390 px (format des cotes en grille à
  2 colonnes, menu vertical) et Accueil à 1280 px (barre latérale).
  Versions `app.js?v=17`, `style.css?v=20`.
- Déployé : non. Aperçu tunnel actif (serveur local port 3123).

## 2026-12-23 — Retour à la navigation d'avant

- Demande utilisateur : revenir à la navigation telle qu'elle était avant
  la passe « navigation verticale ».
- Changement : suppression complète du bloc CSS « NAVIGATION VERTICALE »
  dans `site/style.css` (barre latérale, menu en colonne, en-tête mobile
  non collant). Le menu des onglets redevient la barre horizontale en
  haut, comme avant. La passe lisibilité et le style « stade » restent.
  Aucune logique ni donnée modifiée. Versions `app.js?v=18`,
  `style.css?v=21`.
- Vérifications : `npm run build`, `npm run lint`, `npm test` (298/298),
  `npm run verify:ui`, `npm run audit:ui` (0 erreur / 0 avertissement).
- Déployé : non. Aperçu tunnel actif (serveur local port 3123).

## 2026-12-24 — Onglet Cotes : aération, format en dialogue, chargement allégé

- Demandes utilisateur : onglet Cotes trop collé ; le format des cotes
  devient un bouton qui ouvre un dialogue de choix ; impression que les
  données se chargent mal.
- Format des cotes (`site/modules/views.js`, `site/app.js`,
  `site/style.css`) : les 4 boutons `.fcell` sont remplacés par un seul
  bouton `.odds-format-btn` (« Format des cotes · Probabilité % ▾ ») qui
  ouvre un dialogue (`.dialog`, liste verticale des 4 formats). Le choix
  enregistre la préférence, ferme le dialogue et redessine l'écran.
  Nouvelle chaîne traduite en/es/ru. `verify-ui.mjs` mis à jour.
- Aération (`site/style.css`, bloc « ONGLET COTES ») : sections distantes
  de 40 px, titres de section avec filet et 18 px de respiration, notes et
  grilles espacées (16 px), bandeau KPI aéré, lignes `.grow-row` à 18 px
  de padding vertical et 6 px entre lignes, exemples `.mouv-ex` espacés.
  Styles limités à `.cotes-screen` : les autres écrans ne changent pas.
- Chargement : `/api/lab/v2/odds` renvoyait 668 Ko bruts (116 Ko gzip),
  dont 527 Ko de `mouvements_resultat.par_ligue_marche` que l'écran Cotes
  n'utilise pas. Ajout du paramètre `?light=1` (serveur `server.js` et
  `worker/index.js`, clé de cache edge incluse) : la réponse passe à
  22 Ko gzip. `api.odds(light)`, `loadOdds(full)`, `ensureOdds(full)` et
  `state.oddsFull` : l'écran Cotes demande la version légère ; les fiches
  marché / ligue demandent la version complète (vérifié : `/odds?light=1`
  puis `/odds` à l'ouverture d'une fiche). Test de route complété.
  L'ancien lien d'aperçu (localhost.run gratuit, bridé) mettait plus de
  30 s à servir la réponse ; nouveau tunnel Cloudflare rapide (0,1 s).
- Vérifications : `npm run build`, `npm run lint`, `npm test` (298/298),
  `npm run verify:ui`, `npm run audit:ui` (0 erreur / 0 avertissement).
  Captures revues : Cotes mobile plein écran, dialogue de format mobile,
  Cotes 1280 px. Conversions et fermeture du dialogue testées dans le
  navigateur. Versions `app.js?v=19`, `style.css?v=22`.
- Déployé : non. Aperçu tunnel actif (serveur local port 3123).

## 2026-12-24 — Sélecteurs en bouton + dialogue partout, panneaux repliables explicites

- Demande utilisateur : généraliser à toute l'app ce qui a été fait pour
  le format des cotes ; rendre évident qu'on peut dérouler ou enrouler.
- Sélecteurs (3 choix ou plus) transformés en bouton + dialogue, comme
  le format des cotes (`site/modules/views.js`, `site/app.js`) :
  - Explorer : Regrouper par (11 groupes, croisements inclus, avec le
    nombre de groupes), Trier par (5 tris), Échantillon minimum (paliers
    selon le groupe). L'ancien bouton « Plus de regroupements » disparaît.
  - Cotes : Marché des mouvements et résultats (8 marchés), Marché des
    ligues (8 marchés). Variante (2 choix) et Cotes/Calibration (2 choix)
    restent des boutons directs, comme demandé.
  - Profil : Langue (5 choix), Apparence (3 choix).
  - Aides génériques `selectorButtonHtml` / `selectorListDialogHtml` ;
    le bouton format des cotes utilise désormais les mêmes classes
    (`.selector-btn`, `.seg.selector-list`). Nouvelles actions
    `*-dialog` dans `app.js`. Traductions en/es/ru des nouveaux libellés.
- Panneaux repliables plus clairs (`site/app.js` foldLongNotes,
  `site/style.css`) :
  - Notes « Comment lire ces chiffres » : pastille verte à droite
    « Dérouler ▸ » / « Replier ▾ » (inversée à l'ouverture).
  - Filtres Explorer : même pastille « Dérouler ▸ » / « Replier ▾ » à
    côté du résumé, avec le chevron existant.
  - Tous les autres panneaux repliables (`details` : « Voir les N autres
    ligues », légende de signature, détails par semaine, etc.) reçoivent
    un carré chevron volt ▸ / ▾ devant leur résumé.
- `scripts/verify-ui.mjs` adapté (aide `pickOption` pour ouvrir le
  dialogue et choisir) ; nouveaux contrôles sur le dialogue Regrouper
  par (11 groupes), les paliers dédiés, les boutons Apparence/Langue et
  les pastilles Dérouler/Replier.
- Vérifications : `npm run build`, `npm run lint`, `npm test` (298/298),
  `npm run verify:ui`, `npm run audit:ui` (0 erreur / 0 avertissement).
  Captures et essais navigateur : Explorer mobile + dialogue, Explorer
  1280 px, Profil mobile + dialogue Langue, Cotes mobile (pastille note,
  bouton marché des mouvements), panneau repliable « Voir les 8 autres
  ligues ». Passages Langue EN/FR et tri ROI testés sans erreur JS.
  Versions `app.js?v=20`, `style.css?v=23`.
- Déployé : non. Aperçu tunnel actif (serveur local port 3123).

## 2026-12-24 — Commit, push et déploiement du Worker (Cotes + interface)

- Commit `ab96037` sur `fix/observatoire-finitions` (21 fichiers, hors
  dossier `marketing/` laissé non suivi), poussé sur la même branche et
  sur `main` (avance rapide des deux têtes, alignées).
- Contenu : écran Cotes (cotes, calibration, mouvements et résultats,
  lecture D1 normalisée des snapshots), endpoint `/odds?light=1`
  (serveur et Worker, clé de cache edge), retour au style « stade »,
  passe lisibilité, bouton + dialogue pour le format des cotes puis pour
  tous les sélecteurs à 3 choix et plus, panneaux repliables explicites,
  docs et tests (298/298).
- Déploiement : `wrangler deploy -c worker/wrangler.toml` sur le Worker
  `truevalue`, version `cca558be-8f73-40aa-bfff-22a816959f1d`,
  10 assets envoyés (436 Ko / 102 Ko gzip), binding D1 `truevalue-lab`
  seul (pas de migration D1 nécessaire).
- Vérifié après déploiement (https://truevalue.ratdepromo80.workers.dev) :
  `/api/health` 200, `/api/ready` 200 (`storage: d1`, `persistence: ok`),
  accueil 200 avec `style.css?v=23` et `app.js?v=20`, nouveaux marqueurs
  présents dans `style.css`, `app.js` et `modules/views.js`,
  `/api/observatoire/odds?light=1` 200 (16,9 Ko, 8 marchés,
  `par_ligue_marche` vide) et `/odds` complet 200 (47,1 Ko, 86 lignes
  mouvement × ligue). Parcours navigateur sur la prod : Cotes chargé
  (3 boutons sélecteurs), dialogue format (4 choix) et passage en
  décimal, Explorer avec pastille Replier et dialogue Regrouper par
  (11 groupes), aucune erreur JS.
