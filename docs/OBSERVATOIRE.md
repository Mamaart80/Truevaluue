# Observatoire des marchés — Flashscore comme source unique

L’Observatoire n'utilise **que Flashscore** (feed des matchs + GraphQL de cotes).
API-Football et TheRundown ne sont plus configurés ni collectés : les variables
`API_FOOTBALL_*` et `THERUNDOWN_*` ont été retirées, la route
`/api/observatoire/collect` reste supprimée et la collecte TheRundown a été remplacée
par `/api/observatoire/collect-flashscore`. L’ancienne fonctionnalité Écarts
(Arbworld/Polymarket/ESPN) a été abandonnée : l’Observatoire est le produit entier.

L'apport par rapport à TheRundown : **le BTTS est enfin disponible**, sur
`FULL_TIME`, en plus du 1X2, du résultat mi-temps et de l'Over/Under 1,5 / 2,5 /
3,5. Les quatre blocs de la signature sont donc renseignés quand le match et les
bookmakers le permettent.

## Modules

| Module | Fichier | Rôle |
|---|---|---|
| Data Hub | `src/flashscore.js` | Feed de la date (`x-fsign`), cotes par match (GraphQL `_hash=oce`), agrégation des bookmakers en une cote par issue, score mi-temps, throttling et disjoncteur anti-ban. |
| Moteur pur | `src/labV2.js` | Retrait de marge (proportionnel / Shin / puissance), favori, drapeau d'équilibre, 72 signatures, profils de buts, variation ouverture→dernière collecte, métriques (n, période, Wilson, Brier, log-loss, calibration, base rate), FDR Benjamini-Hochberg, ROI indicatif. |
| API | `server.js` (`/api/observatoire/*`, alias historique `/api/lab/v2/*`) | Vue générale, configurations filtrables, performance par marché/ligue, convergences, contradictions, mouvements, motifs, comparateur, collecte admin. |
| UI | `site/modules/views/labV2.js` | Onglet « Observatoire » avec 9 vues reliées, recherche locale et fiches détail. |

Le stockage persistant ajoute deux fichiers dans Cloudflare KV :
`lab-observations.json` et `lab-meta.json`, écrits en JSON compact. Chaque
observation porte `source: 'flashscore'` et la méta porte
`collectedFrom: 'flashscore'`. Les valeurs absentes restent `null` /
« échantillon insuffisant » : aucune cote n'est inventée. Le flush KV compare
une empreinte du contenu et n'envoie que les fichiers modifiés depuis
l'hydratation : le quota gratuit de Workers KV (1 000 écritures par jour) ne
part pas en six uploads toutes les 10 minutes.

## Navigation et interactivité

L'UI est un tableau de bord navigable, pas une suite d'écrans isolés :

- les cartes du tableau de bord et les barres de couverture ouvrent directement la vue concernée, avec le filtre de marché appliqué ;
- chaque ligne (configuration, marché, motif, convergence, contradiction, mouvement, comparaison) a une fiche détail en feuille modale avec toutes ses données et des actions contextuelles ;
- un code de signature ou un marché peut être envoyé vers le comparateur, la vue Configurations ou la vue Performance en un clic ;
- la recherche locale filtre la liste affichée sans recharger les données, et les filtres restent actifs pendant la navigation ;
- le comparateur gère une sélection de 6 codes max avec retrait individuel.

Les réponses `/api/observatoire/convergences`, `contradictions` et `movements`
exposent `code` pour permettre ce lien vers la configuration correspondante.

### Vue « Matchs »

