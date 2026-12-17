# Diagnostic — croisements Explorer (Config. × Ligue…) absents de l'app (2026-12-13)

> Statut (2026-12-13) : diagnostic établi avant approbation ; les deux
> correctifs ont depuis été implémentés et vérifiés localement. Voir
> `debug_outputs/PATCH_PLAN.md` et `debug_outputs/status.json`. Rien n'est
> encore commité, poussé ni déployé.

Symptôme (utilisateur) : « le croisement de certains paramètres comme
configuration × ligue ne sont pas présents dans l'app comme avant ».
Consigne : vérifier la présence, corriger l'absence, recréer si absent.
Aucun code modifié avant approbation.

## Présence vérifiée en prod (navigateur, mobile 390px et desktop 1280px)

Les 11 groupes existent dans le code et dans le DOM
(`EXP_GROUPS`, `site/modules/views.js:950-962` ; boutons
`data-action="exp-group"` présents pour chacun). Mais à l'arrivée sur
Explorer, **seuls les 4 groupes primaires sont visibles** (Configuration,
Marché, Ligue, Zone). Les 7 croisements — Config. 3 blocs, Config. 2 blocs,
Par bloc, Zone × Marché, Marché × Ligue, Config. × Marché, **Config. × Ligue**
— sont dans un `<details class="exp-advanced">` **fermé**
(`visible=false` mesuré en Playwright, mobile et desktop) : il faut ouvrir
« Combinaisons avancées » pour les voir, ce qui n'a rien d'évident sur
téléphone.

### « Comme avant » : régression de la refonte v5 (`480cf39`, 2026-12-12)

Avant ce commit, le sélecteur affichait directement les 11 groupes
(`EXP_GROUPS.map(chip…)` dans `480cf39^:site/modules/views.js:728`). La
refonte a introduit `PRIMARY_GROUPS` / `ADVANCED_GROUPS` et relégué les
croisements dans le `<details>` fermé (`480cf39`). C'est exactement le
changement de présence décrit par l'utilisateur.

## Config. × Ligue : en plus, toujours vide au réglage par défaut

Même ouvert et sélectionné, le groupe Config. × Ligue (cfg-lg) affiche
« Aucun résultat pour cette sélection » au filtre par défaut
« ≥ 20 joués » (`state.expMin = '20'`, `state.js:42`), et le handler
`exp-group` (`app.js:745`) ne change pas le filtre en changeant de groupe.

Preuve sur payload prod (`/api/lab/v2/configurations`, simulation exacte de
`buildExplorerRows` groupe `cfg-lg`) :

- 429 lignes configuration×ligue en `min=0` (« Tous ») — les données existent.
- Filtre ≥10 joués : **1 ligne** ; ≥20 joués : **0 ligne** (maximum réel :
  11 matchs joués évaluables par cellule configuration×ligue, 927 observations
  au total). Le groupe est donc structurellement vide au défaut actuel.
- Les autres croisements ont des lignes au défaut ≥20 : Zone×Marché 53,
  Marché×Ligue 28, Config.×Marché 60, Config. 3 blocs 31, Config. 2 blocs 31,
  Par bloc 10 (vérifiés en navigateur prod).

## Catégorie de cause

Interface, pas données : (1) masquage par défaut des croisements dans un
`<details>` fermé depuis la refonte v5, (2) filtre d'échantillon par défaut
(≥20 joués) inadapté au périmètre fin configuration×ligue, appliqué tel quel
à tous les groupes sans exception — alors que Zone/Zone×Marché ont déjà une
exception documentée (comptage en « évaluations », `views.js:1101-1103`).

## Correctif envisagé (voir PATCH_PLAN.md)

