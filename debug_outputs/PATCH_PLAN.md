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

---

# Plan — textes superposés : colonne ROI qui écrase le libellé (safe-debug, 2026-12-14)

Diagnostic : section « Textes superposés sur certaines pages » de
`debug_outputs/DIAGNOSIS.md`. **Aucune implémentation avant approbation
explicite.** Périmètre : `site/style.css` uniquement (+ régénération
des assets minifiés par `npm run build`, le serveur/la prod servant
`style.min.css`). Aucun changement de markup, de calcul ou de libellé.
Risque faible : correctifs CSS locaux aux lignes touchées ; retour
arrière = revert du commit CSS. Sauvegarde : un commit séparé par lot
sur `main` après approbation (convention des lots précédents) ;
aucun déploiement sans demande séparée.

## Lot 1 — Borner la colonne métrique des `.grow-row` (bug A, prioritaire)

Cause : `.mrow-metric` (`style.css:1037`) en `flex: 0 0 auto` +
`justify-items: end` prend la largeur `max-content` du texte ROI non
wrappé de `bestRoiHtml` (~400 px mesurés) et écrase `.grow` à 0 px
sous ~560 px de ligne.

Correctif CSS minimal :

```css
.mrow-metric { flex: 0 1 auto; min-width: 0; }
.mrow-metric > span { overflow-wrap: anywhere; }
@media (max-width: 760px) {
  .mrow-metric { max-width: 44%; }
  .mrow-metric .badge { white-space: normal; }
}
```

