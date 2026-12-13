# Plan de correctif — ROI aux endroits où il manque en prod (2026-12-13)

Diagnostic : `debug_outputs/DIAGNOSIS.md`. Périmètre : **client uniquement**
(`site/modules/core.js`, `site/modules/views.js`). Aucun changement serveur /
Worker / payload : les données nécessaires (`roi_par_ligue.staked/profitUnits/
roiPct`, cellules performance) sont déjà servies en prod. Le seuil « ROI
affiché seulement à partir de 10 paris cotés » (`GLOSSARY.md`) est conservé
partout. **Aucune implémentation avant approbation explicite.**

## Correctif proposé (le plus petit)

### 1. ROI configuration×ligue : repli sur le ROI du périmètre déjà servi

Nouveau helper dans `site/modules/core.js` (même masque `roiFrom` existant) :

- `bestMarketRoi(c.par_ligue_marche?.[lg])` reste prioritaire quand un marché
  du périmètre est coté ≥ 10 fois (rendu « Meilleur marché : … » inchangé).
- Sinon, repli sur `roiFrom(c.roi_par_ligue?.[lg])` quand son `staked ≥ 10` :
  ROI du périmètre configuration×ligue (tous marchés), rendu en `ROI x %`
  simple et honnêtement distingué du « Meilleur marché » (pas de libellé
  « meilleur marché » dans ce cas).

Sites touchés (3 lignes chacun environ) :

- `views.js` `configLeaguesHtml` (fiche configuration → onglet Ligues) :
  `bestRoi: bestMarketRoi(...)` → helper ci-dessus.
- `core.js` `buildExplorerRows` groupe `cfg-lg` : `roi`/`roiLabel` via le
  helper (repli ⇒ `roiLabel = null`, le rendu affiche alors `ROI x %` au lieu
  de « ROI — »).
- `core.js` `followBestRoi` branche `cfg+lg` : même helper (corrige les
  suivis marge+ligue, structurellement privés de ROI).

Effet mesuré sur payload prod : lignes ligue avec ROI affichable —
complètes 1/429 → **200/429**, marges 0/3618 → **2309/3618** (le reste reste
« ROI — » au titre du seuil < 10 cotés, conforme au glossaire).

### 2. Explorer « Zone × Marché » : calculer le ROI au lieu de `null`

`core.js` `buildExplorerRows` groupe `zone-mk` : agréger les cellules déjà
chargées par zone×marché — `staked = Σ staked`, `profit = Σ profitUnits`
(cellules sans cote exclues par `simulatedRoi` côté serveur),
`roi = staked ≥ 10 ? profit/staked*100 : null`. Rendu inchangé
(`ROI x %` / « ROI — » selon le seuil). Aucun `roiLabel` (ce n'est pas un
meilleur marché, c'est le ROI du marché dans la zone).

### 3. Fiches ligue/zone : rendre le ROI déjà calculé des configurations

`views.js` `renderLeagueDetail` / `renderZoneDetail` : la liste des
configurations calcule déjà `bestRoi` par ligne mais ne l'affiche pas.
Ajouter `bestRoiHtml(x.bestRoi)` sous le taux (même ligne de template), avec
le repli du point 1 pour la fiche ligue (`roi_par_ligue[name]`) ; pour la
fiche zone, repli poolé côté client sur les ligues de la zone présentes dans
`c.roi_par_ligue` (Σ staked/profitUnits ≥ 10). Si les deux sont `null`, le
rendu actuel (« ROI — » via `roiHtml`) s'applique, cohérent avec le reste.

### 4. Explorer mobile (≤ 760 px) : ne plus masquer `.nn`

Découvert pendant la vérification navigateur du lot (point 6 du diagnostic) :
`site/style.css` masquait `.rm .nn` (échantillon + ROI des lignes Explorer)
sur téléphone. Correctif appliqué avec le lot approuvé, même symptôme :
`.rm .nn { grid-column: 1 / -1; text-align: left; }` en mobile, seul le rang
(`.ix`) reste masqué.

## Exclus explicitement

- Restaurer `par_ligue_marche` pour les marges côté serveur/Worker : revert
  de l'allègement `43c0a60` (payload +~7,8 Mio, risque Error 1102 en prod
  Worker). Inutile ici puisque `roi_par_ligue` suffit.
- Abaisser `MIN_ROI_STAKED` (10) : contraire au glossaire ; les « ROI — »
  des cellules à < 10 cotés (onglet Marchés, Marché×Ligue, tuile meilleur
  marché de 6/19 configurations) restent volontaires.
- Tout changement de payload, de collecte ou de seuils de données.

## Tests et vérification (avant tout déploiement)

1. Tests unitaires du helper et de l'agrégation zone×marché dans la suite
   existante (`test/dataOutcome.test.js` importe déjà les modules client) :
   cas meilleur marché présent, cas repli `roi_par_ligue`, cas < 10 cotés
   (doit rester `null`), marges (`par_ligue_marche = {}`).
2. `npm run build`, `npm run lint`, `npm test` (minimum du repo).
3. `npm run verify:ui` (rendu local) puis contrôle navigateur sur l'aperçu
   local : fiche configuration (onglet Ligues, marge incluse), Explorer
   `cfg-lg` et `zone-mk`, fiche ligue — ROI affichés là où staked ≥ 10.

## Déploiement (étape séparée, sur accord explicite uniquement)

Le correctif est dans `site/` : en prod Worker, `npm run worker:deploy`
publie les assets. Aucun commit/push/déploiement ne sera fait sans demande
explicite distincte du « corrige » (règle `AGENTS.md`). Le serveur Express
local sert le même `site/` : aucun redéploiement Render requis/possible
(service suspendu).

## Risque et retour arrière

Risque faible : changements d'affichage client, aucune donnée modifiée,
aucun nouvel appel réseau. Retour arrière = revert du commit client
(assets précédents) et redéploiement Worker. Savepoint recommandé avant
implémentation : un commit local du lot (sur demande explicite) ou, à défaut,
les fichiers `debug_outputs/` ci-joints comme trace du diagnostic.
