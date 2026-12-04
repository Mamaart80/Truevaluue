# Truevalue — Audit UI/UX de la production + liste de corrections

**Version 2 — vérifiée dans le code source** · 3 décembre 2026
**Cible** : https://truevalue-zsw1.onrender.com (Render + Cloudflare)
**Méthode** : audit initial en navigation réelle (Chromium/Playwright, mobile 390×844 et desktop 1440×900), puis **relecture du code servi** et confrontation aux réponses API de production. Chaque constat ci-dessous porte désormais un statut et, quand elle existe, sa preuve dans le code.

> **Ce qui change dans cette version.** Plusieurs constats de la v1 sont **écartés** après lecture du code (Échap ne fermerait pas la couche de suivi ; focus laissé sur `<body>` ; légende ROI contradictoire ; G1–G4 non explicités ; badges « Confirmé / vérifié » ; légende du tri Précision), deux formulations sont corrigées (la jauge « Précision », et le deuxième chiffre des lignes de match), un bloquant est réduit (textes légaux), et cinq constats vérifiés sont ajoutés (B5, C37–C40), dont le suivi de configuration corrompu. Aucun fichier applicatif n'a été modifié : cette version ne change que le rapport.

**Légende des statuts** : `CONFIRMÉ` = reproduit dans le code ou l'API · `PARTIEL` = une partie seulement est exacte · `ÉCARTÉ` = infirmé par le code · `NON VÉRIFIABLE` = dépend de données mouvantes.

**Périmètre du code lu** : `site/index.html`, `site/app.js`, `site/legal.js`, `site/modules/**` (dont `views/labV2.js`, `views/ecarts.js`, `views/resultats.js`, `views/profil.js`, `ui/sheet.js`, `ui/metrics.js`, `data.js`, `i18n.js`, `state.js`, `follows.js`, `api.js`), `server.js` (routes Observatoire, Bilan, Écarts), `src/apiV2.js`, `src/configurations.js`, `site/style.css`.

**État du dépôt** : la version servie en production a été comparée aux fichiers locaux. `profil.js`, `sheet.js`, `labV2.js`, `data.js`, `state.js` sont **identiques** ; `metrics.js` diffère uniquement par les couleurs (`col()`), la prod utilisant des verts plus vifs que la version locale non commitée. Les pages légales publiques en production servent déjà le nouveau texte de `site/legal.js`.

---

## 1. Verdict

L'app est rapide, propre visuellement et cohérente dans son langage graphique. Le problème n'est pas le design : c'est la **confiance dans les chiffres** et la **finition**. Trois choses empêchent aujourd'hui de présenter le produit comme un outil d'analyse sérieux :

1. des **mentions légales encore provisoires dans l'app** (« Texte provisoire… », « Éditeur — À compléter ») alors que les pages publiques `/terms`, `/privacy`, `/about` et `/contact` sont, elles, rédigées ;
2. des **pourcentages qui ne veulent pas dire ce qu'ils disent** (Observatoire : « 100 % » qui n'est que le taux du 1X2, badge « Précision Haute » sur une configuration à 0 % de réussite) ;
3. des **parcours morts** (lignes de match non cliquables, réglages « Bientôt disponible », alertes sans issue) et un **suivi de configuration qui enregistre une clé corrompue**.

Le socle est bon : sur mobile l'app ressemble à un vrai produit, la feuille de détail est bien pensée, les avertissements « échantillon faible / ROI non garanti » sont présents et honnêtes. Il manque la dernière passe de rigueur.

---

## 2. Constats bloquants (à traiter avant toute mise en avant)

| # | Constat | Statut | Preuve |
|---|---|---|---|
| B1 | **Mentions légales provisoires dans l'app** : CGU, Confidentialité, Jeu responsable et À propos affichent « Texte provisoire, à remplacer par le texte juridique validé. » ; Mentions légales affiche « Éditeur — À compléter. Hébergeur — À compléter. » | **PARTIEL** | `site/modules/views/profil.js:11` et `:22`. En revanche, les pages publiques `/terms`, `/privacy`, `/about`, `/contact` servies en production **ne contiennent plus** « Draft… » ni « À compléter » (vérifié par requête HTTP et par `site/legal.js`). |
| B2 | **« Meilleure configuration 100 % »** en héros de l'Observatoire : c'est le taux du **seul marché Résultat (1X2)**, calculé sur 4 matchs, alors que le ROI de cette configuration est **−17,9 %**. | **CONFIRMÉ** | `server.js:2229` calcule `hits` sur `labOutcomeFor('1x2', …)` ; `server.js:2254` expose ce taux. `labV2.js:106` prend la configuration de taux maximal et `:107` l'affiche seule, sans ROI ni mention du marché. Données du 3/12 : `1 \| Non \| 1 \| G2`, 4 matchs, taux 100 %, Brier 0,149, ROI −17,9 %. |
| B3 | **« Précision » ne décrit pas le pourcentage affiché à côté** : le `%` est le taux de réussite 1X2 ; le badge Haute/Moyenne/Faible **et la jauge** viennent du Brier (calibration). Une configuration à **0 %** est donc étiquetée **« Précision Haute »**. | **CONFIRMÉ, reformulé** | `site/modules/ui/metrics.js:25` : `pl(br)` = Haute ≤ 0,20, Moyenne ≤ 0,23, sinon Faible ; `:27` : la jauge `pg(br)` est aussi dérivée du Brier. `labV2.js:66` affiche `c.n signaux · Précision {pl(c.br)}` puis `pct(c.t)` dans la colonne de droite. Données : une configuration à 2 matchs, taux 0 %, Brier 0,125 → « Précision Haute », ROI −17,45 %. |
| B4 | **Lignes de match non interactives** dans l'onglet Matchs : `div`, curseur `auto`, pas de `tabindex`, aucun gestionnaire. 237 lignes affichées, zéro exploitable. | **CONFIRMÉ** | `site/modules/views/labV2.js:41` : `<div class="row">` ; aucun `data-…` ni écouteur dans `app.js`. Vérifié en runtime : `DIV`, `cursor: auto`, `tabindex: null`, `role: null`. |
| B5 | **Suivre une configuration enregistre un suivi corrompu.** Le code de signature contient lui-même le séparateur vertical (`1 \| Non \| 1 \| G2`) et la valeur `data-fc` est découpée sur ce séparateur : la configuration est lue comme `cfg="1 "`, `mk=" Non "`, `lg=1`. La clé stockée devient `1 \| Non \|1`, le bouton reste « Suivre » et le suivi n'affiche aucun match. | **CONFIRMÉ** | `follows.js:14` (`fk` joint `cfg`, `mk` et `lg` avec ce séparateur), `app.js:213` (découpage de `d.fc`), `labV2.js:159` (`fbtn(c.code, null, …)`). Runtime : clé stockée `[{"k":"1 \| Non \|1","cfg":"1 ","mk":" Non ","lg":1,…}]`, bouton « Suivre » après validation, toast « Suivi ajouté. ». |