Recréer la présence comme avant, sans revert de la refonte v5 : section
« Combinaisons avancées » ouverte par défaut (boutons visibles à l'arrivée),
et arrivée sur Config. × Ligue sans minimum explicite → filtre « Tous »
(les lignes existent ; un minimum choisi ensuite ou par l'URL reste respecté).

---

# Deuxième volet — surcharge de données à l'écran et sur le réseau (2026-12-13)

Symptôme (utilisateur) : « dans certains endroits, on voit se charger beaucoup
trop de données, pas forcément utiles ni cohérentes dans leur contexte ».
Méthode : navigateur Playwright sur la prod (mobile 390×844, chargements
froids, `Network.loadingFinished` via CDP = octets réellement transférés,
en-têtes compris), puis lecture champ par champ de ce que le client consomme
(`grep` sur `site/app.js`, `site/modules/core.js`, `site/modules/views.js`).

## Constat 1 — 216 Ko d'API à chaque écran, quelle que soit la page

Mesures prod (identiques à ~2 Ko près sur Accueil, Explorer, fiche Ligue,
fiche Configuration) :

| requête | transféré | brut |
|---|---:|---:|
| `/configurations?minN=1` | **127 Ko** | 1 624 337 o |
| `/performance` | **59 Ko** | 673 479 o |
| `/matches?limit=500` | **24 Ko** | 216 711 o |
| 2× matches (5 à venir / 5 récents) | 4 Ko | 8 510 o |
| overview + patterns + auth | 2 Ko | — |
| **total** | **216 Ko** | ~2,5 Mo de JSON à parser |

Le même chargement complet part sur l'Accueil (223 nœuds DOM, 3 Ko de texte),
l'Explorer, une fiche Ligue ou une fiche Configuration : il n'est pas adapté
au contexte de l'écran.

### 1a. Les 97 marges (72 % des configurations) ne servent pas à l'Accueil

`/configurations?minN=1` = 19 configurations (452 Ko) + **97 marges
(1 170 460 o)**. Les marges ne sont lues que par :

- Explorer groupes `cfg1/cfg2/cfg3` (`buildExplorerRows`, `core.js:853-864`) ;
- le dialogue « Suivre » (`views.js:171`) ;
- la fiche d'une configuration marginale (`views.js:521`) ;
- le ROI d'un suivi portant un code de marge (`core.js:716`).

L'Accueil, l'Explorer par défaut (`cfg`), les fiches Ligue/Marché/Zone et les
fiches de configuration complète n'en lisent aucune. Elles sont pourtant
téléchargées et parsées à chaque démarrage.

### 1b. `marches` embarque 10 champs analytiques par marché, 5 sont lus

Pour chaque configuration/marge, le client ne lit dans `marches[market]` que
`n`, `favorite`, `taux`, `brier` et `roi_indicatif` (`views.js:545-559`,
`bestMarketRoi`). Le serveur envoie aussi `status`, `periode`, `ic95`,
`taux_shrink`, `brier_favori`, `brier_multiclasse`, `logloss`, `calibration`,
`baseRate`, `intensity` — jamais lus.

- marges : `marches` = 574 472 o (49 % des marges) ;
- configurations : `marches` = 104 769 o (23 %).

Projection mesurée (mêmes données prod, seuls les champs lus) :
**1 624 337 → 962 809 o brut**, soit **161 → 92 Ko gzip** ; et
`parts=configurations` seul = **38 Ko gzip**, `parts=marges` seul = **55 Ko**
(au lieu de 127 Ko transférés pour l'ensemble).

### 1c. `performance` répète 629 fois le même avertissement ROI

Le payload `performance` contient **629 objets `roi_indicatif`**. Chacun
répète l'avertissement complet de 180 caractères, `bases` et `version` :
**113 220 o d'avertissements + 18 609 o de bases + 17 612 o de versions =
149 Ko de métadonnées pour trois nombres lus** (`staked`, `profitUnits`,
`roiPct`, via `roiFrom`). Le même avertissement existe déjà une fois au
niveau racine (`avertissement`).

Les 485 cellules `par_ligue_et_marche` portent en plus des champs jamais lus :
`intensity` 83 693 o, `calibration` 62 155 o, `periode` 18 915 o,
`status` 14 354 o, `ic95` 5 995 o, `brier_multiclasse/brier_favori/logloss/
taux_shrink/qValue/significant/baseRate` ~14 Ko.

Projection mesurée : **673 479 → 131 912 o brut**, soit **59 → 15 Ko gzip**.

### 1d. 500 matchs chargés pour en afficher 10

`/matches?limit=500` (24 Ko transférés, 216 711 o brut) part au démarrage
alors que l'Accueil affiche 5 prochains + 5 récents, déjà servis par deux
requêtes séparées. Les 500 servent de fenêtre locale aux fiches et à
l'Explorer. Champs non lus : `capturedAt` 13 000 o, `source` 7 000 o,
`intensity` 4 193 o. **Non corrigé dans ce lot** (la fenêtre est utilisée par
les fiches) ; candidat à un chargement par route ensuite.

## Constat 2 — Config.×Ligue en « Tous » : 404 cellules à 1–2 matchs en tête

Le correctif de croisements en attente (non déployé) fait démarrer cfg-lg sur
« Tous » et trie par taux. Distribution réelle des 429 cellules prod :

| échantillon évaluable | cellules |
|---|---:|
| 0 | 25 |
| 1 | 204 |
| 2 | 101 |
| 3–4 | 74 |
| ≥ 5 | **25** |
| ≥ 10 | 1 |
| ≥ 20 | **0** |

Résultat : les premières lignes montrent des cellules à 1 match et 100 % de
taux (ex. `1 | Oui | 1 | G3 · BRAZIL: Serie A`, 4 matchs joués mais 100 % sur
la cellule), ce qui n'est ni utile ni cohérent pour décider. Le seuil « Tous »
reste nécessaire pour prouver l'existence du croisement, mais il ne devrait
pas être le tri par défaut.

## Catégorie de cause

- **Transport/contrat** : l'API envoie l'intégralité des analyses (marges,
  métriques de calibration, avertissements répétés) alors que l'app n'en lit
  qu'un sous-ensemble ; le client demande la même chose sur tous les écrans.
- **Affichage** : le défaut « Tous » de cfg-lg, combiné au tri par taux, met
  en avant des cellules à 1 match.

## Correctif proposé (voir PATCH_PLAN.md)

1. Vue `view=app` sur `/configurations` et `/performance` : projection aux
   seuls champs lus, API par défaut inchangée.
2. `parts=configurations|marges` : l'app charge les configurations au
   démarrage et ne demande les marges qu'au moment où un écran les utilise
   (Explorer cfg1/2/3, dialogue Suivre, fiche marginale, suivi marginal).
3. Explorer cfg-lg : seuil de départ ≥5 et tri par volume (25 cellules au
   lieu de 404), « Tous » et le tri par taux restant disponibles.
4. Notes de l'Explorer remises en cohérence (ROI poolé, seuil par groupe).

---

# Audit système d'alerte Telegram (2026-12-13, safe-debug)

Symptôme (utilisateur) : « audit et critique le système d'alerte ».
Méthode : lecture du module `src/telegramAlerts.js`, des routes
`/api/v2/alertes` + webhook (Express `server.js`, Worker `worker/index.js`),
du client (suivis `core.js`, page Alertes `views.js`, handlers `app.js`),
des 25 tests alertes existants (verts), et simulations locales à envoi
simulé (`/tmp/opencode/audit-alerts.mjs`, aucun Telegram réel touché).
Plan entier approuvé par l'utilisateur (« en entier ») après présentation.

## Preuves (numérotées pour le patch plan)

- **A. Suivis marginaux muets.** `_labFollowsMatch` compare le code de
  signature exactement (`telegramAlerts.js:347`) ; une observation n'a
  jamais de `*` dans son code, donc un suivi marge (`* | Oui | * | *`,
  `1 | * | * | *` + ligue) ne matche jamais. Simulation : 0 envoi sur
  observation conforme au motif. Même défaut client : `followMatches`
  (`core.js:717`) exige `m.signature === f.cfg` et
  `configurationHasMarket` ne connaît pas les marges → compteur « à
  venir » du dialogue toujours 0 pour une marge.
- **B. Suivis locaux, écrasement serveur au boot.** Suivis en
  `localStorage` seul (`state.js:31`) ; le GET `/alertes` renvoie
  `regles.followedObservatoire` mais `loadAlerts()` ne l'hydrate jamais ;
  `ensureData` appelle `syncFollows()` qui pousse le périmètre local
  (vide sur un nouvel appareil) en écrasant celui du serveur.
- **C. Toggle off destructeur.** `POST {actif:false}` appelle
  `unsubscribe()` qui supprime l'abonnement (chat + règles + périmètre)
  côté serveur et Worker. Réactivation = défauts :
  `onlyFollowedObservatoire:false` (vérifié par simulation), jusqu'à une
  resynchronisation ultérieure non garantie par le handler de toggle.
- **D. Message hors sujet pour les suivis marché.** Le favori annoncé est
  toujours celui du 1X2 (`telegramAlerts.js:384,400-401`). Simulation :
  suivi BTTS (favori Non 70 %) → message « Favori 1 · 61 % ». Ni date/
  heure du match, ni lien vers la fiche.
- **E. Heures calmes = perte définitive.** Saut pendant les heures
  calmes (`:391`) + fenêtre de fraîcheur 6 h (`:333`) : simulation
  nouveauté 23 h 30, re-contrôle lendemain 8 h → 0 envoi, jamais rattrapé.
- **F. Signature complète exigée avant les suivis.** `_labBaseEligible`
  rejette `signature.complet !== true` (`:327`) avant tout filtre par
  abonné : un suivi ligue/marché/zone seul ne reçoit jamais une
  observation à signature partielle (simulation : 0).
- **G. Échecs Telegram mal classés.** Tout 400 désactive l'abonné
  (`:408`) — simulation « message too long » → `actif:false`. Les 5xx/
  réseau ne sont pas marqués ni espacés : retentés à chaque tick.
  Persistance de l'état « envoyé » uniquement en fin de boucle (`:416`) :
  invocation tuée mi-boucle (Worker) = doublons au tick suivant.
- **H. Synchronisation sans garantie.** `syncFollows()` fire-and-forget,
  `catch(() => null)` (`core.js:666-668`) : pas de sérialisation (deux
  POST peuvent se croiser), pas de retry, et le toast « Vos alertes sont
  actives » (`app.js:965`) est affiché sans attendre l'accusé serveur.
- **I. Sémantique général vs suivis.** Défaut serveur
  `onlyFollowedObservatoire:false` (alertes générales fortes via bot) ;
  la Mini App impose `true` dès le premier boot, même avec zéro suivi →
  silence total alors que la page affiche « Activées ».
- **J. Fuseaux incohérents.** Plafond quotidien indexé par jour UTC
  (`dateKey:124`), heures calmes en `Europe/Paris` fixe pour tous.
- **K. Webhook.** `edited_message` déclenche les commandes (`:468`),
  aucun contrôle `chat.type` (un groupe peut devenir destinataire,
  `:475`), pas de déduplication par `update_id`.
- **L. Alertes admin santé.** L'état « alerté » est persisté **avant**
  l'envoi (`server.js:317`, `worker/index.js:1150`) : un échec d'envoi
  ne sera jamais ré-alerté sur l'épisode. Le log lit `sent.sent`,
  propriété inexistante (le retour est `{ok, status}`) : les succès sont
  loggés « non envoyée ».

## Ce qui est sain (à conserver)

`chat_id` uniquement depuis le bot (409 sinon), secret webhook des deux
côtés, `sanitizeRules` borné, dédup par (abonné, fixture, jour),
plafond quotidien, budget Worker 25 tentatives/tick, `/stop` immédiat
avec fusion qui préserve le webhook pendant un tick, exemption des
suivis `mode:'none'` de la synchronisation.

## Catégorie de cause

Contrat client↔serveur des périmètres suivis (motif jamais appliqué,
état local/serveur non réconcilié, toggle destructeur) + moteur d'envoi
(filtrage avant contexte par abonné, échecs mal classés, pas de
persistance incrémentale). Pas un problème d'auth ni de transport.

---

# Textes mal traduits / restés en français (2026-12-13, safe-debug)

Symptôme (utilisateur) : « il y a encore des textes mal traduits, corrige ça entièrement et vérifie langue par langue ».
Méthode : inventaire statique des chaînes des vues vs les dictionnaires
`site/modules/i18n.js` (en 173 clés, es/ru 168), puis captures navigateur
réelles de chaque écran en en/es/ru sur la prod (textes visibles restants).

## Constat statique initial

- Les dictionnaires ne couvrent qu'une partie des chaînes : sur ~385
  segments de texte candidats extraits des vues, ~296 sont absents des
  trois dictionnaires (dont des fragments dynamiques à nettoyer).
- es et ru n'ont pas 5 clés présentes en anglais (« Meilleurs résultats »,
  « Prochains matchs des meilleurs résultats/périmètres », « Truevalue Pro »,
  « Voir l'abonnement Pro dans Profil »).
- Les lots récents (pages marges/croisements, notes ROI, alertes test,
  digest) ont ajouté des chaînes FR sans entrées de dictionnaire.
- Le mécanisme `translateHtml` remplace des sous-chaînes exactes des
  nœuds texte : les fragments statiques de phrases dynamiques et les
  formes singulier/pluriel de `plur()` doivent être des clés à part entière.

## Catégorie de cause

Traduction progressive assumée dans le code (« une chaîne sans entrée
reste en français ») jamais achevée : les dictionnaires n'ont pas suivi
l'ajout de fonctionnalités. Aucun risque calculatoire ; défaut de
présentation/appareil (hanzi : tout écran en en/es/ru affiche du français).

## Correctif envisagé (voir PATCH_PLAN.md)

Compléter les trois dictionnaires (en/es/ru) pour toutes les chaînes
visibles inventoriées, corriger les 5 clés manquantes es/ru, puis
vérifier écran par écran en navigateur dans chaque langue jusqu'à zéro
reste français réel (hors noms propres, codes, ligues/équipes).

---

# Textes superposés sur certaines pages (2026-12-14, safe-debug)

Symptôme (utilisateur) : « j'ai repéré plusieurs bugs dans la prod ;
premièrement, sur certaines pages il y a des textes qui se superposent ».
Aucune capture jointe. Méthode : sonde navigateur Playwright sur la prod
anonyme (écran Pro, voir plus bas) puis sur l'app locale complète
(paiements désactivés = app débloquée, données de test à noms longs),
détection des chevauchements au niveau des lignes de texte réelles
(`Range.getClientRects`), mesures de colonnes et captures relues à
l'œil. Scripts jetables : `/tmp/opencode/overlap-probe.mjs`,
`/tmp/opencode/overlap-probe-local.mjs`, `/tmp/opencode/inspect-*.mjs` ;
captures dans `/tmp/opencode/overlap-local/` et
`/tmp/opencode/overlap-inspect/`. Aucun code modifié.

Note d'accès : la prod anonyme affiche l'écran « Accès réservé aux
abonnés » (`proLockScreenHtml`, `views.js:425` — verrouillage du lot
Pro) ; la reproduction ci-dessous concerne l'app abonnée, reproduite
en local dans les mêmes conditions de mise en page.

## Bug A (principal, reproduit et photographié) — la colonne « meilleur marché » écrase la colonne libellé sur mobile

Sur les lignes configuration des pages Zone, Ligue, onglet Ligues d'une
fiche configuration et sections liées des croisements, le texte ROI de
droite (« Meilleur marché : Mi-temps +100,0 % (18 paris cotés, max de
6) ») passe **en travers** du libellé gras de gauche. Capture zone
(`/tmp/opencode/overlap-inspect/fr-zone-row.png`) : la ligne fantôme
« Meilleur marché : Mi-temps +100,0 % (18 pari… » se superpose
littéralement à « 2,5 · MOINS DE 3,5 ». Même superposition photographiée
en en, es et ru (`*-zone-row.png`), sur la page Ligue
(`390-fr-ligue.png`) et sur l'onglet Ligues d'une fiche configuration
(`fr-config-ligues-row.png` : « Meilleur marché : … » traverse
« dans la configuration »).

Mesures (viewport 390, ligne Zone, page pleine largeur utile 358 px) :

- `.grow` (libellé) : largeur **0 px** (`clientWidth=0`,
  `scrollWidth=143`) — le libellé déborde de sa colonne ;
- `.mrow-metric` (droite) : **408 px** (383 px en en) — plus large que
  la ligne entière, alors que la ligne fait 358 px.

Mécanisme : `.grow-row` est un flex (`views.js:1025,1067,877,700`) ;
la colonne de droite `.mrow-metric` est `flex: 0 0 auto` en grille
avec `justify-items: end` (`style.css:1037`), donc dimensionnée au
`max-content` de la ligne ROI **non wrappée** émise par
`bestRoiHtml` (`views.js:122-127`, forme non poolée « Meilleur marché :
<label> <ROI> (<n> paris cotés, max de 6) » ≈ 55 caractères ≈ 400 px).
Elle écrase `.grow` (`flex:1; min-width:0`, `style.css:1031`) à 0 px ;
le libellé (pourtant en `overflow-wrap:anywhere`) peint par-dessus la
zone de la colonne droite, et le texte ROI déborde à gauche de sa
colonne — d'où les glyphes superposés. En desktop (1280 px) la place
suffit : rien mesuré. Le seuil de rupture est ≈ 560 px de ligne : tous
les téléphones (Mini App Telegram comprise) sont concernés, mais
**seules les pages dont les lignes portent un ROI « meilleur marché »
non poolé** — d'où « certaines pages » : Accueil et Explorer (ROI court
`roiHtml`, lignes `.rm`) sont propres aux mêmes largeurs.

Sites exacts du motif (tous en `.grow-row` + `.mrow-metric` +
`bestRoiHtml`) :

- Zone, configurations observées/meilleures : `views.js:1025` ;
- Ligue, meilleures configurations : `views.js:1067` ;
- Fiche configuration/marge, onglet Ligues (`configLeaguesHtml`) :
  `views.js:877` ;
- Croisements, sections liées (`linkRow`) : `views.js:698-700` —
  pages config-ligue, config-marche, marche-ligue, zone-marche.

Variante A2 (même famille, ≤360 px) : les lignes de match de marché
portent **deux** colonnes rigides à droite (score+badge **et**
« favori du marché », `matchRow` `views.js:244-250`) ; à 320 px la
colonne centrale est écrasée à ~90 px, les noms d'équipes sont coupés
en pleine syllabe et le badge « CONFIRMÉ » touche la ligne ligue
(capture `fr-match-row-320.png`). À 390 px la sonde ne relève rien sur
ces lignes.

## Bug B (secondaire, reproduit) — titres multi-lignes à interligne 0,86

`h1 { line-height: 0.86 }` (`style.css:344`) et `h2 { line-height: 1 }`
(`style.css:362`) pour la Barlow Condensed italique gras : la boîte
d'encre d'une ligne (~1,2 em avec accents FR/ES) dépasse l'interligne ;
sur les titres longs qui wrappent (config-ligue : 5 lignes à 390 px,
8 à 320 px ; marche-ligue, ligue à nom long, match à équipes longues),
les accents aigus/graves et les descendantes (virgules, Q) de la ligne
du bas mordent dans la ligne du haut — visuellement « collés »,
parfois superposés (clips `390-fr-config-ligue-h1.png`,
`320-fr-config-ligue-h1.png`, `390-fr-ligue-h1.png`). Mesure sonde :
chevauchement interligne h1 = 13 px à 390 px. L'écran anonyme
« Accès réservé aux abonnés » (h1 sur 2 lignes) hérite du même défaut.

## Investigué et écarté (faux positifs de la sonde, captures propres)

- Fiche configuration : les « chevauchements » relevés autour de
  « Couverture (probabilités présentes)… » et « Par intensité… »
  viennent du `<details class="comptages">` **fermé** (`views.js:614`) :
  contenu en `content-visibility:hidden`, rects fantômes mesurés mais
  rien n'est peint (capture `390-fr-configuration.png` propre).
- Étapes Alertes (`<ol>` page Alertes) : capture propre
  (`fr-alertes-ol.png`) ; artefact des rects du bouton inline.
- Bouton fermer des dialogues : sa boîte chevauche celle du titre
  (32×30 px), mais les **lignes de texte** mesurées ne touchent jamais
  le bouton en fr/en/es/ru à 390 et 320 px (écart minimal : 3 px en fr,
  4 px en ru à 390). Risque latent, pas un bug reproduit.
- Bandeau défilant (`.tick`) : défilement voulu, contenu rogné par
  `overflow:hidden` — pas une superposition.
- Note « 18+ · Aucun gain garanti » de l'écran Pro : faux positif
  d'union-rect sur élément inline multi-ligne ; capture propre.

## Catégorie de cause

Présentation CSS uniquement : colonnes flex/grid rigides
dimensionnées au contenu non wrappé (`flex: 0 0 auto` +
`justify-items:end` sur un texte analytique long) sans garde-fou de
largeur ni retour à la ligne contraint, aggravé aux largeurs mobile ;
et interlignes de titres display inférieurs à la boîte d'encre de la
police. Aucun rapport avec les données, les calculs ou l'i18n (les
trois langues reproduisent le bug A à l'identique).

## Correctif envisagé (voir PATCH_PLAN.md)

1. Borner la colonne métrique (largeur max relative + retour à la
   ligne du texte ROI) sous 760 px — CSS seul, aucun markup touché.
2. Lignes de match : passer la colonne « favori du marché » en pleine
   largeur sous la ligne principale sous 560 px.
3. Titres : `h1` line-height 0,86 → 1,0 (et `h2` 1 → 1,08), lot
   séparé car visible en design.
4. Préventif dialogues : réserve à droite des titres de dialogue
   (écart mesuré de 3 px seulement).

---

# Alertes en triple pour le même match (2026-12-14, safe-debug)

Symptôme (utilisateur) : « j'ai configuré des alertes et il y a eu
3 matchs à venir mais le système m'a envoyé 3 alertes tous le même
match au lieu de 3 différents ». Aucune heure de réception ni
configuration de suivis fournie pour l'instant. Méthode : lecture du
moteur (`src/telegramAlerts.js`), des ticks Worker/Express et des
magasins ; simulations locales à envoi simulé modélisant le Worker
(`/tmp/opencode/sim-alert-doublons.mjs`, aucun Telegram réel touché).
Aucun code modifié. Le correctif CSS précédent (textes superposés)
est toujours en attente de commit/déploiement explicite.

## Comment la déduplication est censée marcher

Clé d'envoi `userId|observatoire::<fixtureId>::<jour du match>`
(`telegramAlerts.js:584,591`), marquée `sent[jour d'envoi][clé]` après
chaque envoi réussi (`recordSuccess`, `:538-545`), l'état étant relu
au début de chaque tick (`:512`). En nominal séquentiel, la simulation
A confirme le comportement attendu (3 matchs → 3 alertes, tick
suivant → 0). Deux fragilités structurelles :

1. **Persistance différée à la fin d'invocation.** Dans le Worker,
   `setSetting` ne fait que marquer le fichier `store-meta.json` dirty
   en mémoire (`worker/store.js:305-311`) ; l'écriture Supabase a lieu
   au `flush()` unique de fin de tick (`worker/index.js:1221`), après
   les envois. Une invocation tuée avant (borne subrequests 50/tick,
   CPU 10 ms tier gratuit — voir `docs/CLOUDFLARE_MIGRATION.md:35`)
   perd les marques : le tick suivant (isolat froid ou non) renvoie
   les mêmes nouveautés, toujours « fraîches » (< 6 h).
2. **Aucune exclusion entre isolats/invocations.** Le cron natif est
   **chaque minute** (`worker/wrangler.toml:10`). `refreshCoreIfStale`
   ne relit Supabase qu'en *début* de tick (`index.js:1749`) ; deux
   invocations qui se chevauchent (tick > 60 s, ou cron externe de
   compat `/api/cron/sync` encore sollicité) partent du même
   instantané `sent` et envoient chacune la même nouveauté. La
   sérialisation `_exclusive` (`telegramAlerts.js:179`) ne vaut
   qu'à l'intérieur d'un isolat.

## Simulations (vecteurs confirmés / exclus)

| Scénario | Résultat | Verdict |
|---|---|---|
| A. Ticks séquentiels, flush correct | 1 alerte/match | nominal |
| B. Deux isolats, ticks concurrents même instantané | **2 alertes** pour le même match | bug reproduit |
| C. Tick envoyé puis invocation tuée avant flush, ×3 | **3 alertes** pour le même match | bug reproduit (= symptôme) |
| D. Tick 23h30 puis 00h30 (Paris), match encore frais | **2 alertes** (bucket `sent` = jour d'envoi, pas jour du match) | bug reproduit, contribution possible (max 2 dans la fenêtre 6 h) |
| E1. Même fixture, dates en formats/jours différents (UTC vs Paris) | **2 alertes** dans le même tick | bug reproduit |
| E2. Même match, 3 `fixtureId` différents | **3 alertes** dans le même tick | bug reproduit, mais source unique Flashscore (`fixtureId` stable, date ISO stable — `src/flashscore.js:722`, fusion `worker/collect.js:285`) rend E peu plausible en prod |
| F. Trois suivis qui se recouvrent (config+ligue+marché) | 1 alerte | **exclus** (`find` du premier suivi, `:461`) |
| G. Heures calmes → différé → rattrapage | 1 alerte, pas de répétition | **exclus** |

## Facteur aggravant possible : l'ancien relais

`docs/CLOUDFLARE_MIGRATION.md:160` prescrit de supprimer l'ancien
worker cron `truevalue-cron` (`cloudflare/`, toutes les 10 min vers
Render) « pour ne pas doubler les appels ». S'il existe encore, le
Render (Express) exécute son propre tick d'alertes (`server.js:274`)
contre le même `store-meta.json` Supabase, en écritures de fichier
entier sans fusion inter-processus : doublons et pertes de marques
en ping-pong avec le Worker. Non vérifiable depuis le repo (console
Cloudflare) — à confirmer par l'utilisateur.

## Sous-budget silencieux

Le budget `maxAttempts=25`/tick (`index.js:1215`) compte les appels
logiques, mais `_deliver` peut émettre 2 fetches par envoi (retry
429/réseau, `telegramAlerts.js:639-653`) : le pire cas réel dépasse
le plafond de 50 subrequests du tier gratuit (collecte ~13 + envois
jusqu'à 50 + flushs), ce qui rend le scénario C (tué avant flush)
atteignable précisément les ticks où il y a beaucoup à envoyer.

## Catégorie de cause

Persistance/concurrence de l'état d'envoi dans un runtime serverless
à invocations concurrentes et éphémères : marques `sent` uniquement
en mémoire jusqu'au flush de fin d'invocation, aucun bail
d'exclusion inter-isolats, instantané relu seulement en début de
tick ; plus une sémantique de déduplication par jour d'envoi
(contraire au titre du test existant « une fois par fixture »,
`test/telegramAlerts.test.js:53`) qui ré-alerte le lendemain si la
fraîcheur 6 h chevauche minuit. Pas un défaut de matching des suivis
(F/G exclus par simulation).

## Correctif envisagé (voir PATCH_PLAN.md)

1. Bail d'exclusion de tick (clé horodatée dans `store-meta`, flush
   immédiat, expiration courte) : un seul isolat envoie à la fois.
2. Flush de l'état `sent` après chaque envoi réussi dans le Worker,
   budget d'envois du tick réduit en conséquence (comptage des
   retries inclus).
3. Bucket `sent` indexé par le jour **du match** (dans la clé
   elle-même) : une fixture = une alerte, quel que soit le jour
   d'envoi — aligne le code sur le test existant.
4. Déduplication intra-tick des observations (fixture + instant +
   équipes) en ceinture-and-bretelles.
5. Opérationnel (utilisateur) : vérifier/supprimer l'ancien relais
   `truevalue-cron` et tout ping externe vers `/api/cron/sync`.

## Questions ouvertes (discriminent le vecteur exact)

- Heures des 3 alertes : même minute, espacées de ~1 min, ~10 min ou
  d'heures ? Textes identiques (même favori %) ou cotes différentes ?
- Les 2 autres matchs attendus : alertes reçues plus tard, ou jamais ?
- Suivis configurés : nombre, périmètres, mode « suivis uniquement »
  ou mode général ?
- Le worker `truevalue-cron` existe-t-il encore dans la console
  Cloudflare ?

## Réponses de l'utilisateur (2026-12-14) et diagnostic affiné

- Q1 (rythme) : deux alertes à ~2 min d'intervalle, la troisième
  **plus d'1 heure plus tard**. (Textes identiques ou non : non précisé.)
- Q2 : les deux autres matchs attendus ne sont **jamais** arrivés.
- Q3 : **2 suivis configurés, un seul avait des matchs à venir** —
  le triplement vient donc d'un seul périmètre, ce qui exclut
  définitivement l'hypothèse « un message par suivi » (déjà excluse
  par la simulation F).
- Q4 : l'utilisateur ne sait pas si `truevalue-cron` existe encore
  (vérification console Cloudflare à lui déléguer, voir PATCH_PLAN).

### Lecture affinée des trois copies

Une seule tranche de tick envoie ses copies à quelques secondes
d'intervalle : le couple à 2 min écarte le doublon intra-tick
(vecteur E) et pointe les ticks voisins — **B** (deux invocations
chevauchantes : la suivante démarre avant le flush de la précédente,
tick > 1 min facile avec collecte + envois séquentiels) ou **C**
(flush perdu deux minutes de suite, isolation froide entre les deux).
La troisième copie, >1 h plus tard, ne peut pas être un simple flush
perdu répété (les ticks intermédiaires, chaque minute, auraient
renvoyé le match en continu, la tranche du jour étant retraitée
chaque minute) : il faut une **perte des marques après coup** —
deux mécanismes candidats, non tranchables sans l'heure des alertes :

1. **Écrasement par un isolat périmé** : `MiniSettings` écrit le
   fichier `store-meta.json` entier depuis sa copie mémoire
   (`worker/store.js:295-310`) ; tout isolat chaud dont la mémoire
   précède les marques durables et qui écrit un réglage quelconque
   (santé de collecte chaque tick, `worker/index.js:1209`, hash
   Flashscore…) écrase les marques `sent` fraîchement persistées par
   un pair. Le tick suivant renvoie le match. C'est le même défaut
   de conception que B/C, côté écriture cette fois.
2. **Minuit heure de Paris** (vecteur D) si la première copie est
   tombée en soirée : le bucket `sent` change de jour, la nouveauté
   encore fraîche (< 6 h) est ré-alertée. Plafond : 2 copies, donc
   ne peut expliquer que la troisième, pas le couple initial.

### Deuxième défaut établi : les autres matchs ne pouvaient pas arriver

En mode jours, le tick d'alerte ne reçoit que `labStore.observations`
= la tranche du **jour traité** (`worker/collect.js:423`,
`worker/index.js:1181`). Or la rotation ne sélectionne que des dates
passées ou aujourd'hui (`collect.js:496-500`, fenêtre `i=0..window`
dans le passé ; les dates futures ne sont jamais choisies). Conséquences :

- un match à venir daté de demain ou plus tard n'entre dans la
  tranche d'alerte que le jour de son match (quand sa date devient
  « aujourd'hui ») ;
- à ce moment-là, sa fenêtre de fraîcheur de 6 h à partir de
  `firstCapturedAt` est le plus souvent expirée → inéligible à jamais ;
- idem pour un match vu pour la première fois plus de 6 h avant la
  configuration du suivi : les ticks tournent chaque minute, mais
  l'éligibilité ne dépend pas de l'heure de configuration.

Autrement dit, en l'état, les alertes ne peuvent guère partir que
pour des matchs à venir **du jour même**, **premièrement vus depuis
moins de 6 h**, et dont le lot de collecte a tourné ce jour-là. Le
match alerté en triple réunissait ces conditions ; les deux autres
non — d'où le « jamais » (Q2), indépendamment du doublon. C'est un
défaut de couverture distinct, à traiter par décision produit
(lot 6 du PATCH_PLAN : charger les fichiers-jours aujourd'hui →
+7 jours pour les alertes, et éligibilité des périmètres suivis sans
fenêtre de fraîcheur, le mode général gardant la nouveauté 6 h).
Effet de bord assumé à valider : à la configuration d'un suivi, les
matchs à venir déjà en base dans le périmètre alertent au tick
suivant (plafond quotidien inchangé).

### Classement révisé

1. **B/C + écrasement inter-isolats** (état `sent` non atomique entre
   invocations concurrentes/éphémères) — cause du triplement.
2. **Couverture par tranche** (mode jours + fraîcheur depuis
   `firstCapturedAt`) — cause des deux matchs jamais alertés.
3. **D (minuit Paris)** — contributeur possible de la 3e copie si
   soirée ; à confirmer par l'heure des alertes.
4. E (observations dupliquées) — déprioritisé (envois espacés de
   2 min ≠ même tick ; source unique à identifiants stables).
5. Ancien relais `truevalue-cron` — toujours non vérifié ; s'il
   existe, il rejoue le scénario 1 entre Worker et Render.

Questions restantes (non bloquantes pour les lots 1-4) : heure
parisienne des alertes (matin ou soirée ?), textes strictement
identiques ou favori % différent sur la 3e, dates de coup d'envoi des
deux matchs jamais alertés.

---

# Fichiers-jours du jour et du futur jamais persistés (2026-12-15, safe-debug)

Symptôme (utilisateur, après le lot « matchs passés ») : les matchs
d'aujourd'hui et des jours suivants peuvent manquer des listes
« à venir » selon le chargement — l'isolat froid ne les voit pas,
l'isolat chaud qui les a collectés les sert depuis sa mémoire.
Méthode : lecture seule (base Supabase via REST, logs Worker en
direct ~2 min, code de collecte/persistance). **Aucun code modifié.**

## Faits établis

- En base, les clés `lab-day-<date>.json` s'arrêtent au
  **2026-12-14** (16 fichiers, 29/11 → 14/12). Celles du 15, 16, 17 et
  18/12 sont **absentes**, alors que `lab-meta.dayIndex` porte des
  compteurs pour le 16 (n=1), le 17 (n=1) et le 18 (n=3) — et plus
  aucune entrée pour le 15 (le compteur `n=5` vu à 17:31 a disparu).
- `labProgress` (en base, frais) : 16/12 offset 12/158, 17/12 offset
  72/135, 18/12 offset 12/243 — **mis à jour aujourd'hui même** — et
  **aucune entrée pour le 15/12** (aujourd'hui).
- Les ticks tournent bien : logs directs « tick terminé » avec
  `kind:"odds"` sur des dates futures et `kind:"results"` sur le 15,
  `collectedAt` frais à quelques secondes. Le `stockage: []` des logs
  est un **leurre** : le bail d'alertes (`alert_tick_lease`) flushe
  tout au milieu du tick, le flush final ne trouve plus rien de sale.
- L'écriture REST d'une clé neuve fonctionne (sonde 201/lecture/
  suppression sur clé de diagnostic) : ce n'est pas un refus Supabase.

## Mécanisme (lecture de code, worker/collect.js)

1. **Aujourd'hui n'est jamais sélectionné par la branche cotes.**
   La sélection (`collect.js:562-568`) prend la première date
   manquante du passé, sinon `prog[today]` s'il existe, sinon une
   date future (+1/+2/+3 en rotation). Or l'entrée de progression
   du jour n'est créée que par une collecte du jour — que seuls les
   passages « futurs » de la veille peuvent produire — et elle est
   **supprimée dès que le lot est complet** (`finalizeCollectMeta`,
   `collect.js:335`). Un jour dont les passages en futur n'ont rien
   construit (voir 2) n'a donc jamais d'entrée de progression, et le
   jour même n'est jamais choisi : la collecte du jour dépend
   entièrement des passages de la veille.
2. **Les passages futurs produisent souvent zéro observation.**
   `collectDaily` ne conserve que les matchs couvrant ≥3 marchés Lab
   (`hasLabMarkets`, `src/flashscore.js:749`) ; pour des dates
   futures, les marchés sont souvent incomplets ou fermés → `built`
   vide, `skipped`/`noOdds` comptent, mais l'offset avance
   (`nextOffset`) quand même. La progression visible en base
   (12/158, 72/135…) est exactement ce balayage à vide.
3. **Un passage à vide efface l'entrée d'index mais n'écrit rien.**
   `persistLab` en mode jours : slice retenue vide →
   `delete dayIndex[date]`, aucun `setJson` du fichier
   (`collect.js:236-243`). Si un passage précédent avait construit
   5 observations (cas du 15/12 à 17:31, `n=5` en index), un passage
   ultérieur en isolat froid — où `loadDay` ne retrouve pas ces
   observations faute de fichier persisté — repart de zéro, ne
   reconstruit rien ce tick-là, et **efface l'entrée d'index** : le
   jour disparaît des compteurs alors que ses observations vivent
   encore dans la mémoire d'autres isolats. C'est le mécanisme qui
   a fait passer le total overview de 1082 à 1077 lors de la
   migration de compteurs (recalcul depuis des listes vides en
   isolat froid — la garde anti-écrasement ajoutée ensuite protège
   les compteurs existants, pas les entrées déjà perdues).

## Conséquences observées

- Listes « à venir » vides ou tronquées en isolat froid (sonde prod :
  `when=up` total=0 alors que les compteurs futurs portent 5 matchs),
  correctes en isolat chaud — d'où un affichage inconstant d'un
  chargement à l'autre, indépendant du correctif de fraîcheur.
- Les agrégats « meilleures configurations » s'appuient sur les jours
  persistés (passés) : fiables. Seuls le jour courant et le futur
  sont concernés.

## Catégorie de cause

Ordonnancement de la collecte (sélection de date par progression
plutôt que par le calendrier) combiné à des passages à vide qui
effacent l'index sans rien persister, dans un runtime où la mémoire
d'isolat ne survit pas aux invocations : les observations du jour
ne franchissent jamais durablement le seuil de la base tant qu'aucun
passage n'a construit un lot non vide *et* flushé dans le même
isolat vivant. Pas un défaut de transport (REST vérifié) ni de flush
(les logs « stockage vide » s'expliquent par le bail d'alertes).

## Correctif envisagé (voir PATCH_PLAN.md)

1. Sélection des dates cotes : inclure aujourd'hui dans la rotation
   tant qu'il n'est pas dans `collectedDays` (alterner aujourd'hui /
   futur), au lieu d'exiger une entrée de progression préexistante.
2. `persistLab` : un passage à vide ne doit pas effacer un index
   existant non vide (même garde que la migration) ; un jour avec
   observations retenues doit toujours écrire son fichier.
3. Journaliser les erreurs de flush (`stockage.errors`) dans la ligne
   « tick terminé » pour rendre le prochain écart visible au lieu
   d'être avalé.

---

# Matchs déjà passés affichés « à venir » sans résultat vérifié (2026-12-15, safe-debug)

Symptôme (utilisateur) : « je vois encore deux matchs sur la page
d'accueil qui sont déjà passés et les résultats n'ont même pas été
vérifiés ». Contexte : correctif de fraîcheur déployé le jour même
(sections précédentes) — l'utilisateur doute qu'il soit réglé.
Méthode : lecture des définitions `up` client/serveur/compteurs,
sondes prod en lecture seule (base Supabase + **un** appel feed
Flashscore par date via le client existant, throttle intégré respecté,
aucune donnée modifiée). **Aucun code modifié.**

## Les deux matchs, identifiés en base

Fichier-jour `lab-day-2026-12-14.json` (35 observations, **2 sans
score**, `updated_at` figé au 2026-12-14T02:57:48Z — jamais réécrit
depuis, alors que les coups d'envoi étaient à 16:00 et 20:45 le même
jour) :

- `2Rh9JkgB` — **Zlin vs Plzen**, coup d'envoi 2026-12-14T16:00Z,
  `results` entièrement null.
- `0hqCvm1U` — **Chaves vs FC Porto B**, coup d'envoi
  2026-12-14T20:45Z, `results` entièrement null.

Sonde feed (client `collectResults`, 1 appel par date) :

- Feed **2026-12-14** : 169 matchs, 168 avec score « terminé » —
  **ni l'un ni l'autre absent** : aucun des deux n'y figure avec un
  score (statut ≠ terminé ou absent du feed du jour).
- Feed **2026-12-15** : Chaves–Porto B **présent avec score 0-1** ;
  Zlin–Plzen toujours absent.

Autrement dit : Chaves a un score disponible dès le feed du 15, mais
notre tick ne le demandera jamais pour le 14 (voir cause 2) ; Zlin
n'existe dans aucun des deux feeds résultats (reporté/abandonné côté
source — à confirmer au coup d'envoi suivant, aucun code ne peut
inventer son score).

## Cause 1 (affichage) — « à venir » ne regarde pas l'horloge

- Client : `up: !played` où `played = Boolean(m.score)`
  (`site/modules/core.js:353,380`) — l'horodatage parsé (`at`) existe
  mais n'entre pas dans la classification.
- Serveur : `when=up` ⟺ pas de score (`worker/index.js:1001`,
  `server.js:2460-2461`), et les compteurs `up` des fichiers-jours
  suivent la même règle (`worker/collect.js:58` : `played ? past : up`).
- Conséquence : tout match passé sans score collecté reste « à
  venir » indéfiniment, et le tri `date-asc` de la liste d'accueil
  (`when=up&limit=5`) les place **en tête** — exactement les deux
  matchs signalés par l'utilisateur.

## Cause 2 (collecte) — famine de la rotation des résultats

- Un tick résultats sur cinq (`worker/collect.js:442`), **une seule
  date** par tick. Choix de la date : plus ancienne (avant le lot 3
  fraîcheur) puis plus récente (après) — dans les deux cas, une date
  dont un fixture reste définitivement sans score **bloque sa place** :
  avant le lot 3, les dates 11→13 ont affamé le 14 (le fichier du 14
  n'a jamais été réécrit après 02:57Z le jour même) ; depuis le lot 3,
  le 15 bloque le 14 pendant toute la journée (le 15 a toujours des
  `up > 0` avant la nuit).
- Le tick résultats tourne pourtant ( `resultUpdatedAt` à 18:10Z le
  15/12, `resultCalls=1`) — il travaille, mais pas sur la bonne date.
- **Décalage de jour entre feeds** : `collectResults(D)` ne lit que le
  feed du jour D et `applyLabResultData` filtre les observations par
  ce jour (`collect.js:183`). Chaves (score dans le feed du 15, obs
  datée du 14) ne peut donc jamais être apparié, même quand le tick
  du 15 tourne : il faudrait appliquer le feed du jour à la tranche
  de la veille aussi.

## Écartés

- **Fraîcheur client** (lot précédent) : les données servies sont
  fraîches (collecte à jour à la minute) — ici le problème est
  sémantique (définition) et d'ordonnancement, pas de transport.
- **Collecte cotes en panne** : les observations du 14 existent avec
  leurs six marchés ; seul le volet résultats est en cause.
- Observation annexe non expliquée (à vérifier au correctif) : la clé
  `lab-day-2026-12-15.json` était absente en base au moment de la
  sonde alors que `dayIndex` contient le jour — le fichier du jour
  n'avait pas encore été persisté par un tick cotes.

## Catégorie de cause

Définition métier `up/past` indexée sur la seule présence du score
(sans l'horaire de coup d'envoi, pourtant présent dans `obs.date`),
composée avec un ordonnancement de résultats à date unique bloquante
et un appariement strictement intra-jour entre deux feeds dont les
fenêtres de jour ne coïncident pas.

## Correctif envisagé (voir PATCH_PLAN.md)

1. **Sémantique horaire** : `up` = pas de score **et** coup d'envoi
   ≥ maintenant − 3 h ; passé = score ou coup d'envoi dépassé de plus
   de 3 h — appliqué aux filtres `when` (Worker + Express), aux
   compteurs de jours (avec recalcul unique des compteurs existants)
   et au `up` client. Les deux matchs sortent des « à venir » ;
   Chaves reste « passé non vérifié » tant que son score n'est pas
   appliqué (lot 2), Zlin aussi (source muette).
2. **Rotation anti-famine** : date candidate la moins récemment
   tentée (horodatages persistés par date) ; le tick du jour J
   applique aussi son feed à la tranche J−1 (cas Chaves).
3. Hygiène d'affichage des passés sans score : inchangée (déjà sans
   score affiché), le lot 1 les retire des « à venir ».

---

# Données de la page d'accueil qui ne s'actualisent pas (2026-12-15, safe-debug)

Symptôme (utilisateur) : « j'ai repéré des bugs sérieux, les données
affichées sur la page d'accueil ne semblent pas actualiser ».
Méthode : lecture des chemins client (`site/app.js`, `site/modules/core.js`),
serveur Worker (caches, tick de collecte) ; sondes en lecture seule sur
la prod (horodatage de collecte en base, en-têtes de cache, double appel
espacé de 70 s) ; reproduction navigateur Playwright sur la prod avec un
token pro-preview admin injecté (aucune donnée modifiée, scripts jetables
supprimés). **Aucun code modifié.**

## Le backend collecte bien (exclus : panne de collecte)

- `lab-meta` en base : `collectedAt` vieux de **24 s** au moment de la
  sonde, `workerTick` 4191 → 4192 après 70 s, `dayIndex` présent pour
  aujourd'hui (15/12) et jusqu'au 18/12. Le cron 1/min tourne.
- Les résultats suivent la rotation prévue : un tick « résultats » sur
  cinq (`worker/collect.js:442`), qui traite **la date la plus ancienne**
  de la fenêtre avec des matchs non vérifiés (`collect.js:445-448`).
  Les scores du jour peuvent donc attendre derrière le retard des jours
  précédents — délai borné par le budget (1 date / 5 min), pas un gel.

## Bug reproduit n°1 (principal) — le client ne recharge jamais ses données après le premier chargement

- `loadObservatoire(force)` retourne l'état en mémoire dès que
  `state.data` existe et que `force` est faux
  (`site/modules/core.js:465`).
- `ensureData(false)` n'est appelé qu'à l'initialisation
  (`site/app.js:1406`) ; la navigation entre écrans ne le rappelle pas,
  il n'existe **aucun `setInterval`** ni écouteur `visibilitychange`
  dans `site/app.js`, et `state.loadedAt` est écrit (`app.js:613`)
  mais **jamais relu** (aucun TTL).
- Reproduction navigateur (prod, session pro injectée) : 7 requêtes de
  données au chargement initial ; navigation Accueil → Explorer →
  Accueil : **+0 requête** ; 65 s d'inactivité sur l'Accueil : **+0
  requête**. Seuls le bouton « Actualiser » (`data-action="refresh"`,
  `app.js:826`) ou un rechargement complet de la Mini App relancent un
  fetch. Une Mini App Telegram laissée ouverte affiche donc
  indéfiniment le premier instantané de la session — exactement le
  symptôme rapporté.

## Bug reproduit n°2 (secondaire) — même le bouton Actualiser peut servir un payload en cache edge/navigateur

- Les routes lourdes (`configurations`, `performance`) passent par
  `edgeCachedJson` (`worker/index.js:1462`) : TTL edge **300 s** avec
  une clé canonique **sans version de données**
  (`canonicalCacheKey`, `:1416`) — un changement de collecte ne
  purge pas la clé, seule l'expiration fait foi. La réponse porte en
  plus `Cache-Control: public, max-age=300, s-maxage=300` (`:1475`),
  que les navigateurs honorent (contrairement au commentaire
  « s-maxage seulement : les navigateurs ne cachent pas »).
- Mesure : deuxième appel configurations à +70 s → `cf-cache-status:
  HIT`, `age=72`, corps **identique octet pour octet** ; dans le
  navigateur, le clic Actualiser relance bien les 7 requêtes mais le
  corps configurations reste identique (368 507 o dans les deux
  réponses). L'overview et les matchs, eux, sont en `no-store` et
  frais à chaque appel.
- Express n'est pas concerné : `sendJson` y pose `no-store` partout
  (`server.js:144`) ; le défaut est propre au chemin Worker prod.

## Écartés / contributifs

- **Collecte en panne** : exclu (ci-dessus).
- **Cache isolat Worker** (`cachedLab`, fingerprint
  `observations:collectedAt:dataVersion`, `index.js:426-442`) :
  invalidé correctement à chaque tick dans l'isolat ; les routes
  lourdes ne l'utilisent même pas (recalcul à chaque fois, couvertes
  par le cache edge). Hors de cause.
