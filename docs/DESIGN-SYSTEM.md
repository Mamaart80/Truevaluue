# Système de design — Truevalue

> **Note (2026-12-23) : ce système « calme » n'est plus appliqué.** À la
> demande de l'utilisateur, le site est revenu à l'esthétique « stade »
> (fond terrain clair, en-tête noir, vert volt, titres Barlow Condensed
> italique gras, bordures encre, angles nets). La section « SYSTÈME DE
> DESIGN — étape 2 » a été retirée de `site/style.css` ; seules les
> classes ajoutées après la refonte (fiche match, chiffres comparés,
> état Pro) sont couvertes par un bloc de compatibilité en fin de
> feuille, dans le style « stade ». Ce document reste comme archive.

Référence de l'étape 2 de la refonte. Le code vit à la fin de
`site/style.css` (section « SYSTÈME DE DESIGN — étape 2 »), il surcharge les
règles historiques et se voit dans l'aperçu local `/design`
(`site/design-preview.html`, servi seulement hors production).

## Principes

1. **Sobre.** Fond clair neutre, surfaces blanches bordées, peu d'ombres.
2. **Beaucoup d'air.** Échelle d'espacement de 4 px, sections espacées,
   une idée par bloc.
3. **Un seul accent : le bleu.** `--accent` sert aux liens, actions
   principales, onglet actif et remplissage des barres. Le vert et le rouge
   disent seulement positif / négatif, toujours avec un texte ou une icône
   (jamais la couleur seule). L'ancien néon (`--volt`) est devenu une teinte
   d'accent très claire pour garder le texte sombre lisible.
4. **Typographie calme.** Titres Barlow Condensed droits, en casse normale,
   sans italique ni inclinaison. Texte Barlow 16 px. Les chiffres sont en
   chasse tabulaire (`font-variant-numeric: tabular-nums`).
5. **Deux thèmes.** Clair par défaut, sombre selon la préférence système ou
   `data-theme="dark"`. Les mêmes variables changent de valeur.
6. **Accessibilité.** Zone tactile ≥ 44 px, focus visible `3px var(--accent)`,
   contrastes texte ≥ 4,5:1, États de chargement, vide et erreur distincts.

## Jetons (`:root`)

| Catégorie | Jetons |
| --- | --- |
| Couleurs | `--bg`, `--card`, `--hi`, `--line`, `--line-strong`, `--ink`, `--muted` |
| Accent | `--accent`, `--accent-hover`, `--accent-ink`, `--accent-soft` |
| Sens | `--good-text` / `--good-bg`, `--bad-text` / `--bad-bg`, `--warn-text` / `--warn-bg` |
| Espacement | `--space-1` (4 px) à `--space-8` (64 px) |
| Rayons | `--radius-sm` 8 px, `--radius` 12 px, `--radius-lg` 16 px, `--radius-pill` |
| Ombres | `--shadow-1`, `--shadow-2` |
| Typographie | `--fs-xs` 13 px → `--fs-3xl` 48 px, `--sans` (Barlow), `--font-display` (Barlow Condensed), `--font-mono` |

Contrastes mesurés (clair) : `ink`/`bg` ≈ 16:1, `muted`/`bg` ≈ 6:1,
`accent`/`bg` ≈ 6:1, `good-text`/`good-bg` ≈ 5,4:1, `bad-text`/`bad-bg`
≈ 6,4:1, `warn-text`/`warn-bg` ≈ 6:1.

## Composants réutilisables

### Carte de match `.match-card`
Lien ou carte de match. En-tête (ligue · date · état), équipes, méta
(badges, favori, score). Un seul chiffre mis en avant.

```html
<a class="match-card" href="#/match/…">
  <span class="match-card-head"><span>FRANCE: Ligue 1 · sam. 20 déc.</span><span>À venir</span></span>
  <span class="match-teams">Paris – Marseille</span>
  <span class="match-card-meta">
    <span class="badge">Favori 1X2 : 1</span><span class="mono">58,0 %</span>
  </span>
</a>
```

### Barre comparative `.stat-compare`
Deux valeurs et une barre à deux parts. La part du sujet est `--accent`,
l'autre reste neutre. Toujours accompagner d'un texte accessible : la
barre est `aria-hidden="true"`, les valeurs sont écrites.

```html
<div class="stat-compare">
  <div class="stat-compare-head">
    <b>58,0 %</b>
    <span class="stat-label">Favori 1X2 <button type="button" class="help-btn" aria-label="Définition : Favori"></button></span>
    <b>42,0 %</b>
  </div>
  <div class="compare-track" aria-hidden="true">
    <span class="compare-fill is-value" style="width:58%"></span>
    <span class="compare-fill" style="width:42%"></span>
  </div>
  <div class="compare-meta"><span>Période : …</span><span>132 joués</span></div>
</div>
```