`GET /api/observatoire/matches` expose une liste **compacte** des matchs enregistrés :
date, compétition, équipes, score final et score mi-temps (ou `null` tant que le
match n'est pas terminé), favori 1X2, signature, nombre de marchés et statut de
vérification du résultat (`verified` : `true` / `false` / `null`). Les filtres
`date`, `league` et le tri `tri=date-desc|date-asc` sont appliqués côté serveur,
avec `limit`/`offset` bornés. Les observations historiques d'avant la migration
(`source` autre que `flashscore`, signatures partielles) sont masquées par défaut :
`source=all` les réintègre. Aucune valeur absente n'est inventée : un score
inconnu s'affiche « en attente ».

L'onglet « Matchs » réutilise la recherche et la pagination des autres vues ;
la fiche détail s'appuie sur la clé stable `fixtureId|date`, donc elle reste
correcte même avec des filtres actifs.

### Lecture allégée pour l'interface (`view=app`, `parts`)

L'API par défaut reste la référence complète (calibration, intervalles de
confiance, intensités, avertissement ROI détaillé par cellule). L'interface,
elle, n'en lit qu'un sous-ensemble ; deux paramètres opt-in évitent de
télécharger et parser le reste à chaque écran :

- `view=app` sur `/configurations` et `/performance` : projection aux seuls
  champs affichés. Les objets `roi_indicatif` sont réduits à
  `{staked, profitUnits, roiPct}` ; l'avertissement racine est conservé.
  Les valeurs numériques (n, taux, Brier, ROI, effectifs) sont identiques.
- `parts=configurations|marges` sur `/configurations` : ne construit et ne
  sérialise qu'une partie du registre. L'app charge les configurations au
  démarrage et demande les marges (groupes de 1 à 3 blocs connus) seulement
  pour les écrans qui les affichent : Explorer « Par bloc » / « Config. 2/3
  blocs », dialogue « Suivre », fiche d'une configuration marginale ou suivi
  existant sur un code marginal.

`view` et `parts` font partie des clés de cache (Worker et serveur Express) :
une réponse allégée et une réponse complète ne se mélangent jamais. Sans ces
paramètres, le comportement et le payload restent inchangés.

### Explorer Config. × Ligue

Ce croisement est fin : une cellule peut ne contenir qu'un ou deux matchs
joués évaluables. Sans choix explicite dans l'URL, l'écran démarre donc à
**≥ 5 joués**, trié par volume, avec des paliers dédiés (`Tous`, `≥ 5`,
`≥ 10`, `≥ 20`). Un `?min=` ou `?sort=` explicite reste respecté.

### Pages dédiées des marges et des croisements

Chaque périmètre exploré dans l'Explorer a sa propre page, pour que le
contexte de la ligne cliquée ne se perde pas dans la fiche de l'entité
principale :

- **Marge** : `#/marge/<code>` — bandeau « Configuration marginale »,
  nombre de blocs connus et libres, explication des « * » (regroupement
  volontaire, pas une signature partielle), mêmes onglets Marchés / Ligues /
  Matchs / Mouvements. Les anciens liens `#/configuration/<code avec *>`
  sont aiguillés vers cette page.
- **Config. × Ligue** : `#/config-ligue/<configuration>/<ligue>`
- **Config. × Marché** : `#/config-marche/<configuration>/<marché>`
- **Marché × Ligue** : `#/marche-ligue/<marché>/<ligue>`
- **Zone × Marché** : `#/zone-marche/<zone>/<marché>`

