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