### Tuile de chiffre `.stat`
Libellé, valeur, méta (période, échantillon, IC95). Variantes
`.is-good`, `.is-warn`, `.is-bad` pour la couleur du chiffre.

### Badge `.badge` et étiquette `.tag`
`.badge` : état lisible (À venir, Favori confirmé, Échantillon exploitable,
Tendance à confirmer) avec variantes `good`, `warn`, `bad`, `muted`.
`.tag` : donnée absente (« Non disponible »). Ne jamais inventer une valeur.

### Onglets internes `.tabs` / `.tab`
Sous-navigation d'un écran. `aria-selected="true"` + `.on` sur l'onglet actif,
souligné `--accent`. Un onglet = un sujet, pas un nouvel écran.

### Aide au toucher `.help-btn`
Bouton « ? » de 44×44 px qui ouvre la définition du terme (glossaire). À
placer à côté du libellé technique (xG, BTTS, IC95, marge…) et de chaque
statistique dont le sens n'est pas évident.

### États `.state`
- `.state-empty` : bordure pointillée, dit ce qui manque et pourquoi.
- `.state-error` : bordure gauche rouge, dit que ce n'est pas un résultat
  vide, avec un bouton « Réessayer ».
- `.skeleton` : chargement, `aria-hidden="true"`.

## Règles de contenu (rappel du brief)

- Français simple, un terme = un sens partout, défini au toucher.
- Chaque statistique indique sa période et son échantillon.
- Repère de comparaison seulement si la donnée existe.
- 18+, aucun gain garanti, aucune promesse de rendement.

## Composants de la fiche match (étape 3)

- `.match-hero` : carte de tête (états `.badge`, score `.match-score-big`,
  phrase clé `.match-key`, bloc cotes, forme `.tag`).
- `.odds-grid` / `.odds-cell` : trois issues 1 / X / 2, pourcentage en gros
  chiffres alignés, équipe en petit ; `.is-fav` marque le favori (bordure et
  fond `--accent`/`--accent-soft`).
- `.match-block-title` : titre de bloc avec `.help-btn` (glossaire).
- `.match-stats` / `.stat-grid` : les statistiques comparées du niveau 2
  (`.stat-compare` + `.compare-fill.is-mid` pour les neutres et `.is-bad`
  pour les contradictions, toujours accompagnées du chiffre écrit).
- `.match-config-card` : carte de la configuration du match (taux, IC95,
  échantillon, période, lien vers la fiche).
- Niveau 3 : `detailSelectorHtml` (boutons `.seg` `data-action="tab"`) avec
  les onglets `apercu` (Résultat), `signature` et `mouvements`.

## Navigation entre les données (étape 3)

- `.card-list`, `.led`, `.locked-wrap` : une seule carte bordée pour une liste,
  lignes séparées par un filet de 1 px ; la couleur de fiabilité reste une
  bande de 3 px à gauche, jamais le seul indice (le texte le dit aussi).
- `.mrow` / `.grow-row` : zone tactile ≥ 56 px, survol `--hi` sans décalage,
  titre en police d'affichage 650, méta `--fs-sm`, valeur à droite en chiffres
  tabulaires.
- `.day-title`, `.sec-head` : titre puis sous-titre, ce dernier passe sur une
  ligne dédiée sous 560 px.
- `.best-card`, `.fcell`, `.exp-panel` : cartes claires bordées ; l'état actif
  utilise `--accent` et `--accent-soft`.
- `.search input` : champ bordé `--line-strong`, rayon `--radius-sm`, 44 px.

## Pages dédiées (étape 3)

- Chaque élément de liste qui n'avait pas de page propre en a une : schéma du
  Détecteur (`#/detecteur/<id>`) et motif de l'Accueil (`#/motif/<id>`).
  Elles réutilisent le même gabarit : retour contextuel, `.detail-head`
  (eyebrow, `h1`, sous-titre, badges), phrase clé `.match-key`, chiffres clés
  `.kpi-strip`, sections `.card-list` en lignes `.grow-row`, bouton Suivre.
- Les éléments dont la fiche existe déjà (marché, configuration, ligue,
  croisement) y renvoient directement : lignes de l'écran Cotes cliquables,
  section « Cotes et calibration » ajoutée à l'onglet principal de la fiche
  marché. La calibration par ligue renvoie à la fiche ligue.
- Les définitions des nouveaux termes (Schéma détecté, Validation temporelle,
  Bande du favori (F1–F3), Statut d'un schéma) vivent dans le glossaire et
  s'ouvrent par les boutons `.link-btn` ou `.help-btn` existants.