- **Cadence de résultats** (1 date / 5 min, plus ancienne d'abord) :
  contributif à la perception (les compteurs « vérifiés » bougent par
  paliers), pas un gel.
- **Cache navigateur des assets** : sans rapport (les modules JS sont
  à jour côté client, les requêtes partent bien — quand elles partent).

## Catégorie de cause

Client : absence totale de politique de fraîcheur (pas de TTL, pas de
rafraîchissement périodique ni au retour au premier plan, navigation sur
état en mémoire). Transport : cache edge/navigateur de 300 s sur les
routes lourdes sans clé versionnée par les données, contredisant
l'intention documentée dans le code. Aucun défaut de collecte ni de
calcul.

## Correctif envisagé (voir PATCH_PLAN.md)

1. Fraîcheur client : TTL court (60 s) dans `loadObservatoire` +
   `ensureData(false)` à chaque navigation vers un écran de données et
   au retour au premier plan, plus un intervalle de 60 s visible
   uniquement — le bouton Actualiser force toujours.
2. Cache des routes lourdes : `max-age=0, s-maxage=300` côté navigateur
   (l'edge garde sa protection CPU), ou clé versionnée par
   `collectedAt` exposé dans l'overview (option plus précise, plus de
   chantier).
3. Optionnel (produit) : résultats du jour d'abord dans la rotation
   au lieu de la date la plus ancienne.

## Questions ouvertes (discriminent le ressenti exact)

- Session laissée ouverte longtemps dans la Mini App, ou réouverte
  plusieurs fois avec le même affichage figé ?
- Données concernées : compteurs confirmés/résultats du jour,
  prochains matchs, ou les deux ?
- Un match terminé depuis longtemps (heures) toujours affiché « à
  venir » ? Si oui, le lot 1 seul ne suffit pas à l'expliquer
  entièrement et le cache edge/300 s + rotation des résultats
  deviennent la cause principale.

---

# Addendum — cause racine confirmée des fichiers-jours absents (2026-12-15)

La vérification prod du lot fichiers-jours a livré la cause racine
définitive, par les logs du Worker (lot 3 d'observabilité) :

- À chaque tick cotes sur une date nouvelle, le flush échoue :
  `Supabase put lab-day-2026-12-15.json: HTTP 400
  {"code":"PGRST102","message":"Empty or invalid json"}`.
- Mécanisme : `SupabaseBlobStore.flush()` reconstruit le corps
  depuis `texts.get(file)`. Or le tick d'alertes charge les
  fichiers-jours aujourd'hui → +7 jours puis appelle
  `blobStore.dropText(dayKeyOf(d))` sur chacun
  (`worker/index.js:1346`), et `ensureObservationsLoaded` fait de
  même après assemblage (`:334`). `dropText` supprimait le texte
  brut **même pour un fichier sale** marqué par le tick de collecte
  quelques instants plus tôt : au flush, `texts.get()` vaut
  `undefined`, le corps devient
  `{"key":"…","value":undefined,"raw":undefined}` — JSON invalide,
  rejeté en PGRST102 à chaque tentative, indéfiniment. Les fichiers
  existants (jusqu'au 14/12) survivaient parce que leurs écritures
  réussies étaient antérieures à tout dropText dans leur tick
  d'écriture (migration du 11/12 flushée avant les alertes) ;
  leurs *mises à jour* ultérieures (résultats) échouaient de même
  en silence — d'où des contenus figés à leur première écriture.
- Le `stockage: []` des logs de tick n'était pas l'anomalie : le
  bail d'alertes flushe tout au milieu du tick ; le flush final ne
  trouve plus rien — sauf les fichiers en échec permanent, qui ne
  produisaient aucun signal tant que `stockageErreurs` n'était pas
  journalisé (lot 3).

Correctif (déployé, Worker `7ddefe1b`) : `dropText` ne libère plus
le texte d'un fichier `dirty`, et `flush()` replie sur le cache
parsé si le texte manque (défense en profondeur) ; test de
régression dropText+flush. Preuve prod : la clé
`lab-day-2026-12-15.json` est apparue en base au tick de
complétion de la collecte du jour (19:37Z), là où elle était
absente depuis des jours malgré des ticks cotes quotidiens
complets. Les lots 1+2 du plan précédent (sélection du jour dans
la rotation, garde anti-effacement d'index) restent en place :
ils traitent la partie ordonnancement, ce addendum traite la
partie persistance — les deux étaient nécessaires.

---

# Diagnostic — Page admin : « trop de tentatives » puis « accès admin déjà configuré » (2026-12-15)

Symptôme rapporté par l'utilisateur : tentative de connexion sur
`#/admin` → le site répond « trop de tentatives » (429), puis
« un accès administrateur est déjà configuré » (409), en boucle.
Aucun code applicatif modifié à ce stade (safe-debug : diagnostic
seul, correctif sur approbation).

## Chaîne causale confirmée (code + reproduction locale + sonde prod)

1. **Bucket sensible partagé trop étroit.** Le Worker (`worker/index.js:1526-1529`,
   parité Express `server.js:408,413-416`) compte dans un même
   limiteur de **20 requêtes/min/IP** (`makeLimiter`, fenêtre fixe
   60 s, buckets conservés par isolat chaud via `defaultApp`) :
   tout `/api/auth*` **et** les lectures `/api/observatoire`,
   `/api/v2`, `/api/lab/v2`. Or un démarrage normal de la Mini App
   consomme déjà plusieurs de ces requêtes à la minute
   (POST auth Telegram, `loadProInfo` → GET status, `ensureAdmin`
   → GET status, `ensureData` → GET observatoire, intervalle 30 s
   et `visibilitychange` sans exclusion de la route admin,
   `refreshAdminOverview` → 3 appels). Des tentatives répétées,
   un IP mobile partagé (NAT) ou des rechargements suffisent à
   saturer le bucket ; dès lors **toute** requête sensible —
   y compris un POST login avec le bon passcode — est rejetée en
   429 « Trop de requêtes… » *avant* d'atteindre le handler
   (`worker/index.js:1523-1531`).
2. **Repli client trompeur.** `ensureAdmin` (`site/app.js:681-682`) :
   si `authStatus` échoue (429 compris), `pub` vaut `null` et
   l'état devient `admin_configured = Boolean(null?.admin_configured)`
   = **false**. La vue affiche alors « Initialiser l'accès admin »
   (`site/modules/views.js:1565,1572`) et `doAdminLogin`
   (`site/app.js:772`) appelle l'endpoint **claim** au lieu du login.
3. **État collant.** La garde `if (state.adminInfo && !state.adminInfo.isAdmin) return;`
   (`site/app.js:664`) ne re-interrogera jamais le statut pendant
   la session : même après la réinitialisation du bucket (≤ 60 s),
   l'écran reste piégé en mode initialisation jusqu'à rechargement
   complet de la session.
4. **409 systématique en production.** Le claim répond 409 « Un
   accès administrateur est déjà configuré. Utilisez la connexion
   admin. » (`worker/index.js:1798`) dès qu'`ADMIN_PASSCODE` est
   défini en env — ce qui est le cas en prod, où l'accès est
   amorcé par l'env et jamais « claimé » en base. Sonde prod
   (lecture seule, IP propre) : `GET /api/auth/status` → 200,
   `admin_configured: true`, `admin_claimed: false`. Le mode
   initialisation ne peut donc jamais aboutir en production ;
   combiné au point 2, l'utilisateur est enfermé dans la boucle
   429 → claim → 409.

## Reproduction (locale, magasin mémoire, même IP — script jetable supprimé)

```
status #1: 200 admin_configured = true
status #21 (apres 20 requetes sensibles): 429 "Trop de requêtes…"
login (bon passcode, bucket sature): 429 "Trop de requêtes…"
claim (repli client apres 429): 409 "Un accès administrateur est déjà configuré…"
login (fenetre neuve, autre IP): 200 token presente = true
```

## Hypothèses écartées

- **Mauvais passcode** : produirait 401 « Code administrateur
  invalide » après le handler ; la reproduction montre le login
  correct accepté (200) dès que le bucket n'est pas saturé, et le
  login via API avec le passcode du `.env` a déjà été prouvé.
- **Accès admin non configuré / claim requis** : la sonde prod
  répond `admin_configured: true` (amorçage par `ADMIN_PASSCODE`).
- **Token admin expiré** : retomberait sur le formulaire de
  connexion simple, pas sur le 409 de claim.

## Contournement immédiat (sans code)

Attendre ≥ 60 s sans ouvrir l'app (réinitialisation du bucket),
fermer/rouvrir complètement la Mini App (état de session neuf),
aller directement à `#/admin` et saisir le passcode en une fois :
si le bouton dit « Se connecter », le statut a été lu correctement
et le login doit passer. Si le bouton dit encore « Initialiser
l'accès admin » après un rechargement propre, ne pas tenter
l'initialisation (vouée au 409) et attendre une fenêtre propre.

---

# Diagnostic — Création de code promo (jours gratuits) : la page « se recharge » pendant la saisie (2026-12-15)

Symptôme rapporté : sur `#/admin`, en voulant créer un code promo
de type jours gratuits, la page se recharge toute seule. Hypothèse
de l'utilisateur : lié à une des étapes précédentes. Aucun code
modifié (safe-debug : diagnostic seul).

## Chaîne causale confirmée (code + reproduction navigateur locale)

1. **Les champs promo n'ont aucun état.** Dans
   `site/modules/views.js:1513-1517`, les inputs/select du
   formulaire promo (« Code », « Type », « Valeur », « Plafond »,
   « Expiration ») sont rendus sans valeur liée à `state` — aucun
   brouillon n'est conservé (contrairement au passcode admin, lié à
   `state.adminPasscodeDraft`, ou à la date admin). Or chaque
   `renderPage` remplace tout le DOM (`app.innerHTML`,
   `site/app.js:517`) : toute valeur non persistée dans `state`
   disparaît, et la restauration de focus ne concerne que les
   éléments `[data-action]` (`site/app.js:503`) — ces champs ont
   des `id`, pas de `data-action`, donc le focus est perdu aussi.
2. **Des re-rendus surviennent pendant la saisie sur `#/admin`.**
   L'étape fraîcheur (`af4f363`, confirmée par `git log -S
   setInterval`) a ajouté deux déclencheurs de revalidation :
   intervalle de 30 s (`site/app.js:1392-1394`) et
   `visibilitychange` (`:1395-1397`, retour au premier plan — cas
   fréquent en Mini App Telegram : bascule d'app, clavier, retour
   d'une autre application). Ces deux-là appellent `ensureData`
   **sans exclure la route admin**, alors que le handler
   `hashchange` exclut bien `admin` (`:1385`). Et `ensureData`
   rend inconditionnellement en `finally` (`:619-622`), même sur
   retour cache TTL sans fetch : toutes les ~30 s (et à chaque
   retour au premier plan), la page admin est re-rendue et le
   formulaire promo en cours de saisie est effacé — d'où
   l'impression de rechargement. Le type « jours gratuits »
   n'y est pour rien côté code, mais sa saisie (type + valeur
   jours + plafond + expiration) prend plus de temps et expose
   davantage au déclencheur.
3. **Le clic « Créer le code » aggrave la perte en cas d'échec.**
   Le handler (`site/app.js:1021-1042`) capture le payload puis
   rend immédiatement (`adminBusy`) et encore en `finally` : en
   cas d'erreur (validation, doublon, réseau), la saisie est
   perdue et doit être retapée — même perception de rechargement.

## Reproduction (navigateur local, serveur de test, script supprimé)

```
apres saisie             : {"code":"DIAGJOURS","type":"free_days","value":"7","max":"5","active":"promo-admin-max"}
apres visibilitychange   : {"code":"","type":"percent","value":"","max":"0","active":"BODY"}
apres nouvelle saisie    : {"code":"DIAGJOURS","type":"free_days","value":"7","max":"5","active":"promo-admin-max"}
apres intervalle 30 s    : {"code":"","type":"percent","value":"","max":"0","active":"BODY"}
apres clic Creer : code present dans la liste = true | mention jours offerts = true
```

Donc : saisie effacée par les deux déclencheurs ; création
free_days elle-même fonctionnelle en une passe non interrompue
(cohérent avec le seam Worker `POST /api/auth/admin/promo-codes`
free_days → 201 déjà testé dans `test/promo.test.js:245`).

## Hypothèses écartées

- **Backend free_days défectueux** : création prouvée en navigateur
  local (Express) et au seam Worker (201) ; le bug est avant
  l'envoi (saisie perdue avant le clic).
- **Soumission de formulaire / rechargement navigateur** : le
  formulaire promo n'est pas un `<form>` et le bouton est
  `type="button"` avec handler délégué ; aucun `location.reload`.
- **Effet des lots admin-limiteur (`35d6158`)** : ce lot n'a touché
  ni l'intervalle, ni le rendu ; les déclencheurs datent de
  l'étape fraîcheur `af4f363`.

## Contournement immédiat (sans code)

Remplir le formulaire et cliquer « Créer le code » en une passe
de moins de ~30 s, sans basculer hors de la Mini App pendant la
saisie. Si les champs s'effacent **avant** le clic, rien n'a été
créé : ressaisir et créer aussitôt. Si l'effacement survient
**après** le clic, le code a pu être créé : vérifier la liste en
bas du panneau avant de retenter (doublon = erreur), et
désactiver tout code créé par inadvertance.

---

# Diagnostic — Verrouillage Pro dans Telegram alors que l'abonnement owner est actif (2026-12-16)

Symptôme : l'utilisateur voit l'écran de verrouillage Pro dans la
Mini App Telegram, comme non authentifié/non-Pro. Serveur vérifié
sain par sondes : abonnement `owner` actif jusqu'en 2035 en base,
`GET /api/auth/status` avec un jeton propriétaire émis localement
→ authentifié, `is_pro: true`, plan owner ; accès données
overview avec ce jeton → 200 ; endpoint Telegram répond 401 à un
`initData` forgé (format) ; `/api/ready` revenu à 200 après un 503
transitoire (`hydratation impossible`).

## Chaîne causale retenue (course au démarrage, code)

1. Au démarrage, `applyRouteState` lance une première lecture de
   statut (`loadProInfo`, `site/app.js:565`) **avant** que
   `initTelegram` ait authentifié Telegram et stocké le jeton ;
   cette lecture part donc non authentifiée. `initTelegram` lance
   ensuite une seconde lecture (`:1481`), authentifiée celle-là.
2. `loadProInfo` n'avait **aucune garde d'ordre** : les deux
   lectures écrivaient `state.proInfo` dans leur ordre d'arrivée.
   Si la première (non authentifiée, ralentie par les lenteurs
   Supabase observées dans les journaux du 16/12 : `Supabase
   hydrate jours: HTTP 500`, timeouts) finit **après** la seconde,
   l'état `isPro: false` écrase l'état authentifié.
3. L'état faux est ensuite figé pour la session : la relecture
   n'était déclenchée que si `state.proInfo` était absent
   (`:565`) — un objet `proInfo` non-Pro ne provoque aucune
   relecture aux navigations suivantes. D'où le verrouillage
   persistant malgré un abonnement actif.

## Diagnostic détaillé — Perte d'écriture `store-meta.json` multi-isolat (2026-12-16, à traiter séparément)

Mécanisme confirmé dans `worker/store.js` :

- `MiniSettings` mute l'objet parsé en cache de `store-meta.json`
  (`settings`, `subscriptions`, `source_heartbeats`) via
  `_meta()`/`_save()` (`worker/store.js:299-326,362-392`) ; la
  salissure n'est suivie qu'au niveau **fichier entier**
  (`dirty`, `:193-198`).
- `refreshCore()` (`:102-123`) recharge la copie distante des
  fichiers cœur, mais **ignore tout fichier localement dirty** —
  donc un isolat ayant une écriture en attente ne reverra jamais
  les écritures des pairs avant son flush.
- `flush()` (`:201-247`) réécrit ensuite le fichier entier depuis
  sa copie mémoire, sans relecture ni merge. Scénario perdu :
  isolat B charge `store-meta.json`, l'isolat A y écrit
  (abonnement + `promo_redemptions`) et flushe, puis B flushe une
  écriture sans rapport (tick alertes/lease, backup, compteurs)
  depuis sa copie antérieure → les écritures de A disparaissent
  de la base. C'est exactement la disparition observée pour
  l'échange de test FREE1 (réponse 200 et compteur 1 dans
  l'isolat servi, puis ni abonnement de test ni clé
  `promo_redemptions` en base, alors que le code `FREE1` créé
  avant le chargement de B survit).
- Conséquences potentielles au-delà du test : abonnements
  achetés, redemptions promo, attributions affiliés, états
  d'alertes ou du lease peuvent être perdus selon la fenêtre
  entre chargement et flush d'un isolat pair (le tick cron
  flushe fréquemment). L'abonnement owner et les codes actuels
  sont intacts à la relecture du 2026-12-16.

Correctif proposé (lot séparé, voir `PATCH_PLAN.md`) : merge au
flush limité à `store-meta.json` — `MiniSettings` suit les clés
salies (settings par clé, abonnements par utilisateur,
heartbeats par nom) ; avant écriture, le magasin relit la ligne
distante, applique uniquement ces surcharges sur la copie
fraîche, écrit le résultat et réaligne son cache. Conflit sur la
même clé : dernier flush gagne pour cette clé seulement.
`lab-meta.json` relève de la même famille (fichier entier) mais
hors périmètre de ce lot.

## Anomalie séparée découverte (hors correctif verrouillage)

L'échange de test du code `FREE1` (compte de diagnostic) avait
répondu 200 avec compteur à 1 côté admin dans l'isolat ayant
servi la requête, mais la base relue ensuite ne contient **ni**
l'abonnement du compte test **ni** la clé `promo_redemptions`
alors que le code `FREE1` (créé le matin même) y est bien. Un
autre isolat a réécrit `store-meta.json` depuis une copie en
mémoire antérieure à l'échange (perte d'écriture multi-isolat
sur fichier entier, risque déjà identifié en revue). L'abonnement
owner et les codes promo actuels sont intacts à la relecture.
Correctif de fond (relecture/merge avant flush) à diagnostiquer
et traiter séparément — non inclus dans ce lot client.

## Correctif implémenté (lots 1+2 approuvés, en attente de déploiement)

- Lot 1 : garde d'époque dans `loadProInfo` — chaque appel
  incrémente `state._proEpoch` ; seule la dernière lecture
  commencée écrit `state.proInfo` (et ne peut effacer
  `_proLoading` que si elle est la dernière).
- Lot 2 : `applyRouteState` relit le statut à chaque navigation
  quand l'état connu est non-Pro/non-admin, pour récupérer après
  un échec transitoire sans fermer/rouvrir l'app.
- Vérification : build, lint, 248 tests, `verify:ui` vert avec
  scénario intercepté (1re lecture non authentifiée retardée →
  écran verrouillé → navigation → statut relu → déverrouillé),
  audit:ui 0 erreur. Déploiement sur accord explicite séparé.

---

# Diagnostic — Matchs passes sans resultat enregistre (2026-12-16)

Symptôme rapporté : à certains endroits, des matchs n'ont pas eu
leur résultat enregistré. Diagnostic seul (aucun code modifié).

## État des lieux en base (lecture seule, 2026-12-16 ~09:29Z)

- `lab-meta` frais (tick 5132). Fichiers-jours 11→15/12 relus :
  beaucoup d'observations passées sans score **dans leur fichier**
  (11/12 : 21/75, 12/12 : 54/194, 13/12 : 50/125, 14/12 : 1/35),
  mais l'essentiel sont des doublons : des matchs datés du
  lendemain collectés la veille au soir (fenêtre de feed source
  décalée), présents scorés dans le fichier de leur propre date.
- **Fixtures uniques sans score partout (11→15/12)** :
  `fixtureId|date(obs)` sans aucun score dans aucun fichier =
  **67**, dont **31 datées du 13/12**, 1 du 14/12 (Zlin–Plzen,
  déjà établi : absent des feeds, reporté à la source —
  légitime), et 35 datées du 16/12 (jour en cours, non concluant).
- **Preuve source** : `collectResults('2026-12-13')` en direct
  (1 appel feed) contient les **31/31** fixtures uniques du
  13/12 avec leurs scores. Ce n'est donc ni un report ni une
  absence source : le pipeline ne les a jamais appliqués.
- `resultsAttempts` en meta ne contient que 2026-12-15 et
  2026-12-16 : le 13/12 n'a pas été (ou plus été) tenté en
  candidat résultats récent.

## Mécanisme (code `worker/collect.js`)

1. Les observations sont rangées dans le fichier du **jour de
   collecte** (`changedDay`), alors que `obs.date` est le vrai
   coup d'envoi : la veille au soir, le fichier du jour contient
   déjà des matchs du lendemain (et inversement la fenêtre
   source déborde).
2. Le tick résultats (1 tick sur 5, mode jours) choisit sa date
   parmi la fenêtre J-3..J seulement si absente de l'index ou si
   le compteur **`up` > 0** (`collect.js:472-479`), en
   anti-famine sur `resultsAttempts`. L'application le jour même
   filtre `obs.date === date candidate` (`:486`, `:182-186`) ;
   les matchs du lendemain présents dans le fichier de la veille
   ne sont rattrapés que par l'application inter-jours quand le
   candidat est le lendemain (`:496-505`, seulement si des
   scores sont effectivement appliqués ce passage-là).
3. **Le défaut** : dès qu'une écriture (tick résultats du
   lendemain en inter-jours, ou tick du jour) recalcule les
   compteurs d'une date avec la phase horaire, `up` passe à 0
   (tous les coups d'envoi sont passés) — **même s'il reste des
   matchs passés sans score** dont le score n'était pas encore
   dans le feed au moment de la tentative (matchs du soir
   tentés en journée, scores arrivés ensuite). La date sort
   alors définitivement des candidates (`up > 0` faux), et
   ses matchs sans score sont figés. C'est le cas du 13/12 :
   les 31 uniques (surtout dans le fichier du 12/12, collectés
   la veille) n'ont jamais reçu leur score, pourtant présent
   au feed dès le lendemain.
4. Facteur contributif possible (non prouvé comme principal) :
   `resultsAttempts` vit dans `lab-meta.json`, fichier entier
   réécrit à chaque tick sans merge (le merge du 16/12 ne couvre
   que `store-meta.json`) — des tentatives enregistrées ont pu
   être perdues par des écritures de méta plus anciennes,
   désordonnant l'anti-famine les jours précédents.

## Correctif proposé (voir PATCH_PLAN.md)

Compteurs `scorelessPast` dans `computeDayCounters` (passés
sans score fini) + éligibilité des candidates fondée sur ce
compteur (et non plus seulement sur `up`) : dates de la fenêtre
avec `up>0`, `scorelessPast>0` ou champ absent (rattrapage
borné J-7 auto-résorbant), plus toute date antérieure avec
`scorelessPast>0` tentée au plus toutes les 6 h (borne le
coût des reports définitifs type Zlin). Hors périmètre :
merge de `lab-meta.json` (même famille, lot séparé optionnel).

---

# Diagnostic — Erreurs d'execution Cloudflare (exceededResources du 16/12) (2026-12-17)

Symptôme : l'utilisateur voit des erreurs d'exécution dans le
dashboard Cloudflare. Diagnostic seul (aucun code modifié),
données via l'API analytique GraphQL du compte (`client/v4/graphql`,
dataset `workersInvocationsAdaptive`, token du `.env`) et un
`wrangler tail` de ~4 min (3 événements, aucun écart ce matin-là).

## Faits établis (analytique 15→17/12, script `truevalue`)

- **15/12** : fetch 1 277 succès (0 erreur), cron 1 436 succès ;
  12 `clientDisconnected`.
- **16/12** : fetch 1 645 succès, cron 1 470 succès, **23
  `exceededResources` (err=23)**, 23 `clientDisconnected`.
- **17/12 (jusqu'à ~05:40Z)** : 85 fetch + 336 cron, tous succès,
  0 erreur à ce stade.
- Les 23 `exceededResources` sont concentrées sur **deux minutes**
  : 12:36Z (3 requêtes, ~353 ms CPU en moyenne, ~1 subrequest
  chacune, colo AMS) et 12:37Z (20 requêtes, réponses HTTP 503
  dans les deux minutes), version déployée `51618a27` (celle du
  lot scorelessPast, en place depuis ~09:50Z). L'invocation la
  plus lourde de la journée atteint ~1 s de CPU (succès inclus).
- Le même après-midi, les succès montrent des pics CPU par
  invocation (max ~0,9 s à 13h) : le profil est celui de
  requêtes occasionnelles très lourdes, pas d'un échec global.

## Mécanisme probable (code, routes lourdes en isolat froid)

- En mode jours, seules `overview`, `matches` (GET) et `collect`
  évitent le chargement complet (`worker/index.js:1664-1666`) ;
  `configurations`, `performance` et `patterns` appellent
  `ensureObservationsWithRetry` → `ensureObservationsLoaded` :
  chargement des textes de **tous** les fichiers-jours
  (21 jours indexes, 1 254 observations au 17/12), parsing de
  chacun (cache `parsed` conservé), concaténation dans
  `labStore.observations`, puis agrégats sur l'ensemble.
- Sur un isolat froid, le pic mémoire/CPU (textes + objets
  parsés conservés, snapshots et cotes par bookmaker inclus)
  peut dépasser les limites d'exécution de l'isolat
  (`exceededResources`, réponse 503 servie par la plateforme).
  Le client retente les GET en 5xx jusqu'à 2 fois
  (`fetchRetryGet`), ce qui transforme une ouverture d'écran
  lourd en rafale (23 requêtes en 2 minutes ≈ quelques
  ouvertures × retries, colo AMS unique = peu d'isolats chauds
  concernés ce jour-là).
- Symptômes associés déjà observés les 16/12 dans les journaux :
  `Supabase hydrate jours: HTTP 500`, timeouts `loadDays`,
  promesses orphelines — cohérents avec des chargements
  complets répétés sous lenteur Supabase, sans rapport avec
  les ticks cron (cron : 0 erreur sur 15→17/12).

## Hypothèses écartées / limites

- **Bug du dernier déploiement (scorelessPast)** : la version
  incriminée (`51618a27`) ne touche que le choix des dates du
  tick résultats (cron, 0 erreur) ; les dépassements sont en
  `fetch`, concentrés 2 minutes, et des invocations à ~0,9 s
  de CPU réussissent aussi sur d'autres versions/heures.
- **Route précise** : le dataset adaptatif n'expose pas le
  chemin de requête ; l'attribution aux routes à chargement
  complet est par exclusion dans le code et par le profil
  CPU/subrequests (parsing local, presque pas de subrequests).
- **Finances/plans** : rien dans l'analytique ne montre un
  refus de quota ; les succès dominent (~98 %).

## Correctif proposé (voir PATCH_PLAN.md)

Agrégation en flux par jour pour `configurations`/`performance`/
`patterns` en mode jours (charger→agréger→libérer le jour,
sans conserver toutes les observations parsées), chargement
entrelacé dans `ensureObservationsLoaded` pour les appelants
restants, et réduction de l'amplification par retries sur les
routes lourdes. Détail et tests dans le plan.
