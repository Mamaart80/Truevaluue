# Plan de correctif — recréer les croisements Explorer absents (2026-12-13)

> Statut (2026-12-13) : plan approuvé puis implémenté localement, avec les
> adaptations du deuxième volet (données à la demande, cfg-lg ≥5 + volume).
> `build`, `lint`, 177 tests, `verify:ui` et contrôle navigateur passent.
> Commit/push/déploiement en attente d'une demande explicite.

Diagnostic : `debug_outputs/DIAGNOSIS.md`. Périmètre : affichage Explorer
uniquement. **Aucune implémentation avant approbation explicite.**

## Correctif proposé (le plus petit qui recrée la présence d'avant)

### 1. « Combinaisons avancées » ouverte par défaut

`site/modules/views.js`, `explorerControlsHtml` : le `<details
class="exp-advanced">` ne reçoit `open` que si le groupe courant est un
croisement. Le passer en **`open` inconditionnel** : les 7 boutons de
croisement (Config. 3/2 blocs, Par bloc, Zone × Marché, Marché × Ligue,
Config. × Marché, Config. × Ligue) sont visibles dès l'arrivée sur Explorer,
comme avant la refonte v5 (`480cf39`), en gardant le libellé de section et
l'organisation primaire/avancée. Le panneau Explorer reste repliable
globalement (`exp-toggle`), donc aucun coût d'écran permanent imposé.

### 2. Arrivée sur Config. × Ligue : ne pas retomber sur le filtre ≥20 par défaut

Le handler `exp-group` (`site/app.js:745`) et `applyRouteState`
(`site/app.js:94-105`) laissent `expMin` hérité (`'20'` par défaut ou valeur
restaurée des préférences). Or cfg-lg compte au plus 11 joués par cellule
avec les données actuelles : le groupe serait de nouveau vide à l'arrivée.

Comportement proposé, borné à cfg-lg :

