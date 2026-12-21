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