---

## 3. Constats majeurs (vérifiés)

### Données et cohérence

- **Le « Taux » est le taux 1X2, la carte décrit 6 marchés.** `CONFIRMÉ`. Preuve serveur (`server.js:2229`, `:2254`) et données du 3/12 pour `1 | Non | 1 | G2` : taux global 100 %, mais marchés 1X2 100 %, BTTS 25 %, Mi-temps 75 %, +/-1,5 75 %, +/-2,5 25 %, +/-3,5 25 %. Le chiffre en tête de carte et de fiche ne représente donc qu'une des six performances affichées ensuite (le 1X2), pas la performance globale de la configuration.
- **« 1 signaux », « 0 signaux joués », « 1 matchs joués », « 1 marchés ».** `CONFIRMÉ`. `labV2.js:66` (`${c.n} signaux`), `:79` (`${x.n} signaux joués`), `:137` (`${x.n} matchs joués`), `:41` (`${m.marches} marchés`). Aucune règle de pluriel.
- **Codes de ligue non ISO et ambigus.** `CONFIRMÉ`, avec la cause exacte : `site/modules/data.js:83` fabrique l'initiale en prenant **les deux premières lettres du nom de la ligue** (`short: (name.match(/[A-Za-zÀ-ÿ]/g) || []).slice(0, 2).join('').toUpperCase()`). D'où `GE` pour Germany **et** Georgia, `PO` pour Poland **et** Portugal, `DE` pour Denmark, `SP` pour Spain, etc. Ce ne sont pas des codes pays mais des initiales de nom.
- **Noms de ligues non traduits en FR.** `CONFIRMÉ`. `labV2.js:79` et `:97` affichent `x.name` / `l[0]` bruts (`ENGLAND: Premier League`, `ITALY: Coppa Italia`), et le pays est déjà dans la pastille à côté.
- **Deux formats de date.** `CONFIRMÉ`. Puces de date : `labV2.js:98` affiche `m.tm`, soit `date.slice(5)` (`12-04`) construit en `data.js:349`. En-têtes de groupe : `labV2.js:55` utilise `dateFmt(..., { weekday:'long', day:'numeric', month:'long' })` (`vendredi 4 décembre`).
- **Nombres non formatés.** `CONFIRMÉ`. `labV2.js:39` insère `m.b` brut (`47.85`). `f3()` force la virgule (`metrics.js:24`) y compris en anglais, où le Brier s'affiche `0,208`.
- **« 38 matchs à venir » vs « Matchs · 223 ».** `PARTIEL — ce n'est pas une contradiction`. Les deux valeurs viennent de la même liste : `labV2.js:110` (`lab().matches.length`) et `:113` (`up` = matchs sans score). 223 = total, 38 = sous-ensemble à venir. Le vrai défaut est l'**absence de libellé du total** et le plafond de 500 (voir C38).
- **Badges de marché non uniques.** `CONFIRMÉ`. `labV2.js:72` : `esc(mkt(m)[0])` prend la première lettre du libellé. « Plus de 1,5 » et « Plus de 2,5 » → `P` ; « Moins de 3,5 » et « Mi-temps » → `M`.
- **Seuils de « Précision » incohérents en apparence.** `CONFIRMÉ`, et c'est bien un problème de libellé, pas de calcul : 69 % (Brier 0,172) = Haute ; 71 % (Brier 0,273) = Faible. Les deux mesures sont différentes ; le mot « Précision » est le seul affiché.

### Parcours