- Action `exp-group` vers `cfg-lg` alors que `expMin !== '0'` (et qu'aucun
  `min` n'est en cours de choix) : passer `expMin` à `'0'` (« Tous ») et
  synchroniser l'URL (`syncHashQuery({ group: 'cfg-lg', min: '0' })`),
  comme le fait déjà `exp-min`.
- Lien direct / restauration de route `…?group=cfg-lg` **sans** paramètre
  `min` explicite : même bascule à `'0'` dans `applyRouteState`.
- Un `min` explicite dans l'URL (`?group=cfg-lg&min=20`) ou choisi ensuite
  via les boutons reste respecté tel quel (l'utilisateur peut donc revoir
  le vide ≥20 s'il le demande — ce sera son choix, pas le défaut).

Aucune autre groupe n'est touché : cfg, mk, lg, zone, cfg-mk, mk-lg,
zone-mk, cfg3/2/1 gardent le défaut ≥20 qui leur donne des lignes.

### 3. État vide cfg-lg explicite (si l'utilisateur force ≥20)

Dans `explorerListHtml` (`views.js:998`), l'état vide générique renvoie vers
« Réinitialiser les filtres », qui ramène au groupe Configuration (`app.js:696`)
— déroutant depuis Config. × Ligue. Ajout borné : si le groupe est `cfg-lg`
et `expMin !== '0'`, une phrase précise que le croisement n'a (pour l'instant)
aucune ligne à ce seuil et propose de passer l'échantillon à « Tous »
(bouton `exp-min` valeur `0` existant). Aucun autre groupe touché.

## Exclus explicitement

- Revenir à la grille unique d'avant-v5 (les 11 groupes en primaire) :
  inutile, l'ouverture par défaut du `<details>` recrée la présence sans
  déstructurer la hiérarchie primaire/avancée de la refonte.
- Changer le défaut global `expMin` (≥20 est la règle produit pour les
  groupes principaux) ou la définition de `n` des lignes cfg-lg
  (matchs joués évaluables, cohérent avec les badges du glossaire).
- Tout changement d'API/payload/ données : les 429 lignes cfg-lg sont déjà
  servies (`roi_par_ligue`).

## Tests et vérification

1. `npm run build`, `npm run lint`, `npm test` (aucun test existant ne fige
   le `<details>` fermé — vérifié ; ajouter si possible une assertion
   `verify:ui` : boutons de croisement visibles à l'arrivée, clic
   Config. × Ligue → liste non vide au défaut).
2. Navigateur mobile + desktop sur l'aperçu local : Explorer affiche les
   croisements sans ouvrir de section ; Config. × Ligue atterrit sur des
   lignes (429 groupes annoncés en « Tous » avec les données locales) ;
   `?group=cfg-lg&min=20` reste vide mais explicite (point 3).
3. Contre-vérification des autres groupes au défaut ≥20 inchangée.

## Déploiement (étape séparée, accord explicite distinct)

Client dans `site/` : déploiement = `npm run worker:deploy` après commit,
sur demande explicite séparée (règle `AGENTS.md` : aucun commit/push/déploiement
sans demande). Retour arrière : revert du commit client + redéploiement.
Risque faible : deux adaptations d'état d'UI et un attribut `open`.

---

# Deuxième volet — plan de correctif « ne charger que ce que l'écran lit »

Diagnostic : `debug_outputs/DIAGNOSIS.md` (section du 2026-12-13, deuxième
volet). **Aucune nouvelle modification avant approbation explicite.**
Périmètre : API Observatoire (Worker + serveur Express) et client Explorer.
Aucun changement des calculs statistiques, des seuils ROI (≥10 paris cotés)
ni du seuil global ≥20 des groupes principaux.

## 1. Vue `view=app` (projection serveur, API par défaut inchangée)

Ajouter deux fonctions pures dans `src/observatoire.js` :

- `projectPerformanceForApp(payload)` : garde `ok`, `version`,
  `n_observations`, `par_marche`, `par_ligue`, `par_zone`,
  `par_ligue_et_marche.cells`, `roi_indicatif` et `avertissement` racine.
  Dans chaque entrée : `n`, `hits`, `taux`, `brier`, `favorite`, `recent`,
  `compte1x2` (ligues) et `roi_indicatif` réduit à
  `{staked, profitUnits, roiPct}`. Cellules : `market`, `league`, `n`, `hits`,
  `taux`, `brier`, `favorite`, `roi_indicatif`.
- `projectConfigurationsForApp(payload)` : garde `ok`, `version`,
  `catalogue`, `configurations`, `marges`, `filtres` ; par entrée :
  `code`, `n`, `complete`, `blocsConnus`, `favori_confirmations`, `taux`,
  `joues`, `recent`, `resultats_verifies`, `roi_indicatif` réduit,
  `roi_par_ligue`, `par_ligue_marche`, `intensites`, `six_marches`,
  `couverture_marches`, et `marches` réduit à
  `{n, favorite, taux, brier, roi_indicatif}`.
  Retire `roi_par_marche`, `flags`, `ic95`, `mask`, `marginal`, `statut`,
  `periode` et les champs analytiques de `marches`.

Branchement :

- Worker `worker/index.js` et serveur `server.js` : paramètre `view=app`
  (sinon réponse complète actuelle) ; `view` entre dans la clé de cache
  edge/`cachedLab`.
- Client `site/modules/core.js` : `api.configurations({ minN: 1, view: 'app' })`
  et `api.performance({ view: 'app' })`.

Gain attendu : performance **59 → 15 Ko** transférés ; configurations
**127 → 92 Ko** (marges incluses) ; aucun champ affiché ne disparaît.

## 2. `parts=configurations|marges` + chargement à la demande

- `GET /configurations` accepte `parts` (`all` par défaut). `parts` entre
  dans la clé de cache ; le handler ne construit que la partie demandée
  (les marges ne sont plus calculées au démarrage).
- Client :
  - démarrage : `parts=configurations` (38 Ko gzip au lieu de 127 Ko) ;
  - nouvelle fonction `loadMarges()` dans `core.js` : appelle
    `api.configurations({ minN: 1, parts: 'marges', view: 'app' })`, mappe
    avec le même helper que le chargement initial et fusionne dans
    `state.data` (`margesLoaded`).
  - déclencheurs : groupe Explorer `cfg1/cfg2/cfg3` (clic ou lien direct),
    ouverture du dialogue « Suivre », fiche d'un code marginal (`*`), ou
    suivi existant dont le code n'est pas dans les configurations complètes.
  - pendant le chargement, l'Explorer affiche « Chargement des combinaisons… »
    au lieu de « Aucun résultat » ; une erreur laisse « Réessayer ».
- Aucun autre écran ne paie les 55 Ko de marges.

Gain attendu au démarrage : **216 → ~79 Ko** transférés (configurations 38 +
performance 15 + matchs 24 + divers 2), soit **−63 %** ; +55 Ko uniquement
quand l'utilisateur ouvre réellement un groupe de marges.

## 3. Explorer Config.×Ligue : seuil de départ ≥5 et tri par volume

Le correctif de croisements en attente faisait démarrer cfg-lg sur « Tous »
(404 cellules à 1–2 matchs, triées par taux). Remplacer par :

- `state.expMin = '5'` à l'arrivée sur cfg-lg (bouton ou lien direct), sauf
  `min` explicite dans l'URL ou choix ultérieur de l'utilisateur ;
- `state.expSort = 'n'` à l'arrivée sur cfg-lg (volume d'abord), sauf tri
  explicite ; 25 cellules au lieu de 404, les plus observées en tête ;