- Au-dessus de 760 px : comportement quasi inchangé (le `flex-basis`
  reste le contenu, mais il peut désormais rétrécir et le texte ROI
  wrappera au lieu de déborder s'il est trop long pour la ligne).
- Sous 760 px : la colonne droite est plafonnée à 44 % de la ligne ;
  le libellé garde ≥56 % et le ROI passe sur 2-3 lignes alignées à
  droite. Le taux (`<b>`, court) reste sur une ligne.
- `.badge { white-space: normal }` sous 760 px couvre les lignes
  Mouvements (`views.js:895,1086`) dont le badge est en `nowrap`
  (`style.css:940`) dans la même colonne.

Sites couverts sans modification de markup : Zone (`views.js:1025`),
Ligue (`:1067`), onglet Ligues des fiches (`:877`), sections liées des
croisements (`linkRow`, `:700`), et par la même occasion les lignes
date/score des matchs (score + badge seuls).

## Lot 2 — Lignes de match : le favori du marché en pleine largeur sous 560 px (bug A2)

Cause : `matchRow` de marché empile trois colonnes rigides
(heure 52 px + métrique score/badge + `mrow-metric-fav`,
`views.js:250`) ; à 320 px la colonne centrale tombe à ~90 px.

Correctif :

```css
@media (max-width: 560px) {
  .mrow { flex-wrap: wrap; }
  .mrow-metric-fav {
    flex: 1 1 100%; display: flex; flex-wrap: wrap;
    align-items: baseline; justify-items: initial;
    gap: 4px 10px; border-top: 1px solid var(--line); padding-top: 8px;
  }
}
```

Le favori du marché (« Favori Buts 1,5 · Over · 70,0 % ») devient une
seconde ligne pleine largeur sous le match, au lieu d'une troisième
colonne écrasée. Au-dessus de 560 px : inchangé.

## Lot 3 — Interligne des titres display (bug B, séparé : touche le design)

Cause : `h1 { line-height: 0.86 }` (`style.css:344`),
`h2 { line-height: 1 }` (`style.css:362`) inférieurs à la boîte
d'encre de la Barlow Condensed italique gras (~1,2 em avec accents).

Correctif proposé :

```css
h1 { line-height: 1; }
h2 { line-height: 1.08; }
```

Effet : les titres multi-lignes (pages config-ligue, config-marche,
marche-ligue, ligue, match) gagnent ~16 % de hauteur et les accents ne
mordent plus la ligne précédente ; les titres sur une ligne sont
visuellement inchangés. À valider à l'œil sur l'Accueil (h1 géant
mono-mot) avant de garder le lot.

## Lot 4 — Préventif dialogues (mineur, risque latent mesuré)

Écart titre/bouton fermer mesuré à 3 px en fr à 390 px (aucune
collision de glyphes aujourd'hui). Réserve permanente :

```css
.dialog h1, .dialog h2, .dialog h3 { padding-right: 52px; }
```

## Exclus explicitement

- Déplacer le ROI « meilleur marché » dans la colonne libellé ou
  changer `bestRoiHtml` (libellés, dénomination « max de 6 ») :
  inutile, le bug est un débordement, pas un contenu.
- Toucher aux lignes Explorer (`.rm`/`.led`), propres aux largeurs
  testées (390/320/1280), ni à l'Accueil (`roiHtml` court).
- Changer les tailles de titres (les `clamp`) : seul l'interligne
  est en cause dans le lot 3.

## Tests et vérification

1. Rejeu de la sonde (`/tmp/opencode/overlap-probe-local.mjs`,
   régénérée au besoin) à 390, 320 et 1280 px, fr + en/es/ru sur
   Zone, Ligue, fiche configuration onglet Ligues, une page croisée
   et une ligne de match de marché : zéro chevauchement de lignes de
   texte, `.grow` ≥ 120 px à 390 px sur la ligne Zone témoin.
2. Garde-fou durable : ajouter à `scripts/verify-ui.mjs` un contrôle
   de non-chevauchement (lignes de texte) sur la page Zone à 390 px —
   le jeu de test actuel y rend des lignes avec ROI non poolé ; à
   défaut, contrôle de largeur `.grow > 0` + `.mrow-metric` ≤ 44 %.
3. Captures de contrôle : Zone, Ligue, config-ligues, ligne de match
   320 px, titre config-ligue (lot 3) — relecture à l'œil.
4. `npm run build` (régénère `style.min.css`), `npm run lint`,
   `npm test`, `npm run verify:ui` ; `npm run audit:ui` si dispo.
5. Prod (après déploiement séparé) : contrôle navigateur abonné —
   non accessible depuis l'environnement anonyme (écran Pro), à
   confirmer par l'utilisateur dans la Mini App.

## Déploiement

Commit/push/déploiement = accord explicite séparé (AGENTS.md).
Lots 1+2+4 = un commit CSS ; lot 3 (titres) = commit séparé après
validation visuelle. Retour arrière : revert du commit CSS +
`npm run build` + redéploiement.

## Mise en œuvre (2026-12-14, approbation utilisateur « oui applique les correctif »)

Les quatre lots sont appliqués dans `site/style.css` (+ `style.min.css`
régénéré), avec un complément découvert à la vérification 320 px :
`.grow` et `.mrow-main` passent en `grid-template-columns:
minmax(0, 1fr)` — sinon leur colonne implicite se dimensionne au
badge d'échantillon (150 px) et déborde encore sur la métrique à
320 px (mesuré : lignes du libellé jusqu'à 225 px pour une boîte de
166 px ; après correctif : ≤164 px, métrique dès 180 px).

Vérifications rejouées : sonde navigateur 390/320 fr (tous écrans) +
inspections ciblées fr/en/es/ru — plus aucun chevauchement de glyphes
sur Zone, Ligue, onglet Ligues, croisements et lignes de match ;
restent uniquement les faux positifs documentés (`<details>` fermé,
contenu derrière les dialogues, rects d'em-box des titres). Titres :
interligne mesuré 13 px → 8 px en rects, glyphes séparés en capture.
`npm run build`, `npm run lint`, `npm test` (200/200) et
`npm run verify:ui` verts. Commit/push/déploiement : en attente d'une
demande explicite séparée.

---

# Plan — alertes en triple pour le même match (safe-debug, 2026-12-14)

Diagnostic : section « Alertes en triple pour le même match » de
`debug_outputs/DIAGNOSIS.md` (simulations B/C/D/E). **Aucune
implémentation avant approbation explicite.** Risque moyen (moteur
d'alertes partagé Worker/Express + budget subrequests) : sauvegarde
recommandée = un commit séparé par lot après approbation, retour =
revert du commit du lot. Aucun déploiement sans demande séparée.
Aucun changement de sémantique produit hors le lot 3 (une fixture =
une alerte, déjà le titre du test existant).

## Lot 1 — Bail d'exclusion entre ticks d'isolats différents (vecteur B)

- `worker/index.js` (chemin tick uniquement) : avant
  `evaluateLabAndSend`, lire une clé horodatée
  `alert_tick_lease` dans les settings ; si elle est fraîche
  (< 120 s) et détenue par un autre tick en vol, renvoyer
  `{ envoyees: 0, raison: 'tick concurrent' }` sans rien envoyer ;
  sinon poser le bail (valeur = échéance) et **flusher immédiatement**
  (1 subrequest). Le bail expire de lui-même si le détenteur meurt.
- `MiniSettings` n'a pas de CAS : lecture + écriture + flush par un
  seul isolat à la fois reste une course théorique à la milliseconde,
  mais les deux ticks démarrent rarement à <1 s d'écart ; le lease
  ramène le risque résiduel à ce cas, et le lot 2 le couvre
  (marques durables avant chaque envoi suivant).
- Express/Render : inchangé (`_exclusive` intra-processus suffit,
  un seul process) — sauf si l'ancien relais survit (lot 5).

## Lot 2 — État `sent` durable après chaque envoi + budget réel (vecteurs B/C)

- `TelegramAlerts` : `recordSuccess` devient
  marque → `_persistTick` → si `calibration.flush` existe, `await`
  du flush (nouvelle surface optionnelle, `MiniSettings.flush()`
  délègue à `blobStore.flush()` en ne flushant que `store-meta.json`
  dirty — déjà le comportement par fichier). Express :
  `CalibrationStore.setSetting` persiste déjà de façon synchrone,
  `flush` absent = comportement actuel inchangé.
- Budget : compter les fetches réels de `_deliver` (les retries
  internes consomment le budget `maxAttempts` dès le premier essai)
  et abaisser `ALERT_MAX_ATTEMPTS_PER_TICK` de 25 à **10** dans le
  Worker. Pire cas recalculé : hydratation 3 + collecte ~13 +
  résultats 1 + bail 1 + envois 10 (+10 retries) + flushs par envoi
  ≤10 + flush final ≤3 ≈ **51**… serré : la marge vient de flushs
  par envoi qui rendent le flush final quasi nul (dernier envoi déjà
  durable) et du fait que collecte et alertes ne saturent pas
  ensemble en nominal (~20 subrequests mesurés en doc). À valider
  par le compteur du tick (`stockage.saved` + logs) après déploiement ;
  ajuster le plafond à 8 si le budget mord encore. Le solde non
  envoyé repart au tick suivant (déjà le contrat du test budget).
- Effet : une invocation tuée après un envoi ne peut plus perdre que
  les envois postérieurs au dernier flush… en fait aucun : chaque
  envoi est durable avant le suivant. Doublon résiduel : échec du
  flush lui-même → le retry interne Telegram peut renvoyer un
  message déjà parti (fenêtre de secondes, bornée par le retry 429
  existant) — accepté, documenté.

## Lot 3 — Déduplication par jour du match, pas jour d'envoi (vecteur D)

- `sent` devient `{ [jourDuMatch]: { clé: true } }` où le jour du
  match est celui déjà présent dans `signalKey` (tranche
  `obs.date`). `_persistTick` fusionne **tous** les buckets touchés
  (union par bucket) au lieu du seul bucket du jour courant ;
  `_prune` conserve les buckets ≥ veille (les matchs futurs restent
  donc marqués jusqu'à leur jour + 1, puis l'observation n'est plus
  éligible de toute façon).
- Sémantique : une fixture = une alerte par abonné, même si la
  capture chevauche minuit. C'est le titre du test existant
  (`telegramAlerts.test.js:53` « une fois par fixture ») — le code
  actuel (« une fois par jour », en-tête du module) divergeait.
  Impact produit assumé et à confirmer : plus de ré-alerte le
  lendemain pour un match capturé la veille au soir.

## Lot 4 — Déduplication intra-tick des observations (vecteur E, ceinture)

- Dans `_evaluateLab`, avant la boucle d'envoi : dédupliquer les
  candidates par identité normalisée
  `fixtureId | instantDeDate | home | away` (date parsée en instant
  ISO quand c'est possible, sinon tranche du jour ; noms trim/casse
  conservée). Premier exemplaire gagne. Aucun effet sur les matchs
  distincts.
- Test : les trois enregistrements de la simulation E (formats de
  date différents, pire cas) → 1 envoi.

## Lot 5 — Opérationnel (utilisateur, hors code)

- Console Cloudflare : vérifier que le worker `truevalue-cron`
  (ancien relais 10 min → Render, `cloudflare/wrangler.toml`) n'existe
  plus ou est désactivé ; idem tout ping externe vers
  `/api/cron/sync` (le cron natif 1/min suffit).
- Si le relais existe encore : le supprimer **avant** déploiement des
  lots 1-2 (sinon le Render continuerait de ticker en parallèle).

## Tests et vérification (par lot, puis finale)

1. `test/telegramAlerts.test.js` : rejeu des simulations B (deux
   instances, magasins séparés synchronisés au flush — le bail du
   lot 1 est testé au niveau Worker via `createWorkerApp` +
   `scheduled`), C (flush espion : chaque envoi suivi d'un flush,
   état relu par une instance neuve → 0 doublon), D (minuit Paris →
   1 seule alerte), E (doublons de dates → 1 envoi).
2. `test/alertsE2E.test.js` inchangé vert (nominal préservé).
3. `npm run build`, `npm run lint`, `npm test`, `npm run verify:ui`.
4. Après déploiement séparé : contrôle utilisateur (ses suivis,
   réception unique par match) + lecture des logs de tick Worker
   (budget subrequests, `alertes.envoyees`).

## Révision après réponses utilisateur (2026-12-14)

Rythme observé (2 alertes à ~2 min, 3e >1 h plus tard), un seul
périmètre suivi concerné, autres matchs jamais arrivés. Le plan
ci-dessus est ajusté :

- **Lot 1 (bail)** : inchangé, couvre le couple à 2 min (vecteur B).
- **Lot 2 (flush par envoi)** : inchangé, couvre C. **Ajout** :
  traiter l'écrasement inter-isolats de `store-meta.json` — au
  moment du flush final du tick, relire la ligne Supabase courante
  et fusionner l'état d'alertes (union des buckets `sent`,
  max des `daily`, union des différés par abonné, `lastSent` le plus
  récent) avant d'écrire ; les autres clés de réglages restent
  last-writer. Sans cette fusion, un isolat périmé peut toujours
  effacer des marques fraîches (3e copie à >1 h). Implémentation
  bornée au chemin Worker (`SupabaseBlobStore.flush` sur
  `store-meta.json` ou fusion dans `handleCollectTickInternal`
  juste avant `flush()`), testée par simulation de deux isolats.
- **Lot 3 (jour du match)** : inchangé ; tranchera si la 3e copie
  était le passage de minuit (heure des alertes non précisée).
- **Lot 4 (déduplication intra-tick)** : déprioritisé (les copies
  sont espacées de 2 min, pas dans le même tick) mais conservé en
  ceinture, coût quasi nul.
- **Lot 5 (ancien relais)** : l'utilisateur ignore si
  `truevalue-cron` existe encore. Mode d'emploi : console Cloudflare
  → Workers & Pages → chercher `truevalue-cron` ; s'il existe,
  le supprimer (ou désactiver son cron) — la doc de migration
  l'exigeait déjà. Même contrôle pour tout service externe (cron-job
  ou équivalent) qui pingerait `/api/cron/sync`.
- **Nouveau lot 6 — couverture des matchs à venir suivis (décision
  produit requise)** : le tick d'alerte ne voit que la tranche du
  jour traité, jamais les dates futures
  (`worker/collect.js:423,496-500`), et l'éligibilité exige une
  première capture < 6 h (`telegramAlerts.js:444`). Proposition :
  charger pour les alertes les fichiers-jours d'aujourd'hui à +7
  jours présents dans `dayIndex` (borné, quelques subrequests),
  et dispenser les périmètres suivis de la fenêtre de fraîcheur
  (le mode général la garde) : un match à venir dans un périmètre
  suivi, non encore alerté, part au tick suivant — y compris les
  matchs déjà en base au moment de la configuration du suivi
  (plafond quotidien inchangé comme garde-fou). Alternative
  minimaliste si le volume inquiète : fraîcheur mesurée depuis
  `max(firstCapturedAt, mise à jour des règles de l'abonné)`, ce qui
  exige de stocker un horodatage de synchro des suivis (absent
  aujourd'hui). Le lot 6 change la sémantique « nouveauté » en
  « à venir dans mes suivis » : approbation explicite séparée,
  lot committé à part.

## Mise en œuvre (2026-12-14, approbation « tu as mon feu vert » + « oui » lot 6)

Vérification préalable du lot 5 par API Cloudflare (lecture seule,
jeton du `.env`, jamais affiché) : le compte ne contient que
`truevalue`, `ondes-bot`, `onde-podcasts` — **`truevalue-cron`
n'existe plus**, rien à supprimer.

Implémenté, par lot :

1. **Bail inter-isolats** dans `TelegramAlerts._evaluateLab`
   (enveloppe autour du corps renommé `_evaluateLabInner`) : clé
   `alert_tick_lease` horodatée (120 s), flush immédiat à la pose,
   libération en `finally` (flush aussi). Un tick qui trouve un bail
   frais rend `{ envoyees: 0, raison: 'tick concurrent (bail)' }`.
2. **Flush durable par envoi** : `recordSuccess` persiste puis
   `await calibration.flush()` quand il existe (`MiniSettings.flush`
   ajouté dans `worker/store.js`) ; `_deliver` prend
   `{ retries: false }` sur le chemin tick (1 subrequest/envoi) ;
   `ALERT_MAX_ATTEMPTS_PER_TICK` 25 → 10.
   **Fusion anti-écrasement** : `mergeAlertsStateBeforeFlush`
   (Worker) relit `store-meta.json` distant et unionne l'état
   d'alertes (sent par bucket, daily max, différés par clé bornés
   aux abonnés distants, abonnements = distant) avant chaque flush
   de tick et dans `flushState`.
3. **Bucket jour du match** : `sent` indexé par
   `obs.date.slice(0,10)` (différés : champ `bucket` porté par
   l'entrée, repli sur la clé pour les anciennes entrées) ;
   `_persistTick` fusionne tous les buckets touchés.
4. **Déduplication intra-tick** des candidates par
   `fixtureId | jour UTC de l'instant | home | away`.
5. **Relais legacy** : vérifié absent (voir ci-dessus).
6. **Couverture** : éligibilité de base sans borne de fraîcheur
   (`{ fresh: false }` dans le tick) ; la fenêtre 6 h ne gate plus
   que le mode général (`_labMatchedFollow(rules, obs, fresh)`),
   `_labEligible` historique inchangé. Le tick Worker charge en plus
   les fichiers-jours aujourd'hui → +7 jours présents dans
   `dayIndex` ; la rotation de collecte (branche cotes) visite
   demain/+2/+3 jours une fois aujourd'hui terminé et le passé
   rattrapé (`worker/collect.js`), pour que ces fichiers existent.

Tests ajoutés (207/207 verts au total) : minuit Paris sans doublon,
suivi alimenté sur match vu >6 h (général muet), doublons intra-tick
à formats de date équivalents, flush par envoi relu par une instance
neuve, bail concurrent sur magasin partagé, fusion anti-écrasement,
rotation des dates futures. `npm run build`, `npm run lint`,
`npm run verify:ui` verts.

Reste hors correctif, assumé : deux ticks démarrant dans la même
seconde avec le même instantané peuvent encore tous deux envoyer
(fenêtre du bail avant son flush) — le flush par envoi borne le
résidu à ce cas rarissime, sans verrou atomique distant. Commit/
push/déploiement : demande explicite séparée (le correctif CSS
précédent est toujours dans le même arbre non commité).

## Exclus explicitement

- Durable Objects, verrous distribués externes, file d'attente :
  disproportionné pour un cron 1/min à un seul utilisateur d'alertes
  actif-type ; le bail + flush par envoi couvrent le risque mesuré.
- Changer la fenêtre de fraîcheur (6 h), le plafond quotidien ou les
  seuils d'intensité : hors symptôme.
- Toucher au webhook, aux commandes bot ou à la synchro Mini App :
  les simulations F/G et l'audit précédent les donnent sains.

---

# Plan — matchs passés affichés « à venir » sans résultat (safe-debug, 2026-12-15)

Diagnostic : section « Matchs déjà passés affichés « à venir » sans
résultat vérifié » de `debug_outputs/DIAGNOSIS.md` (matchs Zlin–Plzen
et Chaves–Porto B du 14/12). **Aucune implémentation avant approbation
explicite.** Risque moyen (sémantique des compteurs persistés +
ordonnancement du tick résultats, parité Worker/Express) : sauvegarde
recommandée = un commit séparé par lot après approbation, retour =
revert du commit du lot. Aucun déploiement sans demande séparée.
Aucun changement de cadence de collecte ni de budget subrequests
(1 appel feed par tick résultats conservé).

## Lot 1 — `up`/`past` définis par l'horaire de coup d'envoi

- Helper partagé `matchPhase(obs, now)` dans `src/observatoire.js`
  (importé par Worker et Express) : `past` si score présent **ou**
  coup d'envoi (`obs.date`, ISO complet) < `now − 3 h` ; `up` sinon.
  La marge de 3 h couvre les matchs en cours dont le score n'est pas
  encore collecté. Dates illisibles → repli sur la règle actuelle
  (score seul), jamais d'invention.
- `worker/collect.js` (`computeDayCounters`) : compteurs `up`/`past`
  via le helper (paramètre `now` injectable pour les tests).
- `worker/index.js` (`slicedMatches` + branche legacy de
  `handleMatches`) et `server.js` (filtre `when`, compteurs à la
  volée) : même prédicat via le helper.
- Client (`normalizeMatch`) : `up` aligné sur la même règle à partir
  de `at` (déjà parsé) — ceinture si un payload ancien traîne.
- **Migration des compteurs existants** : les `dayIndex` persistés
  gardent l'ancienne définition jusqu'à ce que leur jour soit
  réécrit. Recalcul unique gardé par un drapeau meta
  (`dayIndexV2`) : au premier tick/awn après déploiement, recharger
  chaque fichier-jour présent, recalculer ses compteurs avec la
  nouvelle règle, persister (19 jours en prod — un seul passage,
  borné par le tick). Sans ce recalcul, les totaux `up` des routes
  paresseuses divergeraient des listes filtrées.

## Lot 2 — Rotation des résultats anti-famine + appariement inter-jours

- `worker/collect.js` (branche mode jours et legacy) : horodatages
  de tentative par date persistés dans la meta
  (`resultsAttempts: {date: iso}`) ; candidate = date de la fenêtre
  avec `up > 0` (nouvelle définition du lot 1) **la moins récemment
  tentée** (jamais tentée en premier). Une date bloquée ne peut plus
  affamer les autres au-delà d'un tour complet.
- Appariement inter-jours : au tick de la date D, appliquer le
  `resultData` du feed D **aussi à la tranche D−1** (chargée en plus,
  persistée si modifiée) — appariement par `fixtureId` uniquement,
  sans filtre de date pour cette seconde tranche. Couvre le cas
  Chaves (score au feed du 15, observation du 14). Coût : un
  chargement de jour supplémentaire par tick résultats (5 min),
  aucun appel feed en plus.
- Branche legacy (Express/local) : même passe sans filtre de date
  sur la liste complète (le feed reste celui de la date candidate).
- Zlin–Plzen restera sans score (absent des deux feeds) : après le
  lot 1 il s'affiche en « passé non vérifié », ce qui est la vérité
  disponible ; la rotation anti-famine l'essaiera périodiquement
  sans bloquer les autres dates.

## Exclus explicitement

- Inventer ou forcer un score absent des feeds (Zlin) ; supprimer les
  observations sans score (leurs cotes font partie de l'historique).
- Changer la cadence (1 tick résultats / 5 min, 1 appel feed) ou
  élargir la fenêtre de rattrapage au-delà de `LAB_BACKFILL_DAYS`.
- Toucher à la définition de `verified`/`evaluable` (les compteurs de
  qualité restent indexés sur le score, seuls `up`/`past` changent).

## Tests et vérification (par lot, puis finale)

1. Unitaires : `matchPhase` (score présent, coup d'envoi futur,
   passé < 3 h, passé > 3 h sans score, date illisible) ;
   `computeDayCounters` nouvelle définition ; filtres `when` Worker
   (sliced + legacy) et Express.
2. Rotation : deux dates candidates dont l'ancienne est bloquée →
   alternance par plus ancienne tentative ; application inter-jours
   (obs J−1 appariée par le feed J) en mode jours et legacy.
3. Migration : `dayIndex` v1 reclassé une fois (drapeau posé,
   compteurs cohérents avec les listes filtrées ensuite).
4. Rejeu navigateur/API prod (après déploiement séparé) : les deux
   matchs du 14/12 ne sont plus en tête des « à venir » ; Chaves
   affiche 0-1 vérifié ou non selon le feed ; Zlin en « passé »
   sans score ; compteurs d'accueil cohérents avec les listes.
5. `npm run build`, `npm run lint`, `npm test`, `npm run verify:ui`.

## Déploiement

Commit/push/déploiement = accord explicite séparé (AGENTS.md), un
commit par lot. Retour arrière : revert du commit du lot (les
compteurs recalculés du lot 1 sont régénérables dans les deux sens —
le drapeau de migration devra être retiré au revert pour recalculer,
ou accepté tel quel si la définition revert est l'ancienne).

---

# Plan — fichiers-jours du jour/futur jamais persistés (safe-debug, 2026-12-15)

Diagnostic : section « Fichiers-jours du jour et du futur jamais
persistés » de `debug_outputs/DIAGNOSIS.md`. **Aucune implémentation
avant approbation explicite.** Risque moyen (sélection des dates de
collecte + persistance des jours, cœur du Worker) : sauvegarde
recommandée = un commit séparé par lot après approbation, retour =
revert du commit du lot. Aucun changement de cadence (1 micro-lot
cotes/tick, budget subrequests inchangé), aucun déploiement sans
demande séparée.

## Lot 1 — Aujourd'hui fait partie de la rotation cotes

- `worker/collect.js` (sélection de date, branche cotes) : quand
  aucune date passée n'est manquante, alterner aujourd'hui et les
  dates futures au lieu d'exiger `prog[today]` — par exemple :
  aujourd'hui prioritaire tant qu'il n'est pas dans
  `collectedDays`, futur en alternance (un tick sur deux), pour ne
  pas affamer la préparation J+1/J+2.
- Le passage « futur » continue de créer la progression du jour dès
  la veille (comportement actuel conservé).

## Lot 2 — Un passage à vide n'efface ni l'index ni l'existant

- `persistLab` (mode jours) : si la slice retenue est vide alors que
  l'index porte déjà un compteur `n > 0` pour ce jour, **conserver
  l'entrée** (et ne pas réécrire le fichier) au lieu de la supprimer —
  même garde que la migration de compteurs. Suppression réservée
  aux jours réellement vidés par la rétention (`pruneCandidateOf` /
  `applyRetentionToSlice`, inchangés).
- `collectOneDateDays` : un lot à `built = 0` avec une slice existante
  chargée ne doit pas non plus la perdre (le merge actuel conserve
  déjà la slice ; seul le cas « slice chargée vide » perd l'index —
  couvert par la garde ci-dessus).

## Lot 3 — Observabilité du flush

- Ligne « tick terminé » du handler scheduled : inclure
  `stockage.errors` (clés + messages bornés) quand le flush en
  rapporte, pour qu'un échec d'écriture de fichier-jour soit visible
  dans les logs au lieu d'être exactement le silence qui a masqué
  cette anomalie. Aucun changement de comportement.

## Exclus explicitement

- Changer les lots de collecte (6 cotes/tick) ou le throttle
  Flashscore ; forcer une écriture de fichier vide (un jour sans
  aucun match construit reste sans fichier, mais garde son entrée
  d'index à zéro s'il n'en avait pas — comportement actuel).
- Toucher à la migration de compteurs v2 déjà appliquée en prod
  (drapeau posé) : les jours déjà reclassés le restent.

## Tests et vérification (par lot, puis finale)

1. Unitaires : sélection de date (aujourd'hui absent de
   `labProgress` mais pas de `collectedDays` → choisi en alternance
   avec le futur) ; `persistLab` à vide sur jour indexé `n > 0` →
   entrée conservée, aucun `setJson` du fichier ; passage à vide sur
   jour inconnu → comportement actuel (rien).
2. Rejeu prod (après déploiement séparé) : la clé
   `lab-day-<aujourd'hui>.json` apparaît en base au fil des ticks
   cotes non vides ; `when=up` sert les matchs du jour en isolat
   froid (nouvelle sonde navigateur/requête API) ; les logs de tick
   montrent les fichiers sauvegardés et, le cas échéant, leurs erreurs.
3. `npm run build`, `npm run lint`, `npm test`, `npm run verify:ui`.

## Déploiement

Commit/push/déploiement = accord explicite séparé (AGENTS.md), un
commit par lot. Retour arrière : revert du commit du lot (aucune
migration de données ; les fichiers-jours nouvellement persistés
restent valides pour l'ancien code, qui sait les relire).

## Mise en œuvre (2026-12-15, approbation utilisateur « Oui, lots 1+2 »)

- **Lot 1** : helper partagé `matchPhase` (+ `UPCOMING_GRACE_MS`
  3 h) dans `src/observatoire.js` — `past` si score présent ou coup
  d'envoi dépassé de la grâce, `up` sinon ; date seule (sans heure)
  traitée comme fin de journée pour ne pas classer « passé » un match
  du jour même. Appliqué à `computeDayCounters` (paramètre `now`),
  aux filtres `when` et compteurs Worker (paresseux + legacy) et
  Express, au `up` client (`normalizeMatch`, parité sur `kickoff`).
  Les résumés de matchs portent désormais `kickoff` (ISO complet) en
  plus de `date` (inchangée). Migration unique `dayIndexPhaseV2`
  dans `prepareTick` : recalcul des compteurs persistés au premier
  tick après déploiement (drapeau posé aussi par la migration jours).
- **Lot 2** : candidates résultats triées par tentative la moins
  récente (`meta.resultsAttempts`, consignée succès comme erreur,
  égalité → plus récente d'abord) ; branche mode jours : le feed du
  jour candidat est aussi appliqué à la tranche J−1 (chargée en plus,
  persistée via `extraDayWrites` quand elle change) ; branche legacy :
  application sans filtre de date sur la liste complète.
- Tests ajoutés : `matchPhase` (observatoire), compteurs par phase,
  anti-famine et application inter-jours (worker), résumé `kickoff`
  (observatoireRoutes). Vérifications locales : `build`, `lint`,
  **243 tests**, `verify:ui` verts. Commit/push/déploiement : en
  attente d'une demande explicite séparée ; après déploiement,
  contrôle prod attendu : Zlin–Plzen et Chaves–Porto B hors des
  « à venir », Chaves résolu 0-1 dès qu'un tick résultats passe
  (rotation anti-famine), Zlin en « passé non vérifié ».

### Vérification prod et seconds correctifs (2026-12-15, déploiement 3d11c5ce puis 602671e1)

Le premier contrôle après déploiement a attrapé deux défauts du
présent lot, corrigés avant clôture :

1. **Garde inter-jours neutralisée par la migration** : après
   recalcul v2, la veille a `up=0` (tout est « passé » par phase) —
   la condition `up > 0` de l'application inter-jours ne se
   déclenchait plus jamais. La tranche veille est désormais
   examinée dès qu'elle existe dans l'index, sans condition de
   compteur (test ajusté : veille à `up=0`).
2. **Jour courant absent de l'index jamais candidat** : les
   candidates ne venaient que des clés de `dayIndex` ; le jour
   courant pas encore persisté par un tick cotes n'y figure pas,
   donc son feed n'était jamais demandé et sa veille jamais
   appliquée. Les dates de fenêtre absentes de l'index sont
   candidates (l'anti-famine borne le coût des dates vides).
   Garde symétrique dans la migration : une liste vide ne peut plus
   écraser un compteur existant.

Preuve prod après le second déploiement (sonde lecture seule) :
migration v2 observée (14/12 : up=0, past=35), puis **Chaves–Porto B
résolu 0-1** appliqué depuis le feed du 15 au tick résultats de
18:40:41Z (fenêtre de quelques minutes), Zlin–Plzen toujours sans
score (absent des feeds — « passé non vérifié »). Anomalie annexe
toujours ouverte : les fichiers-jours du jour courant et futurs ne
sont pas persistés en base (`lab-day-2026-12-15.json` absente alors
que `dayIndex` porte les compteurs 16→18/12) — préexistante au lot,
à diagnostiquer séparément si les « à venir » du jour manquent à
l'écran en isolat froid.

---

# Plan — données d'accueil qui ne s'actualisent pas (safe-debug, 2026-12-15)

Diagnostic : section « Données de la page d'accueil qui ne s'actualisent
pas » de `debug_outputs/DIAGNOSIS.md`. **Aucune implémentation avant
approbation explicite.** Risque moyen (comportement de recharge client
partagé par tous les écrans + en-têtes de cache des routes analytiques
les plus chaudes) : sauvegarde recommandée = un commit séparé par lot
après approbation, retour = revert du commit du lot. Aucun changement
supposé de calcul statistique, de cadence de collecte ou de budget
subrequests ; aucun déploiement sans demande séparée.

## Lot 1 — Politique de fraîcheur client (cause principale)

- `site/modules/core.js` (`loadObservatoire`) : remplacer le retour
  inconditionnel sur `state.data` par un TTL — servir le cache
  seulement si `Date.now() - state.loadedAt < 60_000` (aligné sur le
  minuteur du tick et le cache edge 60 s des routes légères) ;
  `force=true` inchangé. `state.loadedAt` est déjà posé par
  `ensureData` à chaque chargement réussi.
- `site/app.js` :
  - rappeler `ensureData(false)` (soumis au TTL) à chaque navigation
    vers Accueil/Explorer (le point d'entrée des changements de route
    qui déclenche déjà `loadAlerts`/`loadProInfo`) ;
  - intervalle de 60 s : si `document.visibilityState === 'visible'`
    et aucun chargement en cours, `ensureData(false)` ;
  - écouteur `visibilitychange` : au retour au premier plan,
    `ensureData(false)` (le TTL évite les rafales).
- Effet : session ouverte = données rafraîchies au plus toutes les
  ~60 s sur les routes légères (overview/matchs no-store) ; les
  configurations restent bornées par le cache edge (lot 2). Coût :
  re-parse du payload configurations (~370 Ko brut) au plus 1×/min
  écran visible — à mesurer en navigateur (CPU) ; si le coût mord,
  porter le TTL des routes lourdes à 120 s côté client uniquement
  (le TTL unique reste le paramètre simple).

## Lot 2 — Cache navigateur des routes lourdes (cause secondaire)

Option A (minimale, recommandée) :

- `worker/index.js` (`edgeCachedJson`, `:1475`) : passer
  `Cache-Control: public, max-age=0, s-maxage=${ttl}` — l'edge garde
  son TTL (300 s lourdes / 60 s légères, protection CPU/1102 inchangée),
  le navigateur revalide à chaque fetch. C'est aussi ce que le
  commentaire du code prétendait déjà faire (« s-maxage seulement »).
  Express inchangé (`no-store` partout).

Option B (plus précise, chantier supérieur) :

- Exposer `collected_at` dans le payload overview (Worker + Express,
  parité) et l'ajouter en paramètre de version aux URLs
  configurations/performance côté client : la clé edge change dès
  que la collecte avance, fraîcheur immédiate après chaque tick
  coûteux, cache toujours efficace entre ticks. À ne prendre que si
  l'option A laisse un ressenti de gel > 60 s sur les compteurs.

## Lot 3 — Résultats du jour d'abord (optionnel, décision produit)

- `worker/collect.js:445-448` : trier les candidates résultats par
  date **décroissante** (aujourd'hui d'abord) au lieu de la plus
  ancienne : les scores récents se reflètent en quelques minutes,
  les anciens jours se rattrapent ensuite (même budget : 1 date/5 min).
- Contrepartie : un retard ancien peut persister plus longtemps avant
  d'être résorbé ; les compteurs historiques se stabilisent en fin de
  journée de toute façon (les dates sortent de la fenêtre de 3 j).
  À approuver séparément si le produit préfère la fraîcheur récente
  à l'exhaustivité chronologique.

## Exclus explicitement

- Augmenter la cadence de collecte ou le budget subrequests du tick
  (risque 1102 documenté) ; cache edge supprimé (protection CPU prouvée
  par les 503 d'isolat froid) ; websocket/polling < 60 s
  (disproportionné devant les budgets actuels).
- Toucher aux calculs (taux, ROI, compteurs) : les payloads frais sont
  déjà corrects (sondes prod), seul le transport/le rechargement est en cause.

## Tests et vérification (par lot, puis finale)

1. `test/dataOutcome.test.js` (client) : TTL de `loadObservatoire`
   (cache servi < 60 s, refetch ensuite, `force` toujours refetch) —
   le harnais existant du client convient.
2. `test/worker.test.js` / `test/observatoireRoutes.test.js` :
   en-tête `Cache-Control` des routes lourdes (option A) et, si
   option B, `collected_at` présent + clé de cache versionnée.
3. Rejeu navigateur de la sonde : navigation retour Accueil →
   requêtes de données au-delà du TTL ; attente 65 s écran visible →
   requêtes ; écran masqué → aucune ; clic Actualiser → corps
   configurations rafraîchi après expiration edge (ou immédiatement
   avec l'option B).
4. `npm run build`, `npm run lint`, `npm test`, `npm run verify:ui`,
   `npm run audit:ui` si disponible.

## Déploiement

Commit/push/déploiement = accord explicite séparé (AGENTS.md), un
commit par lot. Retour arrière : revert du commit du lot (client seul
pour le lot 1, une ligne d'en-tête pour le lot 2A). Après déploiement :
contrôle utilisateur (session laissée ouverte, scores du jour qui
apparaissent sans rouvrir la Mini App) + lecture des logs de tick
(budget inchangé).

## Mise en œuvre (2026-12-15, approbation utilisateur « Oui, avec le lot 3 aussi »)

- **Lot 1** : `DATA_TTL_MS = 60_000` dans `site/modules/core.js` —
  `loadObservatoire` sert le cache seulement si frais (< TTL), sinon
  refetch réel (avec `clearMatchesPages()` au refetch, plus seulement
  en forcé). `ensureData(false)` rappelé à chaque navigation vers un
  écran de données (hook `hashchange`, hors admin/introuvable),
  intervalle de contrôle 30 s si onglet visible (TTL effectif 60 s ;
  resserré après la première sonde prod où l'alignement repoussait le
  premier refetch à ~115 s), et `visibilitychange` au retour au
  premier plan (`site/app.js`). Le bouton Actualiser force toujours.
- **Lot 2A** : `Cache-Control: public, max-age=0, s-maxage=<ttl>` dans
  `edgeCachedJson` (Worker uniquement ; Express déjà en `no-store`).
- **Lot 3** : candidates résultats triées décroissantes (aujourd'hui
  d'abord) dans les branches mode jours et legacy de
  `worker/collect.js`, commenté au site.

Tests ajoutés : TTL client (cache frais sans appel, refetch après
expiration, forcé toujours — `test/dataOutcome.test.js`) ; rotation
résultats date la plus récente d'abord (`test/worker.test.js`) ;
en-tête `max-age=0, s-maxage=300` avec stub `caches`
(`test/worker.test.js`). Vérifications locales : `build`, `lint`,
**239 tests**, `verify:ui` verts. Commit/push/déploiement : en attente
d'une demande explicite séparée ; après déploiement, rejouer la sonde
navigateur du diagnostic (navigation + attente 65 s doivent produire
des requêtes, configurations rafraîchi après expiration edge).

### Correctif complémentaire découvert à la vérification prod (2026-12-15)

La première sonde après déploiement (v31e121c1) a montré le refetch
automatique à +115 s, mais la version suivante (intervalle resserré à
30 s) ne refetchait plus : instrumentation par endpoint — l'intervalle
tournait toutes les 30 s sans jamais émettre de requête. Cause :
`ensureData` réécrivait `state.loadedAt = Date.now()` **même quand
`loadObservatoire` avait servi le cache**, repoussant le TTL à chaque
tick (verrouillage permanent, le bug d'origine sous une forme nouvelle).
Correctif : `loadedAt` est posé par `loadObservatoire` uniquement au
terme d'un vrai fetch (fin de fonction), et l'assignation
inconditionnelle d'`ensureData` est supprimée ; test TTL renforcé
(un vrai fetch avance `loadedAt`, un retour cache ne le touche pas).

Preuve après redéploiement (v6ed1c47f, sonde navigateur prod,
timeline depuis le chargement) : batch initial à 0 s, aucun refetch
aux ticks 30/60 s (frais), **refetch complet des 7 requêtes à +90 s**
(âge > TTL), aucun erreur JS. `verify:ui` rejoué vert (55 contrôles).
Commit/push : demande explicite séparée.

---

# Mise en œuvre — fichiers-jours du jour/futur (2026-12-15, approbation lots 1+2+3)

Diagnostic : section « Fichiers-jours du jour et du futur jamais
persistés » de `debug_outputs/DIAGNOSIS.md`. Approbation :
utilisateur, « Oui, lots 1+2+3 ». Sauvegarde : commits séparés par
lot après approbation, retour = revert du commit du lot. Aucun
déploiement sans demande séparée.

- **Lot 1 (sélection)** : branche cotes de `runCollectTick` —
  aujourd'hui entre dans la rotation un tick sur deux tant qu'il
  n'est pas dans `collectedDays` (progression existante toujours
  prioritaire), les dates futures gardent l'autre tick.
- **Lot 2 (garde)** : `persistLab` mode jours — une slice retenue
  vide ne supprime plus l'entrée d'index d'un jour déjà compté
  (`n > 0` conservé, aucun fichier vide écrit) ; suppression
  inchangée pour les jours inconnus et via la rétention.
- **Lot 3 (observabilité)** : la ligne « tick terminé » du handler
  scheduled inclut `stockageErreurs` (5 premières) quand le flush
  rapporte des erreurs.

Tests ajoutés (`test/worker.test.js`) : sélection du jour sans
progression préalable (tick pair → aujourd'hui, impair → futur,
progression existante prioritaire), garde `persistLab` (index
conservé sur passage à vide, inchangé sur jour inconnu).
Vérifications locales : `build`, `lint`, **245 tests**, `verify:ui`
verts. Commit/push/déploiement : en attente d'une demande explicite
séparée ; après déploiement, contrôle prod attendu : la clé
`lab-day-<aujourd'hui>.json` apparaît en base au fil des ticks cotes
non vides et les « à venir » du jour servent en isolat froid.

## Correctif complémentaire persistance (2026-12-15, lot 4)

La vérification prod a révélé la cause racine de l'absence des
fichiers-jours (détail dans `DIAGNOSIS.md`, addendum) :
`dropText()` libérait le texte brut d'un fichier-jour **sale**
(écrit par le tick de collecte, pas encore flushé) pendant le
chargement des alertes, et `flush()` reconstruisait alors un corps
JSON invalide (`value: undefined`) rejeté en PGRST102 à chaque tick.

- `worker/store.js` : `dropText` ne libère plus le texte d'un
  fichier `dirty` (parité `MemoryBlobStore`) ; `flush()` replie sur
  le cache parsé si le texte manque, et journalise le contenu
  absent au lieu d'envoyer un corps invalide.
- Test de régression (`test/worker.test.js`) : `setJson` →
  `dropText` → `flush` produit un corps valide et sauvegarde le
  fichier.
- Preuve prod (Worker `7ddefe1b`) : `lab-day-2026-12-15.json`
  apparue en base au tick de complétion (19:37Z), là où aucun
  fichier du jour n'avait jamais persisté. Commit/push : demande
  explicite séparée.

## Plan proposé — Page admin piégée (429 puis 409 claim) (2026-12-15, en attente d'approbation)

Diagnostic : voir `DIAGNOSIS.md`, section « Page admin ». Deux
lots indépendants, parité Worker + Express requise pour le lot 2,
aucun changement de sémantique d'auth (passcode env/hash, sessions
inchangés).

### Lot 1 — Client fail-safe (cœur du piège)

- `site/app.js` (`ensureAdmin`) : si `authStatus` échoue, ne plus
  poser `admin_configured = false` ; laisser l'état inconnu
  (`adminInfo` non figé) pour que la vue conserve « Se connecter »
  (`configured = info?.admin_configured !== false`) et que le
  prochain passage retente le statut. Ne rendre le statut
  « non-admin » collant (garde l. 664) que lorsqu'il est connu.
- `site/app.js` (`doAdminLogin`) : si l'état « configuré » est
  inconnu, re-interroger `authStatus` avant de choisir
  claim/login ; si un claim répond 409 « déjà configuré », basculer
  l'état à configuré et retenter une fois en login avec le même
  passcode. (Propre : propager `err.status` dans
  `fetchAdminJson`/`fetchJson`, `site/modules/api.js`, pour éviter
  un match sur le texte du message.)
- Test : couverture `verify:ui`/unitaire du scénario « status en
  429 au premier chargement → bouton Se connecter → login accepté »
  (le harnais Playwright couvre déjà le happy path `#/admin`).

### Lot 2 — Limiteur sensible (parité `worker/index.js` + `server.js`)

- Restreindre le bucket sensible aux écritures et aux endpoints
  d'auth à risque, et en exclure les lectures pures
  (`GET /api/auth/status`, lectures observatoire/lab) qui saturent
  le bucket en navigation normale ; conserver la protection
  anti-brute-force sur POST login/claim/telegram et billing.
  Alternative minimale si on ne veut pas exclure les GET :
  relever le plafond sensible (20 → 60/min/IP).
- Arbitrage sécurité à valider : un limiteur dédié login/claim
  plus strict (ex. 10/min/IP) peut accompagner l'exclusion des GET,
  le passcode env étant comparé en SHA-256 constant-time et le
  hash DB en scrypt (déjà coûteux par essai).
- Test : nouveau scénario même-IP au seam Worker HTTP (aujourd'hui
  les tests contournent le limiteur par IP unique par appel,
  `test/promo.test.js:213-215`) : séquence de lectures > 20/min
  sans 429, puis rafale de POST login au-delà du plafond → 429 ;
  parité Express couverte par `test/rateLimit.test.js`.

### Hors plan

- Aucun changement aux secrets, au passcode en base (jamais
  claimé en prod), ni au principe « bootstrap par env » Express.
- Déploiement seulement sur accord explicite séparé (comme les
  lots précédents) ; contournement immédiat décrit dans
  `DIAGNOSIS.md` en attendant.

### Implémentation (2026-12-15, lots 1+2 approuvés par l'utilisateur)

- Lot 1 : `ensureAdmin` ne fige plus `admin_configured=false` sur
  statut illisible (inconnu non collant, retenté à la navigation
  suivante) ; `doAdminLogin` relit le statut si inconnu, retente
  en login après un claim 409 et en claim après un login 403
  (`err.status` propagé par `fetchAdminJson`/`fetchJson`).
- Lot 2 : bucket sensible restreint aux POST dans le Worker
  (`worker/index.js`) et Express (`server.js`, parité) ; les GET
  de lecture (statut auth, observatoire) ne comptent plus.
- Tests : séquences même-IP au seam Worker HTTP et Express
  (25 lectures sans 429, 21e POST login → 429) ; scénario
  `verify:ui` « statut 429 au chargement → Se connecter → login
  abouti ». Vérifications : build, lint, **248 tests**, verify:ui
  verts. Déployé sur accord explicite (« push et déploie ») :
  Worker `b1ddcaf3`, preuve prod = 25 lectures statut même IP en
  200 puis login admin 200 ; commit/push dans la même demande.

## Plan proposé — Saisie promo effacée par les re-rendus (2026-12-15, en attente d'approbation)

Diagnostic : voir `DIAGNOSIS.md`, section « Création de code promo
(jours gratuits) ». Correctif client uniquement (le backend
free_days est sain) ; aucun changement serveur nécessaire.

### Lot 1 — Exclure `#/admin` des revalidations d'arrière-plan + brouillon promo persisté (recommandé)

- `site/app.js` : l'intervalle 30 s et le handler
  `visibilitychange` n'appellent plus `ensureData` quand la route
  est `admin` (et `introuvable`), alignés sur le handler
  `hashchange` (`:1385`) qui exclut déjà ces routes. La fraîcheur
  des données d'accueil est inchangée ; la page admin n'a pas
  besoin des données observatoire.
- `site/app.js` + `site/modules/views.js` +
  `site/modules/state.js` : brouillon promo dans l'état
  (`adminPromoDraft` : code/type/valeur/plafond/expiration),
  mis à jour par les événements délégués `input`/`change` des
  champs `promo-admin-*`, relu dans le HTML de `adminPromoHtml`
  (valeurs et option `selected`). Le brouillon est conservé sur
  les re-rendus d'action (busy, erreur de création, rafraîchissement
  des listes) et effacé seulement après une création réussie.
- Test `verify:ui` : saisie free_days complète → `visibilitychange`
  → valeurs intactes ; clic Créer → code dans la liste ; second
  envoi du même code (erreur 409) → brouillon toujours présent.

### Lot 2 — Optionnel : restaurer le focus des champs après re-rendu

- Étendre la capture de focus de `renderPage` (`site/app.js:503`)
  aux inputs/selects identifiés par `id`, pour ne plus perdre le
  curseur lors d'un re-rendu résiduel (arrivée sur la page,
  `loadProInfo`…). Plus invasif ; utile seulement si le lot 1
  laisse des cas visibles.

### Hors plan

- `ensureData` continue de rendre sur retour cache pour les
  écrans de données (comportement fraîcheur inchangé) ; pas de
  transformation du formulaire en `<form>` (le bouton
  `type="button"` actuel est correct).
- Déploiement seulement sur accord explicite séparé ; contournement
  immédiat dans `DIAGNOSIS.md` en attendant.

### Implémentation (2026-12-15, lot 1 approuvé par l'utilisateur)

- `site/app.js` : intervalle 30 s et `visibilitychange`
  n'appellent plus `ensureData` sur les routes `admin` /
  `introuvable` (aligné sur `hashchange`) ; brouillon promo
  photographié sur `input`/`change` des champs `promo-admin-*`
  (`captureAdminPromoDraft`), resynchronisé au clic Créer,
  conservé en cas d'échec, effacé après création réussie.
- `site/modules/views.js` + `state.js` : `adminPromoDraft`
  relu dans le formulaire promo (valeurs + `selected`).
- Test `verify:ui` : saisie free_days → `visibilitychange` →
  valeurs intactes ; création → code « 7 jours offerts » dans la
  liste ; doublon 409 → brouillon toujours dans le champ code.
  Vérifications : build, lint, **248 tests**, verify:ui verts.
  Déployé sur accord explicite (« déploie ») : Worker `4d136deb`,
  preuve prod = asset `app.min.js` servi avec `adminPromoDraft`
  et statut 200. Commit/push : en attente de demande explicite.

### Implémentation lot 2 (2026-12-15, approuvé par « oui » de l'utilisateur)

- `site/app.js` (`renderPage`) : capture de focus étendue aux
  champs `INPUT`/`SELECT`/`TEXTAREA` identifiés par `id` —
  restauration par `getElementById` après re-rendu en place, avec
  la sélection (début/fin) restaurée quand le champ la supporte.
  La branche `[data-action]` existante garde la priorité.
- Test `verify:ui` : clic Créer déclenché sans déplacer le focus
  depuis le champ code → après les re-rendus busy/finally, le
  focus est toujours sur `#promo-admin-code`, code créé dans la
  liste. Build, lint, **248 tests**, verify:ui verts.
  Déployé sur accord explicite (« règle proprement… teste…
  déploie », utilisateur partant dormir) : Worker `ee7d1b4d`,
  preuve prod = asset `app.min.js` avec `adminPromoDraft` et
  `selectionStart`, statut 200 ; audit:ui 0 erreur. Commit/push :
  en attente de demande explicite.

## Correctif verrouillage Pro (2026-12-16, lots 1+2 approuvés, implémenté en attente de déploiement)

Diagnostic : voir `DIAGNOSIS.md`, section « Verrouillage Pro dans
Telegram ». Client uniquement.

- Lot 1 : garde d'époque dans `loadProInfo` (`site/app.js`) —
  `state._proEpoch` incrémenté à chaque appel ; une lecture
  supplantée n'écrit plus `state.proInfo` et ne touche plus
  `_proLoading`.
- Lot 2 : `applyRouteState` relit le statut quand l'état connu
  est non-Pro/non-admin (récupération à la navigation suivante).
- Test `verify:ui` : statut intercepté (1re réponse non
  authentifiée retardée de 2 s, réponses suivantes owner) →
  écran verrouillé, puis navigation → statut relu → déverrouillé.
  Build, lint, **248 tests**, verify:ui, audit:ui (0/0) verts.
- Hors lot (séparé) : perte d'écriture multi-isolat sur
  `store-meta.json` observée sur l'échange de test FREE1
  (abonnement de test et `promo_redemptions` disparus de la
  base, owner et codes intacts) — diagnostic/correctif dédié à
  planifier (relecture + merge avant flush), non déployé ici.
- Déploiement/commit : accords explicites séparés requis.

### Correctif verrouillage déployé (2026-12-16)

Sur « oui corrige » (safe-debug) de l'utilisateur : Worker
`b5f84e00` déployé, preuve prod = asset `app.min.js` contenant
`_proEpoch` et statut 200. Le commit/push des lots en attente
(promo 1+2, verrouillage) reste à demander explicitement.

## Plan proposé — Merge au flush pour `store-meta.json` (2026-12-16, en attente d'approbation)

Diagnostic : voir `DIAGNOSIS.md`, section « Perte d'écriture
`store-meta.json` multi-isolat ». Worker uniquement
(`worker/store.js`) ; l'interface `MiniSettings`/
CalibrationStore et le service promo restent inchangés, Express
(processus unique, mémoire cohérente) n'est pas concerné.

### Lot 1 — Surcharges suivies + merge avant écriture (recommandé)

- `MiniSettings` suit les surcharges depuis le dernier
  chargement/flush réussi : clés `settings` touchées
  (`setSetting`, `claimSettingOnce`), utilisateurs
  `subscriptions` touchés (`upsertSubscription`), noms
  `source_heartbeats` touchés (`recordSourceHeartbeats`).
- Au flush de `store-meta.json` : relecture de la ligne distante,
  application des seules surcharges locales sur la copie
  fraîche, écriture du résultat, cache local réaligné sur le
  résultat fusionné, surcharges effacées. Même sémantique dans
  `MemoryBlobStore` pour les tests.
- Test au seam magasin (deux paires `SupabaseBlobStore` +
  `MiniSettings` sur un faux distant partagé, simulant deux
  isolats) : A écrit abonnement + redemption et flushe ; B,
  chargé avant, écrit une clé sans rapport et flushe ; la base
  finale contient les deux écritures. Plus test de conflit même
  clé (dernier flush gagne pour cette clé).
- Vérifications : build, lint, suite complète, verify:ui ;
  déploiement séparé sur accord explicite.

#### Implémentation lot 1 (2026-12-16, approuvé par l'utilisateur)

- `worker/store.js` : `MiniSettings` suit les surcharges
  (`_dirtySettingKeys`, `_dirtySubscriptionIds`,
  `_dirtyHeartbeatNames`) dans `setSetting`/`claimSettingOnce`/
  `upsertSubscription`/`recordSourceHeartbeats` ;
  `SupabaseBlobStore.mergeFlush` relit la ligne distante,
  applique les surcharges sur la copie fraîche (`_mergeOverlay`,
  heartbeats en section entière) et réécrit ; échec de merge =
  aucune réécriture locale du fichier (les autres fichiers
  flushent normalement, store-meta reste sale pour retry).
  Même sémantique dans `MemoryBlobStore`.
- `worker/index.js` : tous les flushs passent par
  `settings.flush()` (merge-aware) — `flushState`, ticks et
  migrations — au lieu de `blobStore.flush()` direct.
- Test deux isolats simulés (`test/worker.test.js`, faux distant
  partagé) : écritures du pair conservées après flush d'un
  isolat chargé avant, conflit même clé = dernier flush.
  Build, lint, **249 tests**, verify:ui verts.
  Déployé sur accord explicite (« oui déploie ») : Worker
  `21c7b609`. Preuve prod : après déploiement, l'abonnement et la
  redemption FREE1 du compte de diagnostic sont restés présents
  en base sur 190 s d'observation (plusieurs ticks cron) et la
  validation répond « déjà utilisé » — aucune disparition.
  Commit/push : demande explicite séparée requise.

### Lot 2 — Structurel (plus tard, hors périmètre immédiat)

- Remplacer le blob unique par des lignes par clé
  (réglages/abonnements) en migration Supabase : supprime la
  classe de problème, mais migration et parité Express plus
  lourdes. `lab-meta.json` (même famille fichier-entier) peut
  être traité dans le même chantier ultérieur.

## Plan proposé — Matchs passes sans resultat : éligibilité sur `scorelessPast` (2026-12-16, en attente d'approbation)

Diagnostic : voir `DIAGNOSIS.md`, section « Matchs passes sans
resultat enregistre ». Preuve source : les 31 fixtures uniques
du 13/12 sans score sont toutes au feed du 13/12 avec score.

### Lot 1 — Compteur `scorelessPast` + éligibilité des candidats résultats (recommandé)

- `worker/collect.js` (`computeDayCounters`) : nouveau compteur
  `scorelessPast` = observations en phase `past` sans score fini
  (`homeScore`/`awayScore` non finis). Rétrocompatible : les
  consommateurs d'index ignorent le champ supplémentaire.
- `runCollectTick` (mode jours, candidats résultats) :
  éligibles les dates de la fenêtre J-`LAB_BACKFILL_DAYS` absentes
  de l'index, avec `up>0`, avec `scorelessPast>0`, ou sans champ
  `scorelessPast` (anciennes entrées, rattrapage auto-résorbant
  à la première réécriture) ; **plus** toute date d'index avec
  `scorelessPast>0` hors fenêtre, tentée seulement si la
  dernière tentative (`resultsAttempts`) date de plus de 6 h
  (borne le coût des reports définitifs type Zlin–Plzen).
  Anti-famine existante inchangée parmi les éligibles.
- Tests : `computeDayCounters` (champ scorelessPast) ; tick
  résultats mode jours avec index `up=0, scorelessPast>0` →
  la date est choisie, les scores du faux feed sont appliqués
  (jour même + inter-jours), compteurs réécrits à
  `scorelessPast=0` ; date hors fenêtre scorelessPast>0
  tentée une fois puis throttlée <6 h.
- Preuve prod après déploiement (accord séparé) : les 31
  fixtures uniques du 13/12 récupèrent leur score en base
  (relecture DB), Zlin reste sans score (source absente).

#### Implémentation lot 1 (2026-12-16, approuvé par l'utilisateur)

- `worker/collect.js` : `computeDayCounters` expose
  `scorelessPast` ; candidats résultats mode jours éligibles sur
  `up>0`, `scorelessPast>0`, absence d'index, ou champ absent
  (rattrapage J-7) en fenêtre, plus toute date à
  `scorelessPast>0` hors fenêtre tentée au plus toutes les 6 h.
- Tests : compteur scorelessPast ; date `up=0` résorbée par le
  tick (scores appliqués, compteur réécrit à 0) ; throttle hors
  fenêtre 6 h des deux côtés. Build, lint, **251 tests**,
  verify:ui verts. Déployé sur accord explicite (« oui déploie ») :
  Worker `51618a27` ; preuve prod par relectures DB toutes les
  ~45 s — tentative 13/12 consignée à 09:57Z puis uniques sans
  score du 13/12 : 31 → 0 (le 14/12 conserve son unique cas
  légitime, Zlin–Plzen absent des feeds). Commit/push : demande
  explicite séparée requise.

### Lot 2 — Optionnel : merge au flush pour `lab-meta.json`

- Même famille que store-meta : appliquer le principe du merge
  (surcharges par clé sur copie relue) à `lab-meta.json` pour
  stabiliser `resultsAttempts`/`labProgress` entre isolats.
  Plus invasif (meta écrite à chaque tick par plusieurs
  chemins) ; à ne lancer que si le lot 1 laisse des rotations
  désordonnées visibles.

## Plan proposé — Erreurs d'exécution Cloudflare (routes lourdes en isolat froid) (2026-12-17, en attente d'approbation)

Diagnostic : voir `DIAGNOSIS.md`, section « Erreurs d'exécution
Cloudflare ». Faits : 23 `exceededResources` le 16/12 entre
12:36–12:37Z (colo AMS, HTTP 503), 0 les autres jours ; cron
impeccable ; routes `configurations`/`performance`/`patterns`
en chargement complet de tous les fichiers-jours.

### Lot 1 — Agrégation en flux par jour pour les routes lourdes (recommandé)

- En mode jours, `configurations`, `performance` et `patterns`
  agrègent jour par jour : charger un fichier-jour, l'agréger
  aux totaux, libérer texte **et** copie parsée
  (`releaseDay` dans le magasin) avant le suivant — sans jamais
  matérialiser toutes les observations en mémoire d'isolat.
  Résultats identiques (mêmes agrégats, cache de réponse
  existant conservé) ; `overview`/`matches` inchangés.
- Test au seam Worker HTTP (mode jours, magasin mémoire
  instrumenté) : après un appel `configurations`, aucune clé
  `lab-day-*` ne reste dans les caches texte/parsé du magasin,
  et les agrégats sont égaux à ceux du chemin historique.

### Lot 2 — Réduction du pic résiduel et de l'amplification

- `ensureObservationsLoaded` : charger/parser/libérer les
  textes jour par jour au lieu de charger toutes les clés
  d'abord (pic réduit pour les appelants complets restants :
  ticks alertes, détails).
- Client : ne pas retenter (ou retenter une seule fois avec
  délai) les GET des routes lourdes après un 503, pour éviter
  les rafales ×3 contre des isolats froids successifs.

### Hors plan

- Changement de plan Cloudflare (limites CPU/mémoire) : non
  requis pour valider le correctif code ; à réévaluer si les
  lots 1+2 ne suffisent pas (les succès actuels atteignent
  déjà ~1 s de CPU sur les grosses requêtes).
- `lab-meta.json` en merge au flush : lot séparé déjà décrit
  ci-dessus (Lot 2 du plan scorelessPast), non inclus ici.

#### Implémentation lots 1+2 (2026-12-17, approuvés par l'utilisateur)

- `worker/index.js` : `lightObservation` (sans snapshots ni
  cotes par bookmaker, médiane pré-calculée) et
  `forEachDayLight` (charger→projeter→consommer→libérer le jour,
  un réessai par jour, erreur taguée `storageError`) ;
  `configurations`/`performance`/`patterns` y sont branchés et
  ajoutés aux routes `skipFullLoad` ; mapping 503 propre dans
  `edgeCachedJson` (y compris sans Cache API) ; éviction des
  promesses rejetées du cache isolate.
- `ensureObservationsLoaded` : chargement entrelacé par lots de
  7 jours (textes libérés au fil du parsing).
- `worker/store.js` : `releaseDay` (Supabase : texte+parsé
  libérés hors fichier sale ; magasin mémoire : no-op).
- `site/modules/api.js` : retries GET lourds réduits à 1 après
  1,2 s (au lieu de 2×300/600 ms).
- Tests : flux configurations libérant les jours (magasin
  distant simulé, rechargement au 2e appel), robustesse
  réessai/503 et concurrence adaptés au flux par jour, parité
  legacy/migré inchangée. Build, lint, **252 tests**,
  verify:ui verts. Déployé sur accord explicite (« oui ») :
  Worker `6f40874b`. Preuve prod : configurations (21 configs,
  97 marges), performance et patterns en 200 avec jeton
  propriétaire, puis analytique 17/12 sans aucun
  `exceededResources` (89 fetch + 351 cron, tous succès,
  ingestion vérifiée après les sondes). Commit/push : demande
  explicite séparée requise.
