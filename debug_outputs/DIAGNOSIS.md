# Diagnostic — ROI non affiché à certains endroits en prod (2026-12-13)

Symptôme (utilisateur, précisé par question ciblée) : le **ROI** ne s'affiche
pas à certains endroits en prod (Mini App Telegram sur téléphone), alors qu'il
s'affiche ailleurs pour le même périmètre. Consigne : ignorer l'aperçu,
corriger la prod. Aucune valeur précise n'a été désignée par l'utilisateur ;
les endroits ont été trouvés par audit exhaustif des sites d'affichage du ROI
(`site/modules/views.js`, `site/modules/core.js`) contre les payloads prod
réels (`GET /api/lab/v2/configurations`, `/performance` sur
`https://truevalue.ratdepromo80.workers.dev`, vérifiés le 2026-12-13).

## État de la prod vérifié

- Prod = Worker Cloudflare `workers.dev` en ligne (`/api/health` 200,
  `/api/ready` 200). L'ancien Render répond 503 (suspendu, documenté).
- Assets prod **identiques** au dépôt HEAD (`index.html`, `app.js`,
  `style.css`, `modules/*`, hashes SHA-256 égaux) : pas un problème de
  déploiement ni de minification.
- Données prod plus récentes que le `data/` local (927 observations,
  2026-11-29 → 2026-12-13, 610 vérifiées) : les endpoints configurations /
  performance / matches / patterns répondent 200 avec des payloads complets.
- Parcours navigateur prod complet (Playwright, viewport mobile) : Accueil,
  Explorer, fiches configuration/ligue/zone/marché/match affichent leurs
  valeurs, sans erreur JS ni HTTP ≥ 400 (hors `/api/v2/alertes` 401 anonyme,
  attendu). `PAYMENTS_ENABLED` est désactivé en prod : le verrou Pro n'est
  pas la cause.

## Les endroits où le ROI manque en prod (preuves)

Simulation exacte des fonctions client (`roiFrom` : ROI affiché seulement si
`staked ≥ 10`, `GLOSSARY.md` « ROI simulé » ; `bestMarketRoi` : meilleur
marché parmi ceux cotés ≥ 10 fois) sur les payloads prod :

### 1. Fiche configuration → onglet « Ligues » : « ROI — » sur 100 % des lignes (ou presque)

- Configurations complètes : **428 lignes ligue sur 429** affichent « ROI — »
  (`configLeaguesHtml`, `views.js:599,611`).
- Marges (97) : **3618 lignes sur 3618** affichent « ROI — ».
- Cause structurelle double :
  - Pour les marges, `par_ligue_marche` vaut `{}` dans le payload prod
    (allègement assumé du commit `43c0a60` anti-limites Worker : 7,8 Mio).
    `bestMarketRoi(c.par_ligue_marche[lg])` est donc toujours `null`, même
    pour une ligue à 31 matchs dans la marge.
  - Pour les configurations complètes, le meilleur marché **par ligue**
    exige un marché coté ≥ 10 fois *dans cette ligue et cette configuration* :
    sur les 3 seules lignes ligue à n ≥ 10, les marchés sont à 9, 9, 6, 9, 9, 9
    paris cotés (ou 5,5,4…) → aucun ne franchit le seuil.
- Pourtant le payload contient déjà, pour chaque ligue, le ROI du périmètre
  configuration×ligue (`roi_par_ligue[lg].staked / profitUnits / roiPct`),
  calculable : **200/429 lignes complètes et 2309/3618 lignes de marges ont
  `staked ≥ 10`**. Le client ne l'utilise jamais à cet endroit.

### 2. Explorer → « Config. × Ligue » : même « ROI — »

`buildExplorerRows` groupe `cfg-lg` (`core.js:776-780`) calcule le ROI
uniquement via `bestMarketRoi(c.par_ligue_marche[name])` : 428/429 lignes à
`null`, alors que `roi_par_ligue` (même ligne) porte `staked/roiPct`.

### 3. Explorer → « Zone × Marché » : ROI toujours absent, en dur

`buildExplorerRows` groupe `zone-mk` (`core.js:787-805`) met `roi: null`
**en dur**, alors que les cellules performance × ligue déjà chargées portent
`roi_indicatif.staked/profitUnits/roiPct` par ligue×marché : un ROI
zone×marché pondéré (Σ profitUnits / Σ staked) est calculable côté client.

### 4. Fiches ligue et zone → liste des configurations : ROI calculé puis jeté

`renderLeagueDetail` (`views.js:773`) et `renderZoneDetail`
(`views.js:724`) calculent `bestRoi` pour chaque configuration, mais le
template de la liste (`views.js:788` et `:746`) ne rend que le taux : le ROI
n'apparaît tout simplement pas à cet endroit.

### 5. Suivis « configuration (marge) + ligue » : ROI toujours « — »

`followBestRoi` (`core.js:690`) : pour un suivi `cfg+lg` dont la configuration
est une marge, `par_ligue_marche` est `{}` → `null` systématique dans
« Mes suivis », alors que `roi_par_ligue` est disponible.

### 6. Explorer sur téléphone (≤ 760 px) : ROI masqué par CSS, tous groupes confondus

Trouvé pendant la vérification du correctif (navigateur mobile 390 px) :
dans la media query `max-width: 760px`, `.rm .nn { display: none }`
(`site/style.css`) masquait toute la colonne `.nn` des lignes Explorer —
or `.nn` porte à la fois l'échantillon et le ROI (`ledRow`,
`views.js:352`). Sur téléphone Telegram, le ROI simple (`ROI x %` ou
« ROI — ») des groupes sans « meilleur marché » (Marché, Marché×Ligue,
Config.×Marché, Config.×Ligue, Zone×Marché) était donc **entièrement
invisible**, alors qu'il s'affiche en aperçu desktop — exactement le
symptôme « la valeur ne s'affiche pas en prod ». L'intro d'Explorer promet
pourtant « échantillon, taux, précision et ROI simulé » sur chaque ligne.
Correctif : `.nn` affichée pleine largeur sous le titre en mobile
(`grid-column: 1 / -1`), seul `.ix` (rang) reste masqué.

## Ce qui n'est pas un bug (seuil du glossaire, staked < 10)

À ne pas « corriger » sans décision produit explicite contraire au glossaire :

- Onglet Marchés d'une fiche : 36/113 cellules (complètes) et 104/582
  (marges) en « ROI — », toutes avec `n < 10` (0 cas avec `n ≥ 10`).
- Explorer Marché × Ligue : 289/485 cellules en ROI absent, 0 cas avec n ≥ 20.
- Tuile « Meilleur marché » absente : 6/19 configurations complètes et 17/97
  marges n'ont aucun marché coté ≥ 10 fois.

## Catégorie de cause

Affichage client, pas données ni runtime : les payloads prod contiennent les
ROI de périmètre (`roi_par_ligue`, cellules performance), mais trois sites
client (**1, 2, 5**) ne lisent que `par_ligue_marche` — structurellement vide
pour les marges (allègement Worker `43c0a60`) et presque toujours sous le
seuil de 10 cotés par marché à ce périmètre fin —, un site (**3**) met le ROI
à `null` en dur, et un site (**4**) calcule le ROI sans le rendre.

## Conséquence pour le correctif

Le plus petit correctif sûr est **client-only** : aucun changement de payload
(ni de la charge Worker, ni du serveur Express), réutilisation de données déjà
servies en prod, seuil de 10 paris cotés conservé partout. Détail dans
`debug_outputs/PATCH_PLAN.md`. Aucun code modifié avant approbation explicite.