- **Observatoire sans état d'URL.** `CONFIRMÉ`. Aucun `history`, `location.hash` ou route dans `app.js` ; les onglets ne changent que `state.lseg` (`app.js:202`). Runtime : URL `/` après navigation.
- **Mur de filtres.** `CONFIRMÉ`. `labV2.js:97` rend un bouton par ligue (64 le 3/12 au soir, 59 lors de l'audit initial), `:98` 6 boutons de date (jusqu'à 24 prévus par le code), sans recherche. Deux filtres s'appellent « Tous » (statut) et « Toutes » (ligue).
- **Fiche de suivi empilée.** `CONFIRMÉ` pour l'empilement (z-index 50/51, `style.css:71-72`) ; **ÉCHEC de la v1 sur Échap** : `sheet.js:9-12` ferme bien `#fcard` quand `body.fo` est présent, et le runtime le confirme (`foAfterEsc: false`). Le ✕ existe aussi (`follows.js:97`).
- **Suivi de configuration corrompu.** `CONFIRMÉ`. Le bouton « Suivre » d'une fiche passe `c.code` à `fbtn` (`labV2.js:159`), `fk` joint `cfg|mk|lg` avec `|` (`follows.js:14`), et le clic décode `d.fc.split('|')` (`app.js:213`). Comme le code contient ` | `, le découpage casse : `1 | Non | 1 | G2|*|*` donne `cfg="1 "`, `mk=" Non "`, `lg=1`. Runtime : la clé enregistrée est `1 | Non |1`, le bouton reste « Suivre » et la fiche affiche « 0 match à venir concerné » pour une configuration qui en a 4. Le même défaut touche le raccourci « Meilleure configuration » de « Mes suivis » (`follows.js:137`).
- **Poignée de glissement décorative.** `CONFIRMÉ`. `.grab` est un simple `div` (`sheet.js:25`) ; aucun `touchstart`/`pointerdown`/`pointermove` dans `site/` (recherche exhaustive).
- **Aucun bouton fermer sur les feuilles Configuration / Marché / Ligue.** `CONFIRMÉ`. `openSheet` injecte seulement `<div class="grab">` + contenu (`sheet.js:25`) ; runtime : 0 bouton de fermeture dans `#sh`. Seuls le fond, Échap et le ✕ de la couche de suivi ferment.
- **Réglages morts.** `CONFIRMÉ`. Fuseau horaire et support tombent dans `toast('Bientôt disponible.')` (`app.js:285`) ; export → toast promettant un envoi Telegram (`app.js:282`) ; alertes : `GET /api/v2/alertes` renvoie 401 « Authentification Telegram requise. » (`server.js:1613`) et `app.js:151-163` n'affiche que l'erreur, sans CTA de connexion.
- **Écarts, carte vs fiche.** `CONFIRMÉ` et expliqué. La carte Alaves–Espanyol affiche `BTTS +0,3` (Betfair 50,3 / Polymarket 50,0 / spread 1 → net 0,3). La fiche (`/api/v2/ecarts/exec::alaves_vs_espanyol::btts::Oui`) renvoie pour le même marché Polymarket **50,5** et **aucun spread** ; l'adaptateur calcule alors `e = 50,3 − 50,5 = −0,2` et `n = e` faute de spread (`data.js:90-91`). D'où `−0,2` au lieu de `+0,3`, et `spread — pts` sur tous les marchés sans spread.
- **Bilan.** `CONFIRMÉ` pour l'écart de dénominateurs : « 42 % confirmés » vient du résumé serveur (`src/apiV2.js:258-259`), tandis que « 9 · 45 % » est recalculé sur la liste de la période (`ecarts.js:44,48`). Les deux chiffres sont exacts mais ne portent pas sur la même population. En revanche, **Brier Betfair = Polymarket = 0,208 n'est pas un bug** : les valeurs sont 0,2083 et 0,2085, arrondies à 3 décimales ; et **7 j / 30 j / Tout identiques n'est pas un bug** : l'API ne contient que des résultats du 3 décembre, donc les trois périodes couvrent le même ensemble.
- **Résultats : doublons Tottenham.** `CONFIRMÉ`, avec la cause. Deux lignes pour le même match : `Tottenham Hotspur – Fulham` (source ESPN, `espn:401878749`) et `Tottenham – Fulham` (source Observatoire, `lab:ht3BKPnp`). La jointure de `data.js:243-245` compare les noms normalisés et ne rapproche donc pas `tottenham hotspur` de `tottenham` ; l'interface affiche les deux, sans indiquer la source.

### Interface et accessibilité