Ces fiches affichent les chiffres de la cellule (même ligne que celle
cliquée dans l'Explorer), les liens vers les périmètres parents, le suivi
du périmètre croisé, et les matchs joués du périmètre paginés côté serveur
(mêmes filtres que les suivis combinés). Aucun calcul ni aucune réponse
API ne change : seules les routes clientes sont nouvelles.

## Variables d'environnement

```env
FLASHSCORE_ENABLED=1
FLASHSCORE_GEO=FR
FLASHSCORE_DELAY_MS=1500
FLASHSCORE_FETCH_HALF_TIME=1
LAB_MARGIN_METHOD=proportional
LAB_BALANCED_THRESHOLD_PP=4
LAB_MIN_SIGNATURE_N=100
LAB_MIN_LEAGUE_N=20
LAB_BACKFILL_DAYS=3
LAB_BATCH_SIZE=20
```

Variables facultatives de diagnostic : `FLASHSCORE_FEED_HOST`,
`FLASHSCORE_ODDS_URL`, `FLASHSCORE_FSIGN`, `FLASHSCORE_ODDS_HASH`,
`FLASHSCORE_SUBDIVISION`, `FLASHSCORE_UA`. Ne pas committer ces valeurs : `.env`
reste gitignoré. Aucune clé n'est nécessaire sur Render.

## Flashscore

### Endpoints

| Endpoint | Contenu |
|---|---|
| `GET {FLASHSCORE_FEED_HOST}/f_1_{offset}_3_en_1` | Matchs de la date (`offset` en jours, 0 = aujourd'hui), en-tête `x-fsign`. |
| `GET {FLASHSCORE_FEED_HOST}/df_sui_1_{id}` | Résumé du match ; `AC÷1st Half¬IG÷x¬IH÷y` donne le score à la mi-temps. |
| `GET {FLASHSCORE_ODDS_URL}?_hash=oce&eventId={id}&projectId=2&geoIpCode={pays}&geoIpSubdivisionCode={sub}` | Toutes les cotes de tous les bookmakers du pays. |

Les cinq paramètres du GraphQL sont obligatoires. `geoIpCode=FR` renvoie les
huit opérateurs ANJ (Betclic.fr, Winamax, Unibet.fr, Pmu, Betsson.fr,
Bet365.fr, bwin.fr, NetBet.fr) ; un autre pays (`FLASHSCORE_GEO`) renvoie ses
propres bookmakers, tous agrégés sans filtre. Un `_hash` retiré renvoie `404 Query not
stored` : c'est le point de fragilité principal. Le client redécouvre
automatiquement hash, `x-fsign` et URL des cotes depuis les bundles publics
du site en cas de 404/401/échec réseau (un passage, cooldown 10 min,
persistance en réglages sauf épinglage par l'environnement) ; l'hôte du
feed ne figure pas dans les bundles et reste une valeur de configuration.

### Marchés collectés

| Marché Observatoire | Source Flashscore |
|---|---|
| `1x2` | `HOME_DRAW_AWAY` / `FULL_TIME` |
| `half-time` | `HOME_DRAW_AWAY` / `FIRST_HALF` |
| `btts` | `BOTH_TEAMS_TO_SCORE` / `FULL_TIME` |
| `over-under-1-5` | `OVER_UNDER` / `FULL_TIME`, ligne 1,5 |
| `over-under-2-5` | `OVER_UNDER` / `FULL_TIME`, ligne 2,5 |
| `over-under-3-5` | `OVER_UNDER` / `FULL_TIME`, ligne 3,5 |
| `half-full-time` | `HALF_FULL_TIME` / `FULL_TIME`, 9 issues (issue MT / issue FT) |
| `correct-score` | `CORRECT_SCORE` / `FULL_TIME`, grille 0:0–4:4 (25 issues) |

Un match n'est retenu que si **au moins trois des huit marchés ci-dessus** sont
présents après agrégation : les signatures partielles (blocs manquants notés
`?`) sont stockées et visibles dès qu'un match est enregistré dans la
configuration ; le catalogue complet des 72 signatures reste généré dans le
code, mais seules les catégories avec au moins un match sont affichées
(`/configurations` par défaut `minN=1`). Les matchs sous le seuil sont
comptés dans `ignores` dans le rapport de collecte.

Flashscore publie aussi double chance, draw no bet, handicaps asiatique et
européen et pair/impair. Ces marchés ne sont pas encore stockés :
le moteur de signature n'en consomme aucun, les ajouter serait une extension
du contrat, pas un simple changement de source. `half-full-time` est entré
comme 7e marché le 20/12/2026 et `correct-score` comme 8e le même jour, sans
changer le seuil de 3 marchés requis. Pour le score exact, seule la grille
commune 0:0–4:4 (25 issues) est conservée, exigée complète et active chez
chaque bookmaker retenu ; les scores hors grille proposés par certains books
(5:0, 1:6…) sont ignorés.

### De plusieurs bookmakers à une cote par issue

Le moteur attend une cote par issue. Le Data Hub agrège donc les bookmakers :

- chaque issue porte `odds` (toutes les cotes réelles), `consensusOdds` (la
  médiane) et `oddsByBookmaker` (le détail nominatif) ;
- `buildLabObservation` normalise et enregistre la cote de consensus sur
  `consensusOdds` (le champ historique `closingOdds` porte la même valeur :
  ce n'est pas une cote de clôture réelle) ; la concordance inter-bookmakers
  continue de lire `oddsByBookmaker` ;
- un marché n'est créé que si **toutes** ses issues sont couvertes par au moins
  un bookmaker. Sinon il reste absent, jamais complété artificiellement.

### Score et idempotence

- Le score final vient du feed (`AG`/`AH`, uniquement quand `AB=3`).
- Le score mi-temps exige un appel `df_sui_1_{id}` par match terminé, fait
  seulement si la cote mi-temps existe. Le résumé donne aussi le score de la
  deuxième période : la somme des deux périodes est comparée au score du feed
  (`scoreVerified`). Un échec laisse `homeHt`/`awayHt` à `null` : le bloc
  `half-time` reste alors sans résultat, sans invention.
- **Source unique** : le score Flashscore fait foi pour l'affichage et pour
  toutes les métriques (taux, Brier, log-loss, ROI). Aucun appel à ESPN ou
  SportScore n'est effectué pour l’Observatoire. `results.resultVerified` ne reflète
  que le contrôle interne Flashscore (cohérence feed / somme des périodes) et
  ne conditionne ni l'affichage du résultat ni les performances.
- La collecte est idempotente par `(fixtureId, date)` : relancer la même date
  remplace l'observation, mais **conserve l'historique de ses snapshots**
  (ouverture/dernier relevé de chaque passage) pour la vue Mouvements.
- Un match peut être présent dans deux fichiers-jours voisins (date de coup
d'envoi ≠ jour de collecte). Toutes les lectures dédupliquent donc sur
`fixtureId|date` au niveau global (overview, matchs, configurations,
performance, motifs) : un match ne compte qu'une fois. Quand des doublons
inter-jours existent, les compteurs par jour restent utilisés pour leur jour
mais l'overview et le chemin paresseux de `/matches` repassent par la liste
globale dédupliquée (`dayIndexCrossDayDupes`), pour que le total et les
sous-ensembles soient toujours cohérents (`n ≤ observations`).

### Motifs, Brier et ROI affichés

- Les motifs (configurations ≥100 joués) sont testés contre le reste des
  matchs avec correction FDR des comparaisons multiples. Chaque motif porte
  en plus sa **validation temporelle** : taux de découverte sur les 60 %
  les plus anciens, taux de validation sur les 40 % restants
  (`nDecouverte` / `tauxDecouverte` / `nValidation` / `tauxValidation`).
- L'interface affiche le **Brier multiclasse** quand toutes les issues sont
  portées par les enregistrements, sinon le Brier du favori, sans étiquette
  qualitative (« Haute/Moyenne/Faible ») : les échelles diffèrent selon les
  marchés. Les projections `view=app` conservent ces champs quand ils sont
  calculables (`brier_multiclasse`, `logloss`, `taux_shrink`, `qValue` des
  cellules marché×ligue).
- Les fiches exposent une **série hebdomadaire** de taux (26 dernières
  semaines présentes, `weeklySeriesFromOutcomes`) et les mouvements portent
  leurs points, amplitude, volatilité et renversement éventuel
  (`variationFromSnapshots`). L'écran Cotes décline les cotes par ligue
  pour les 8 marchés (`par_ligue_marche`, sélecteur de marché).
- Le ROI mis en avant est **poolé** sur tous les marchés du périmètre, pas le
  maximum a posteriori d'un seul marché (le détail par marché reste dans
  les fiches). L'accueil trie ses exemples par borne basse d'IC95.

## Débit, rate limit et protection de l'IP

C'est le point le plus sensible : Flashscore n'est pas une API publique.

- **Appels séquentiels** : jamais de parallélisme.
- **Rythme irrégulier** : le délai tiré avant chaque appel vaut entre 0,8× et
  1,5× `FLASHSCORE_DELAY_MS` (1,5 s par défaut), et l'ordre des matchs d'un lot
  est mélangé. Rien ne dessine un intervalle fixe, ni l'ordre du feed.
- **Collecte par lots** : chaque passage ne tente qu'un lot de matchs par date
  (taille tirée entre 0,6× et 1,4× `LAB_BATCH_SIZE`, 20 par défaut). Une
  journée se répartit ainsi sur plusieurs passages de cron, étalée dans la
  journée, au lieu d'un bloc de plusieurs centaines d'appels.
- **Aucun plafond de compétitions ni de matchs** : tous les matchs à venir ou
  terminés du feed sont tentés. Un match à venir coûte 1 appel (cotes), un match
  terminé 2 (cotes + mi-temps). Seuls ceux qui couvrent au moins trois des huit
  marchés Observatoire sont stockés.
- **Durée** : une journée complète peut représenter plusieurs centaines de
  matchs. Découpée en lots d'environ 20 matchs, elle s'étale sur la journée au
  fil des crons (10 min) plutôt que sur un bloc continu de 20 à 40 minutes.
- **429** : respect de `Retry-After`, sinon backoff exponentiel, deux tentatives
  maximum.
- **5xx** : même backoff, deux tentatives.
- **403** : disjoncteur de 30 minutes. Toute collecte est refusée pendant ce
  délai et la date n'est **pas** marquée comme collectée.
- **Cotes toutes en échec** : si tous les matchs d'un lot échouent côté cotes
  (hash retiré, 5xx en série), la journée n'est pas marquée collectée et le lot
  est retenté au même offset au passage suivant, au lieu de figer un trou.
- **Verrou d'exécution** : le cron et la route admin ne peuvent pas lancer deux
  collectes en parallèle.
- **Journal** : `source.calls`, `source.lastStatus`, `source.blockedUntil` sont
  exposés par `/api/observatoire/overview` et par les rapports de collecte.

## Collecte automatique et rattrapage

Le Worker Cloudflare appelle `POST /api/cron/sync` toutes les 10 minutes. Cette
route appelle `runLabCollection()` **avant** le flush KV :

- elle prélève **un lot du jour courant** à chaque passage (matchs à venir comme
  terminés) et, s'il reste un jour passé incomplet, **un lot du plus ancien**
  jour manquant sur la fenêtre `LAB_BACKFILL_DAYS` (3 par défaut, 0–30) ;
- le jour courant n'est jamais marqué comme fait : ses lots s'enchaînent au fil
  des passages, et le curseur revient à zéro une fois la journée parcourue, ce
  qui rafraîchit les cotes des matchs à venir et complète les scores ;
- `labProgress` mémorise l'offset atteint pour chaque date partiellement
  collectée ; une fois la date parcourue en entier, l'offset est oublié et le
  jour courant repart de zéro au passage suivant ;
- `collectedDays` ne reçoit qu'une date **passée et entièrement parcourue** ;
- une collecte interrompue par un 403 ou dont toutes les cotes ont échoué
  n'ajoute pas la date à `collectedDays` : le passage suivant la reprend (après
  le disjoncteur, ou au même offset) ;
- le flush Cloudflare KV qui suit rend les observations persistées immédiatement.

Le garde-fou est basé sur les dates UTC. Une collecte manuelle d'une date passée
la marque terminée si elle a été parcourue en entier et que les cotes ont
répondu ; une collecte manuelle du jour courant ne la retire jamais de la file.

## Déclenchement manuel de la collecte

```bash
# 1. Se connecter comme admin (POST /api/auth/admin/login avec le passcode)
# 2. POST /api/observatoire/collect-flashscore  Authorization: Bearer <token>
#    {"date":"2026-11-29"}
```

La réponse expose `evenements`, `observations`, `ignores`, `cotes_echouees`,
`verification`, `total`, `appels`, `matchs`, `suite`, `termine`, `warnings`,
`blocked` et `stockage`. Un 409 signifie qu'une collecte est déjà en cours, un
503 que `FLASHSCORE_ENABLED=0`, un 400 que la date n'est pas une date calendaire
valide.

Comme le cron, la route ne traite **qu'un lot** (`LAB_BATCH_SIZE`) à partir du
curseur `labProgress` : `suite` donne l'offset suivant et `termine` indique que
la journée est parcourue. Le flush Cloudflare KV est déclenché immédiatement
après la collecte, sinon les données resteraient sur le disque volatile de Render.

## Limites assumées en Phase 1

- L'axe variation est **ouverture → dernier relevé** (les cotes `opening` et
  `value` sont toutes deux stockées), avec un snapshot par passage de collecte.
  Il n'y a pas de trajectoire intraday : Flashscore ne fournit pas
  d'horodatage des mouvements.
- Une seule cote agrégée par issue (médiane) : le détail par bookmaker reste
  disponible dans `oddsByBookmaker` mais n'entre pas dans la cote de consensus.
- Les signatures ne sont affichées avec statistiques qu'au-dessus de
  `LAB_MIN_SIGNATURE_N` (100 par défaut).
- Les cellules marché × ligue sous `LAB_MIN_LEAGUE_N` (20) sont marquées
  « échantillon insuffisant » ; entre 20 et 100, « fiabilité faible ».
- Les comparaisons de ligues utilisent une correction FDR et le nombre de tests
  explorés est affiché.
- Le ROI est indicatif uniquement (pas de cote réellement obtenue). Il utilise
  le consensus médian des bookmakers au moment de la collecte (`consensusOdds`,
  repli `closingOdds` historique) ; à défaut, la cote enregistrée (`recordedOdds`,
  `openingOdds`, puis `rawPct` pour les anciennes observations). La marge des
  bookmakers est incluse : un ROI négatif est l'attente normale.
  Le ROI est affiché dès qu'il est calculable (au moins un pari coté
  `staked`), sans limite d'échantillon depuis le 2026-12-13 — la taille
  de l'échantillon reste lisible via le nombre de matchs joués. Sous 50
  paris cotés, il est neutralisé et marqué « non concluant » ; « Meilleur
  marché » reste le meilleur des 8 marchés testés, jamais un résultat
  concluant à lui seul. Un match couvre jusqu'à huit marchés, donc `staked`
  compte des paris, pas des matchs.
-   Les marchés de buts affichent la direction du favori (« Plus de 2,5 buts » /
  « Moins de 2,5 buts »), y compris dans les meilleurs marchés par ligue et
  les croisements. La clé de marché (`over-under-2-5`) reste stable pour
  les filtres et les suivis.
- **Fraîcheur et période** : `overview.derniere_collecte` date la dernière
  collecte (`collectedAt`), tandis que `overview.periode_jouee` borne les
  statistiques aux matchs joués (score présent, hors conflit). Les dates de
  matchs à venir ne datent plus la collecte ni la « période observée ».
  La tendance « récente 30 j » est ancrée sur la dernière date jouée et
  masquée quand elle couvre déjà tout l'échantillon.
- Une journée complète peut durer 20–40 min : la collecte est assemblée en
  mémoire et persistée à la fin. Un redémarrage du process pendant ce temps perd
  le travail en cours ; la date n'est pas marquée collectée et sera reprise.
- Volume constaté le 29/11/2026 : 950 matchs, lot de 20 en ~40 s et 27 appels,
  6 matchs retenus (les 7 marchés couvrent ~30 % du feed). En JSON compact,
  comptez ~4 Ko par observation, soit ~130 Ko pour une trentaine de matchs
  retenus par jour : la valeur Cloudflare KV de 25 Mio laisse plusieurs mois,
  mais il faudra une vraie base (ou une purge) avant saturation.
- **Source fragile** : requête persistée non documentée (`_hash`), CGU Flashscore
  interdisant l'extraction automatisée. La collecte est donc lente, espacée et
  interruptible ; elle doit rester une brique d'analyse interne, pas un service
  public de redistribution des cotes.

## Tests

`npm test` couvre les moteurs purs (normalisation, 72 signatures, incohérence
des profils, Wilson/FDR/shrinkage, métriques, ROI), le client Flashscore
(parseur de feed, score mi-temps, complétude des huit marchés, agrégation,
collecte sans plafond, 429/403, cote rejetée), les routes et la protection admin.