- filtre cfg-lg : options `Tous`, `≥ 5`, `≥ 10`, `≥ 20` (pas de ≥100, max
  réel 11) ; les autres groupes gardent `Tous, ≥10, ≥20, ≥100` ;
- note de seuil contextuelle : « ≥20 par défaut ; Config. × Ligue démarre à
  ≥5, un croisement fin » ;
- état vide cfg-lg : conserver l'explication + « Afficher tous les
  échantillons » ;
- notes de bas d'Explorer : remplacer « ROI affiché : meilleur marché de la
  ligne » par la vérité actuelle (meilleur marché coté ≥10, sinon ROI poolé
  du périmètre) et ne plus dire que ≥20 est le défaut universel.

## Exclus explicitement

- Changer la définition de `n`, du taux, du Brier ou du ROI simulé (≥10
  paris cotés) : aucun impact produit.
- Modifier les réponses API par défaut (sans `view=app` / `parts`) : les
  tests et les consommateurs existants gardent le payload complet.
- Supprimer des champs du calcul interne (`marketMetrics`,
  `performanceByMarketAndLeague`) : seule la sérialisation HTTP est projetée.
- Réduire `/matches?limit=500` ou le chargement des 500 matchs : dépendance
  des fiches et de l'Explorer ; à traiter dans un lot séparé avec mesure.
- Changer le seuil global ≥20 des groupes principaux ou le tri par défaut
  des autres groupes.

## Tests et vérification

1. Tests unitaires des deux projections (`test/observatoire.test.js`) :
   champs lus conservés, champs non lus absents, `roi_indicatif` réduit,
   avertissement racine conservé.
2. Tests HTTP (`test/observatoireRoutes.test.js`) : défaut inchangé ;
   `view=app` allégé ; `parts=configurations` → `marges: []` ;
   `parts=marges` → `configurations: []` ; cache keys distinctes.
3. Test client/UI : Explorer cfg1/2/3 charge les marges à la demande et
   affiche des lignes ; dialogue Suivre contient toujours les codes de
   marges ; cfg-lg arrive sur 25 lignes triées par volume.
4. `npm run build`, `npm run lint`, `npm test`, `npm run verify:ui`,
   `npm run audit:ui` si disponible.
5. Contrôle navigateur prod (après déploiement séparé) : mesurer à nouveau
   les octets transférés par écran et vérifier qu'aucune valeur affichée
   n'a disparu (Accueil, Explorer tous groupes, fiches).
6. Mettre à jour `docs/OBSERVATOIRE.md` (paramètres `view`, `parts`) et
   `GLOSSARY.md` si le vocabulaire « marge » / « groupe de blocs » est
   précisé.

## Déploiement

Commit/push/déploiement = accord explicite séparé (AGENTS.md). Le lot touche
Worker + serveur Express + client ; retour arrière = revert du commit et
redéploiement. Risque maîtrisé : projections opt-in, API par défaut
inchangée, chargement des marges déjà couvert par les tests de
l'Explorer.

---

# Plan — correctif système d'alerte Telegram (safe-debug, approuvé en entier)

Diagnostic : section « Audit système d'alerte Telegram » de
`debug_outputs/DIAGNOSIS.md`. Approbation explicite : utilisateur,
« en entier ». Sauvegarde : commit séparé par lot logique sur `main`
(état actuel `d4b6aed` + `8753e04` poussés) ; retour = revert du commit
du lot. Aucun changement de calcul statistique ; aucun déploiement sans
demande séparée.

## Lot 1 — Matching par motif pour les suivis (preuve A)

- `src/telegramAlerts.js` + `site/modules/core.js` : helper de motif
  signature où `*` est le seul joker (le `?` reste exact : bloc non
  observé, sémantique actuelle des configurations complètes conservée).
- `_labFollowsMatch` utilise le motif pour `cfg` ; `followMatches`
  client idem, et `configurationHasMarket` sait lire les marges.
- Tests : suivi marge et marge+ligue reçoivent l'observation conforme ;
  non-conforme toujours filtrée ; config complète inchangée.