- **Desktop non exploité.** `CONFIRMÉ`. `style.css:18` : `#app{max-width:560px}`. Runtime 1440 px : `app = 560`, barre d'onglets `532`, lignes `532`.
- **Barre d'onglets à l'étroit.** `CONFIRMÉ`. À 390 px, « Configurations » fait **132 px** de large, les trois autres **74,7 px** ; toute la barre fait **55,2 px** de haut. « Matchs · 237 » (≈ 75 px de contenu pour 58,7 px utiles) passe sur deux lignes, et les boutons sont étirés à la hauteur du plus haut.
- **Sémantique absente.** `CONFIRMÉ`. Runtime : `role=tab` = 0, `role=tablist` = 0, `h2` dans `#app` = 0, un seul `h1` (logo). Les titres de section sont des `<b>` (`labV2.js:117`, `:189`, `:202`).
- **Feuilles : focus et libellés.** `PARTIEL`. Le focus **est** déplacé dans la feuille (`sheet.js:29`, runtime `activeElement = SECTION#sh`) et restauré à la fermeture (`:32-37`) ; il n'est en revanche **pas piégé**, n'est pas posé sur le titre, et l'`aria-label` reste générique (`app.js:248-250` : « Configuration », « Marché », « Ligue »), pas le nom de l'objet.
- **Contrastes.** `CONFIRMÉ` par mesure axe en prod (31 nœuds sur l'accueil). Les couleurs fixes de `KNOWN_LEAGUES` (`data.js:65-75`), utilisées pour les pastilles d'initiales de l'Écarts et des Résultats, donnent en calcul WCAG : blanc sur LaLiga `#e0912a` = **2,54:1**, Serie A `#1e8e5a` = **4,14:1**, Bundesliga `#d6423a` = **4,47:1** ; pastille « Low » `#646a76` sur `#e6e8ee` (prod) = **4,44:1**. Les ratios 3,06/3,45/3,79 de l'audit v1 concernent des **pastilles d'initiales de ligue** (couleurs fixes ou `hsl` générées par hachage), pas des « badges pays ».
- **Cibles tactiles.** `CONFIRMÉ`. `.ib` = 38 px (`style.css:17`), `.chips button` ≈ 28 px (`style.css:57`), liens de pied de page en 12 px (`style.css:84`).
- **i18n.** `PARTIEL`. Vérifié en runtime avec `locale=en-US` : « Non » reste français dans la signature (`Result 1 · BTTS Non`) ; « signaux » et « matchs » restent français (`4 signaux`, `52 matchs upcoming`) ; « Tout » reste français dans le Bilan ; les dates « 3 déc. » restent françaises (`data.js:198`, `:260` utilisent `toLocaleDateString('fr-FR')`) ; « Mise fixe 1 u, hors frais. » (chaîne serveur) reste français ; les libellés de répartition donnent « Confirmeds / Rejecteds / Refundeds ». **Écarté** : « Delete my data? » en FR (le texte FR est bien « Supprimer mes données ? » ; la chaîne anglaise n'apparaît qu'en interface EN) ; et « l'anglais par défaut alors que `lang=fr` » (l'attribut `lang` est mis à jour dynamiquement, `app.js:41` ; l'anglais n'est que le repli quand la langue n'est pas supportée).

---

## 4. Points forts à ne pas casser

- Feuille de détail très lisible : titre, contexte, 3 tuiles (Taux / Précision / ROI), puis contenu. C'est le meilleur composant de l'app.
- Honnêteté méthodologique : « Échantillon faible : à interpréter avec prudence », « ROI non garanti », mention 18+ en pied de page.
- Vitesse : accueil ~57 Ko transférés, FCP ~500 ms, 237 nœuds DOM.
- Cohérence graphique et sobriété de la passe « quieter » : l'app ne crie pas, les niveaux restent lisibles.
- Filtre « Joués » : scores, mi-temps, « Confirmé / Infirmé », « vérifié » — l'onglet le plus prometteur du produit.

---

## 5. Passe approfondie : Observatoire

### 5.1 Ce qui est chargé

Appels observés : `/api/v2/ecarts?type=all`, `/api/v2/sources/status`, `/api/observatoire/performance`, `/api/observatoire/matches?limit=500&source=flashscore`, `/api/observatoire/configurations?minN=1`. Aucune erreur console.

**Volumétrie** : 19 configurations, 6 marchés, **64 ligues dans le filtre** (50 dans le classement par ligue) et **237 matchs** à la vérification du 3/12 au soir (l'audit initial, quelques heures plus tôt, avait relevé 59 ligues et 223 matchs : les données live bougent). 223 lignes / 26 575 px / 2 756 nœuds restent la mesure de référence de l'audit initial.

### 5.2 Structure de la page

- **En-tête permanent** : « Meilleure configuration » + « 100 % » + signature + « 4 signaux ». Ce bloc est rendu **sur les quatre onglets** (`labV2.js:106-110`, avant le `seg`), y compris Marchés et Ligues où il n'a plus de rapport avec la liste. C'est le premier élément vu et le plus gros chiffre de l'app.
- **Onglets** Configurations / Marchés / Ligues / Matchs · 237 : pas de rôle ARIA, indicateur actif uniquement visuel, compteur dans le libellé.
- **Tri** (Configurations seulement) : Taux / Précision / ROI / Volume. Il fonctionne (`labV2.js:58-63`), mais « Taux » n'est pas défini et « Précision » ne trie pas la même chose que le `%` affiché : il trie le Brier (`state.so === 'br'`).

### 5.3 Le problème central : trois mots pour deux mesures

| Élément affiché | Ce que l'utilisateur comprend | Ce que c'est réellement |
|---|---|---|
| « 100 % » (carte, fiche) | la configuration réussit à 100 % sur ses 6 marchés | le taux du seul marché **Résultat (1X2)** |
| Badge + jauge « Précision Haute / Moyenne / Faible » | niveau de réussite | qualité de **calibration** (Brier) |
| Le `%` collé au badge dans la carte | la même chose que « Précision » | le taux 1X2, sans rapport direct avec le badge |

Preuves relevées le 3 décembre :

- Configuration n°1 — « Taux 100 % », « Brier 0,149 », « ROI −17,9 % » ; détail par marché : 1X2 = 100 %, BTTS = 25 %, Mi-temps = 75 %, +/-1,5 = 75 %, +/-2,5 = 25 %, +/-3,5 = 25 %.
- Deux configurations à 69 % et 71 % : la première (Brier 0,172) est « **Haute** », la seconde (Brier 0,273) est « **Faible** ». La même échelle donne Haute en dessous de Faible.
- Une configuration à **0 %** de réussite (Brier 0,125, ROI −17,45 %) est étiquetée « Précision **Haute** ».
- Marché « BTTS » — « 64 % · Précision **Faible** » (Brier 0,2328) ; marché « Plus de 2,5 buts » — « 63 % · Précision **Moyenne** » (Brier 0,2195).

### 5.4 Configurations

- Liste triée par défaut sur le Taux : trois configurations à 100 % ouvrent la page, dont une à **1 signal** avec ROI « — », et la première a un ROI de −17,9 %. Le classement met donc en avant les échantillons les plus faibles (`state.so = 't'`, tri `b.t - a.t`).
- **La légende ROI n'est pas contredite** : `roiFrom()` masque le ROI sous 10 **paris cotés** (`metrics.js:32-37`), et un match peut coter jusqu'à 6 marchés. Une configuration à « 4 signaux » peut donc afficher un ROI si elle a 24 paris cotés. En revanche, le mot « signaux » désigne deux unités différentes (observations vs paris cotés) : c'est une collision de vocabulaire, pas une incohérence de calcul.
- « Précision : plus la jauge est pleine, plus les probabilités étaient justes (Brier dans le détail) » : la phrase décrit correctement le Brier ; elle ne dit pas que le `%` affiché à côté est un **taux**, d'où la confusion.

### 5.5 Marchés

- 6 cartes, cinq à « 185 signaux » et Mi-temps à 145. Ce n'est pas une erreur : `n` compte les observations où le marché est coté, et un match coté sur les six marchés ajoute 1 à chacun. Le dénominateur identique est attendu ; il mérite une phrase d'explication, pas une correction.
- Badges à une lettre non uniques (`P`, `M` en double) — `labV2.js:72`.
- Pas de tri, pas de filtre, pas de lien direct vers les configurations concernées autrement qu'en ouvrant la fiche.

### 5.6 Ligues

- Tri par Taux : les ligues à 100 % avec 1 à 3 signaux remontent en tête. À la vérification du 3/12 au soir, aucune des 50 lignes du classement par ligue n'était à 100 % (237 matchs), mais le mécanisme est structurel : tri `t` décroissant puis `n` décroissant, sans seuil minimal (`labV2.js:76-79`). La page ne dit pas « échantillon trop faible pour conclure », contrairement à la fiche (`labV2.js:117`).
- « 1 signaux joués · 0 à venir · Précision Moyenne » : faute de pluriel + badge Brier sans rapport avec le `%` affiché à côté.
- Noms longs (« WORLD: World Cup Women - Qualification - Promotion Group ») sur 4 lignes, qui écrasent le pourcentage.
- Aucune recherche, aucun tri par volume malgré l'existence de l'onglet.

### 5.7 Matchs

- **Les lignes ne sont pas cliquables** : `div.row` (`labV2.js:41`), curseur `auto`, pas de `tabindex`, pas de gestionnaire. Le contenu existe (score, mi-temps, Confirmé/Infirmé, « vérifié ») mais on ne peut pas l'ouvrir depuis l'Observatoire.
- **Colonne de droite** : `47.85 / — %` puis `1`. Décodage exact : `m.b` = probabilité du favori 1X2 (`data.js:345`), `m.p` est **toujours `null`** (`data.js:355`), donc le second terme est toujours « — » ; le `1` du dessous est le **libellé du favori** (`m.fav`, `labV2.js:39`), pas un compteur de marchés. Trois informations sans libellé.
- **Filtres** : Tous / À venir / Joués fonctionnent ; 64 boutons de ligue et 6 boutons de date sont affichés à plat (`labV2.js:97-98`). « Toutes » n'ouvre pas un menu : il affiche le même mur de pastilles.
- **Date** : puces `12-04`, `12-03`… contre en-têtes « vendredi 4 décembre ».
- **Pagination** : 20 lignes puis « Afficher les 237 autres », fonctionne ; l'état n'est pas conservé au rechargement.
- **Compteur** : « Matchs · 237 » utilise `lab().matches.length`, alimenté par un appel plafonné à 500 (`data.js:303`). Au-delà de 500 observations, le compteur under-counte le total renvoyé par l'API (`total`).
- Doublons de noms absents sur cet échantillon (vérifié sur les 237).

### 5.8 Feuilles de détail

- Bonne base : `role=dialog`, `aria-modal=true`, tuiles de synthèse, avertissements.
- **Pas de bouton fermer** sur Configuration / Marché / Ligue (`sheet.js:25`). Sur mobile, seul Échap (clavier) ou le clic sur le fond ferme.
- **Poignée de glissement inerte** : aucun gestionnaire de glissement dans tout `site/`.
- **`aria-label` générique** (« Ligue », « Configuration ») au lieu du nom de l'objet ; focus déplacé sur la feuille mais non piégé, et posé sur le conteneur plutôt que sur le titre.
- **Couche de suivi** : « Suivre » ouvre « Réglages du suivi » ; **Échap la ferme bien** (`sheet.js:9-12`, runtime `foAfterEsc: false`). En revanche, après enregistrement d'une **configuration**, le bouton de la fiche reste « Suivre » : la clé stockée est corrompue par le séparateur `|` (B5), et `state.re` n'est pas armé pour les fiches ouvertes depuis la liste.
- Fiche Configuration : les 6 marchés sont détaillés et la signature est décodée par `lbl()` (`labV2.js:17-23`) : `1 | Non | 1 | G2` devient « Résultat 1 · BTTS Non · Mi-temps 1 · Plus de 1,5 · Moins de 2,5 · Moins de 3,5 buts ». **G1–G4 sont donc explicités** (et le glossaire les définit aussi) : le constat v1 est écarté.

### 5.9 Desktop

- `#app` = **560 px**, contenu = **532 px** sur 1440 px. En-tête et pied de page occupent toute la largeur : la page ressemble à une app mobile posée au centre d'un écran vide.
- Les noms de ligue se replient dans une colonne étroite ; la colonne de droite reste collée au bord.

### 5.10 Navigation et état

- Les quatre onglets restent sur `/` : impossible de partager « la page Ligues », de revenir en arrière ou de recharger sans perdre le contexte (retour systématique sur Écarts).
- Le compteur « Matchs · N » ne suit pas les filtres, ce qui est normal (total vs liste filtrée) mais n'est pas libellé comme tel.

---

## 6. Liste des corrections

### P0 — bloquant, avant toute communication

- [ ] **C01 — Terminer les textes légaux dans l'app.** Les pages publiques sont faites ; il reste les feuilles Profil (CGU, Confidentialité, Jeu responsable, À propos) et les mentions légales (éditeur + hébergeur). *Preuve : `profil.js:11,22`.* *Attendu : aucun « Texte provisoire… », aucun « À compléter ».* `PARTIEL`
- [ ] **C02 — Redéfinir le héros de l'Observatoire.** Ne plus afficher « Meilleure configuration 100 % » sans contexte. *Preuve : `labV2.js:106-109`, `server.js:2229/2254`.* *Attendu : taux + ROI + nombre de matchs + marché, ou suppression du bloc.* `CONFIRMÉ`
- [ ] **C03 — Renommer et séparer les indicateurs.** Un seul mot par notion : « Taux de réussite 1X2 » (%), « Calibration » (Brier + niveau), « ROI simulé ». *Preuve : `metrics.js:25-27`, `labV2.js:66`.* *Attendu : plus de badge « Précision Haute » sur une carte à 0 % ; seuils affichés.* `CONFIRMÉ`
- [ ] **C04 — Rendre les lignes de match cliquables** ou les présenter comme non interactives. *Preuve : `labV2.js:41`.* *Attendu : clic et Entrée ouvrent la fiche du match ; curseur main ; focus visible.* `CONFIRMÉ`
- [ ] **C40 — Réparer le suivi de configuration.** Changer le séparateur de `fk`/`data-fc` (ou passer `cfg`, `mk`, `lg` dans des attributs distincts), migrer les clés corrompues déjà stockées, et re-rendre la fiche après enregistrement (`state.re`). *Preuve : `follows.js:14`, `app.js:213`, `labV2.js:159` ; runtime B5.* *Attendu : la clé stockée contient le code complet ; le bouton passe à « Suivi ▾ » ; le suivi retrouve ses matchs.* `CONFIRMÉ`

### P1 — majeur, cohérence et finition

- [ ] **C05 — Libeller le « Taux » comme taux 1X2** (ou l'aligner sur les 6 marchés). *Preuve : `server.js:2229`, données 100 % vs 25–75 %.* `CONFIRMÉ`
- [ ] **C06 — Pluriels.** « 1 signal », « 0 signal joué », « 1 match joué », « 1 marché ». Partout (cartes, fiches, ligues, marchés, pied de page). *Preuve : `labV2.js:41,66,79,137`.* `CONFIRMÉ`
- [ ] **C07 — Codes de ligue uniques.** Ne plus dériver l'initiale des deux premières lettres du nom. *Preuve : `data.js:83` ; collisions `GE`, `PO`.* *Attendu : deux ligues différentes n'ont jamais la même pastille.* `CONFIRMÉ`
- [ ] **C08 — Localiser les noms de ligues** (ou assumer l'anglais et le dire). *Preuve : `labV2.js:79,97`.* `CONFIRMÉ`
- [ ] **C09 — Un seul format de date.** Choisir `4 déc.` / `vendredi 4 décembre` et l'appliquer aux puces, en-têtes et lignes. *Preuve : `labV2.js:98` (`12-04`) vs `:55`.* `CONFIRMÉ`
- [ ] **C10 — Un seul format de nombre.** Virgule décimale en FR, point en EN ; jamais `47.85` brut. *Preuve : `labV2.js:39`, `metrics.js:24`.* `CONFIRMÉ`
- [ ] **C11 — Nommer les valeurs des lignes de match.** `47.85 / — %` = probabilité du favori 1X2 / probabilité Polymarket (toujours absente) ; `1` = favori. *Preuve : `data.js:345,355`, `labV2.js:39`.* *Attendu : libellés ou infobulles.* `CONFIRMÉ`
- [ ] **C12 — Libeller le dénominateur des matchs** : « 237 matchs couverts · 52 à venir » plutôt que deux nombres non rattachés. *Preuve : `labV2.js:110,113`.* `PARTIEL`
- [ ] **C13 — Dédoublonner les badges de marché** (`P`, `M` en double) : initiales uniques ou icônes distinctes. *Preuve : `labV2.js:72`.* `CONFIRMÉ`
- [ ] **C14 — Rendre l'Observatoire adressable.** URL par onglet (`#/observatoire/ligues`, `?tab=matches`…), restauration au rechargement, bouton retour. *Preuve : `app.js:202`, aucun `history`.* `CONFIRMÉ`
- [ ] **C15 — Réduire le mur de filtres.** Recherche + liste déroulante pour les ligues ; dates en une rangée scrollable. *Preuve : `labV2.js:97-98`.* `CONFIRMÉ`
- [ ] **C16 — Renommer les filtres** : « Tous les matchs » / « À venir » / « Joués » et « Toutes les ligues ». *Preuve : `labV2.js:95,97`.* `CONFIRMÉ`
- [ ] **C17 — Bouton fermer visible sur toutes les feuilles** + fermeture par glissement réellement fonctionnelle (ou supprimer la poignée). *Preuve : `sheet.js:25`, aucun gestionnaire de glissement.* `CONFIRMÉ`
- [ ] **C19 — Focus et libellés des feuilles.** Focus sur le titre, piège de focus, `aria-label` = nom de l'objet. *Preuve : `sheet.js:26,29` ; `app.js:248-250`.* `PARTIEL`
- [ ] **C20 — Sémantique des onglets** : `role=tablist/tab`, `aria-selected`, navigation aux flèches ; titres de sections en `h2`. *Preuve : runtime 0 rôle, 0 `h2` dans `#app`.* `CONFIRMÉ`
- [ ] **C21 — Desktop** : deux colonnes (liste + détail) ou colonne élargie. *Preuve : `style.css:18` ; runtime 560/532 sur 1440.* `CONFIRMÉ`
- [ ] **C22 — Barre d'onglets** : ne plus casser les libellés à 390 px. *Preuve : runtime ; « Configurations » 132 px, les trois autres 74,7 px, hauteur 55,2 px ; « Matchs · 237 » sur deux lignes.* `CONFIRMÉ`
- [ ] **C23 — Contrastes** : pastilles de ligue (LaLiga 2,54:1, Serie A 4,14:1, Bundesliga 4,47:1), pastilles « Low » (4,44:1 en prod), thème sombre. *Attendu : 4,5:1 sur le texte.* `CONFIRMÉ`
- [ ] **C24 — Cibles tactiles ≥ 44 px** : icônes d'en-tête 38 px, filtres ~28 px, liens de pied de page 12 px. *Preuve : `style.css:17,57,84`.* `CONFIRMÉ`
- [ ] **C25 — Réglages morts** : fuseau horaire, contact support, export, alertes Telegram. *Preuve : `app.js:282,285`, `server.js:1613`.* *Attendu : fonctionnel, ou retiré/désactivé avec explication et CTA.* `CONFIRMÉ`
- [ ] **C26 — i18n** : traduire « Non », « signaux », « matchs », « Tout », les dates `3 déc.` en EN, « Mise fixe 1 u… », et corriger « Confirmeds / Rejecteds / Refundeds ». *Preuve : runtime EN ; `data.js:198,260` ; `i18n.js`.* `PARTIEL`
- [ ] **C27 — Écarts : carte vs fiche.** Aligner la valeur Polymarket et le spread entre `/ecarts` et `/ecarts/:id`, ou ne pas recalculer un « net » sans spread. *Preuve API : carte 50,0/spread 1/net +0,3 ; fiche 50,5/spread absent/net −0,2.* `CONFIRMÉ`
- [ ] **C28 — Bilan** : réconcilier « 42 % confirmés » (résumé global) et « 9 · 45 % » (liste de la période), ou libeller les deux populations. *Preuve : `src/apiV2.js:258-259`, `ecarts.js:44,48`.* `PARTIEL`
- [ ] **C29 — Résultats** : dédoublonner le même match vu par ESPN et l'Observatoire, ou afficher la source. *Preuve : `Tottenham Hotspur` (`espn:…`) et `Tottenham` (`lab:…`).* `CONFIRMÉ`
- [ ] **C37 — Corriger la politique de confidentialité.** Elle cite trois clés `truevalue.followed`, `truevalue.onboarding`, `truevalue.labCompare` qui **n'existent pas** ; les clés réelles sont `tv_fw2`, `tv_mf`, `tv_pf` (`state.js:21`). Elle dit aussi que le jeton de session est « conservé en mémoire » alors qu'il est écrit dans `sessionStorage` sous `truevalue.session` (`api.js:3-16`). *Preuve : `legal.js:74,81`.* `CONFIRMÉ`
- [ ] **C38 — Compteur « Matchs » fiable.** Utiliser `matchRes.total` renvoyé par l'API au lieu de `matches.length`, plafonné à 500. *Preuve : `data.js:303`, `labV2.js:110`.* `CONFIRMÉ`

### P2 — polish

- [ ] **C33 — Avertissement « échantillon faible » sur les listes** (Ligues à 100 % sur 1–3 signaux), pas seulement dans la fiche. *Preuve : `labV2.js:117`.* `CONFIRMÉ`
- [ ] **C34 — Tri par défaut des Configurations** : pondérer par volume ou avertir que les 100 % à 1–2 matchs ouvrent la liste. *Preuve : `labV2.js:58-63,106`.* `CONFIRMÉ`
- [ ] **C35 — Expliquer le dénominateur « 185 signaux »** identique sur cinq marchés (un match coté sur six marchés compte 1 dans chacun). *Preuve : `server.js` `perMarket`.* `PARTIEL` (documentation, pas un bug)
- [ ] **C36 — 404/robots/sitemap/manifest.** `/robots.txt` et `/sitemap.xml` renvoient 404, aucun `link rel=manifest`, 404 JSON brute. Impact limité par `noindex,nofollow`, mais à traiter avant un lancement public. *Preuve : requêtes HTTP, `index.html`.* `CONFIRMÉ`
- [ ] **C39 — Fuseau horaire des groupes de dates.** `data.js:348` crée la date à `T00:00:00Z`, puis `dateFmt` l'affiche en heure locale (`labV2.js:55`) : à l'ouest d'UTC, un match du 4 s'affiche sous « 3 décembre ». *Preuve : code ; non observé en France.* `CONFIRMÉ (code)`

---

## 7. Constats écartés après lecture du code

Ces points figuraient dans la v1 ; le code ou l'API les infirme. Ils sont retirés de la liste de corrections pour ne pas faire perdre de temps à l'équipe.

| Constat v1 | Pourquoi il est écarté |
|---|---|
| « Échap ne ferme pas la couche Réglages du suivi » (C18 de la v1) | `sheet.js:9-12` ferme `#fcard` si `body.fo` ; vérifié en runtime : après Échap, `foAfterEsc = false`. Le ✕ existe aussi (`follows.js:97`). |
| « Focus laissé sur `<body>` » (C19) | `sheet.js:29` appelle `sheet.focus()` ; runtime : `activeElement = SECTION#sh`. Le défaut réel est l'absence de piège et de focus sur le titre. |
| « La légende ROI contredit les ROI affichés à 2 et 4 signaux » | `roiFrom()` seuille sur `staked` (paris cotés), pas sur `n` (matchs). « 4 signaux » peut valoir 24 paris cotés. C'est une ambiguïté de vocabulaire, traitée en C03, pas une contradiction. |
| « G1–G4 jamais explicités dans la fiche » (C30) | `lbl()` (`labV2.js:17-23`) développe `G2` en « Plus de 1,5 · Moins de 2,5 · Moins de 3,5 buts » ; le glossaire les définit aussi. Runtime : la ligne développée est bien affichée. |
| « La légende du pied de page ne décrit pas la même chose que le tri Précision » (C31) | Les deux parlent du Brier : le tri `br` trie `c.br`, la légende décrit la jauge Brier. Le décalage est avec le `%`, déjà couvert par C03. |
| « Badges Confirmé / vérifié : casse incohérente » (C32) | « Confirmé » est un badge de résultat, « vérifié » un marqueur factuel en ligne. Ce n'est pas un défaut. |
| « La jauge en % est le taux de réussite » | La jauge `mb` est calculée sur le Brier (`metrics.js:27`) ; le `%` est affiché séparément (`pct(c.t)`). Reformulé dans B3. |
| « Le second chiffre des lignes de match est un compteur de marchés/signaux » | C'est le libellé du favori 1X2 (`m.fav`, `labV2.js:39`). Le second terme `m.p` est toujours `null` (`data.js:355`). |
| « 38 matchs à venir contredit Matchs · 223 » | 223 = total, 38 = sous-ensemble sans score, issus de la même liste. Défaut de libellé, pas de calcul (C12/C38). |
| « Brier Betfair = Polymarket = 0,208 » | Valeurs réelles 0,2083 et 0,2085, arrondies à 3 décimales. Pas d'erreur ; le classement « qui était le plus juste » est juste peu discriminant. |
| « 7 j / 30 j / Tout donnent la même chose » | L'API ne contient que des résultats du 3 décembre : les trois périodes couvrent le même ensemble. Le code filtre bien par période (`src/apiV2.js:234-241`). |
| « Interface FR avec Delete my data? » | La feuille FR affiche « Supprimer mes données ? » ; la chaîne anglaise n'apparaît qu'en interface EN. |
| « L'anglais est la langue par défaut alors que `lang=fr` » | `applyStatic()` met `document.documentElement.lang` à la langue courante (`app.js:41`) ; l'anglais n'est que le repli quand ni Telegram ni le navigateur ne fournissent une langue supportée. |

---

## 8. Annexe — mesures vérifiées

| Mesure | Valeur | Source |
|---|---|---|
| Accueil | 57 Ko transférés, FCP ~500 ms, DCL ~1 078 ms, 237 nœuds | audit v1 |
| Observatoire › Configurations | 19 cartes | API 3/12 |
| Observatoire › Marchés | 6 marchés ; 185 signaux (145 pour Mi-temps) | API 3/12 |
| Observatoire › Ligues | 64 dans le filtre, 50 classées (59 à l'audit initial) | API 3/12 |
| Observatoire › Matchs | 237 matchs, 52 à venir (223 / 38 lors de l'audit initial) | API 3/12 |
| Lignes de match | `DIV`, `cursor:auto`, pas de `tabindex`, pas de `role` | runtime |
| Colonne desktop | 560 px (`#app`), 532 px (contenu) sur 1440 | runtime |
| Barre d'onglets mobile | « Configurations » 132 px, les trois autres 74,7 px ; 55,2 px de haut ; « Matchs · 237 » sur 2 lignes | runtime 390 px |
| Onglets ARIA | 0 `role=tab`, 0 `role=tablist` | runtime |
| Titres | 1 `h1` (logo), 0 `h2` dans `#app` | runtime |
| Feuille de détail | focus dans `#sh`, 0 bouton fermer, `aria-label` générique | runtime |
| Échap sur la couche de suivi | ferme (`foAfterEsc = false`) | runtime |
| Suivi d'une configuration | clé stockée `1 \| Non \|1` au lieu du code complet ; bouton reste « Suivre » | runtime |
| Axe (accueil) | 31 nœuds en échec de contraste | audit v1 |
| Contrastes calculés | LaLiga 2,54:1 · Serie A 4,14:1 · Bundesliga 4,47:1 · pastille Low 4,44:1 (prod) | WCAG |
| Bilan | 42 % (résumé) vs 9 · 45 % (liste) ; Brier 0,2083 / 0,2085 | API 3/12 |
| robots / sitemap / manifest | 404 / 404 / absent | HTTP |

---

## 9. Limites

- Audit et vérification faits sur la build du 3 décembre 2026. Les données live changent (compteur de matchs, ligues, configurations) : les chiffres datés restent des instantanés, les mécanismes de calcul, eux, sont vérifiés dans le code.
- Non testé : parcours authentifié Telegram, envoi réel d'alertes, export de données, comportement hors ligne, lecteurs d'écran réels.
- Le dépôt contient des modifications non commitées (`site/legal.js`, `site/modules/ui/metrics.js`, `site/style.css`, etc.). La production a été comparée aux fichiers : identiques pour les modules cités, sauf les couleurs de `metrics.js`. Les conclusions sur les contrastes portent sur la prod.
- Aucune conclusion sur la justesse statistique des calculs eux-mêmes : seules les incohérences **visibles ou démontrables dans le code** sont signalées.