## Lot 2 — Réconciliation et synchronisation fiable des suivis (B, H)

- `syncFollows()` sérialisé en file à dernier-état-gagnant (pas de POST
  croisés) ; si le local est vide et le serveur a un périmètre, hydrater
  les suivis locaux depuis `regles.followedObservatoire` au lieu d'écraser.
- Le handler d'enregistrement attend l'accusé serveur avant les toasts
  « alertes actives » ; échec = toast explicite (réessay auto au boot).

## Lot 3 — Toggle non destructeur (C)

- `POST {actif:false}` (Express + Worker) désactive en conservant
  abonnement/règles (`TelegramAlerts.deactivate`) ; `/stop` bot reste
  une suppression immédiate. Le toggle client resynchronise après
  réactivation.

## Lot 4 — Contenu du message (D)

- Favori du marché suivi quand le suivi lu porte un `mk` (sinon 1X2),
  ligne date/heure du match depuis `obs.date`, contexte inchangé par
  ailleurs (code signature, disclaimer, lien bot). Pas de deep-link :
  aucune URL publique configurée (hors périmètre, noté).

## Lot 5 — Heures calmes rattrapées + éligibilité par suivi (E, F)

- File différée persistée : les alertes sautées pour heures calmes sont
  stockées (texte + clé + horodatage) et envoyées au tick suivant hors
  heures calmes, dans le plafond du jour, expiration 24 h.
- La complétude de signature ne gate plus que le mode général (sans
  suivi) ; un suivi ligue/marché/zone reçoit aussi les signatures
  partielles conformes à son périmètre.

## Lot 6 — Échecs Telegram classés, persistance incrémentale (G)

- Désactivation uniquement sur blocage/chat introuvable (403, ou 400
  dont la description Telegram le dit) ; les autres échecs posent un
  `retryAfter` par abonné (5 min) respecté par les ticks suivants.
- Persistance (`sent`/`daily`/`deferred`/`retryAfter`) fusionnée après
  chaque envoi réussi, avec la même fusion anti-écrasement webhook.

## Lot 7 — Observabilité et durcissement (I, J, K, L)

- Bouton « Envoyer un message test » (page Alertes → `POST {test:true}`
  → `sendTestMessage`), dernier envoi exposé par le GET, avertissement
  « aucun suivi = aucune alerte » quand la liste est vide.
- Jour du plafond dans le fuseau des heures calmes (plus d'UTC).
- Webhook : `edited_message` ignoré, `chat.type` privé exigé quand il
  est présent, dédup `update_id` persistée (fenêtre bornée).
- Santé collecte : l'état d'alerte n'est marqué « alerté » qu'après
  envoi réussi (revert par type en cas d'échec), log corrigé (`sent.ok`).

## Tests et vérification (par lot, puis finale)

1. Tests unitaires ciblés par lot dans `test/telegramAlerts.test.js`,
   `test/alertsE2E.test.js`, `test/dataOutcome.test.js` (client),
   `test/collectionHealth.test.js` (revert).
2. `npm run build`, `npm run lint`, `npm test`, `npm run verify:ui`.
3. Rejeu des simulations de l'audit : A/B/E/C/D/J doivent basculer.
4. Commit/push/déploiement = accord explicite séparé.

---

# Plan — traduction complète en/es/ru (safe-debug, approuvé « entièrement »)

Diagnostic : section « Textes mal traduits » de `debug_outputs/DIAGNOSIS.md`.
Approbation : l'utilisateur demande la correction entièrement, langue par langue.

1. **Inventaire navigateur** : capturer le texte visible de chaque écran
   principal (Accueil, Explorer + groupes cfg/cfg-lg/mk-lg/cfg-par-blocs,
   fiches configuration/marge/marché/ligue/zone/match, croisement dédié,
   dialogue Suivre, page Alertes, Profil, glossaire) en en, es, ru sur la
   prod ; extraire les restes français réels (hors noms propres/codes).
2. **Dictionnaires** : ajouter à en/es/ru toutes les clés manquantes
   (chaînes complètes et fragments statiques des phrases dynamiques,
   formes singulier/pluriel), combler les 5 clés es/ru absentes, corriger
   les traductions fausses repérées en relecture des captures.
3. **Vérification langue par langue** : rejouer les captures par langue
   jusqu'à zéro reste français réel ; repasser l'inventaire statique.
4. `npm run build`, `npm run lint`, `npm test`, `npm run verify:ui`
   (+ assertions par langue si le harnais le permet sans alourdir).
5. Commit/push/déploiement seulement sur demande séparée.
