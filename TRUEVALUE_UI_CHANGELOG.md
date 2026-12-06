# Truevalue — Journal des modifications UI/UX

Fichier de suivi : chaque changement fait sur la maquette est noté ici, avec les fichiers du dépôt à mettre à jour. Statut : ⏳ à reporter dans le code · ✅ reporté.

## 3 décembre 2026 — Passe « plus calme » sur l'interface

✅ Reporté. Refinement `quieter` sur toute l'application (`site/`) : accents bleus et couleurs de signal désaturés, rayons de cartes réduits, grand chiffre de l'Observatoire ramené à 34 px, ombres et transitions allégées, pastilles et avertissements plus sourds. Identité bleue, repères fonctionnels (niveaux, direct, avertissements) et libellés inchangés.

- **Fichiers** : `site/style.css` (et `style.min.css`), `site/modules/ui/metrics.js`, `site/modules/views/ecarts.js`, `site/index.html`, `site/legal.js`.
- **Vérification** : `npm run build`, `npm run lint`, `npm test`, `npm run verify:ui`, `impeccable detect --changed` (aucun constat).

## 3 décembre 2026 — « Lab v2 » devient « Observatoire »

✅ Reporté. Le nom provisoire est remplacé par **Observatoire** (long : « Observatoire des marchés ») dans la navigation, les fiches, les traductions et la documentation (`docs/OBSERVATOIRE.md`). Les routes `/api/lab/v2/*` restent servies ; `/api/observatoire/*` est le nouveau préfixe canonique et l'ancien est conservé comme alias.

- **ROI** : le seuil de 10 s'applique désormais aux paris cotés (`staked`) et non au nombre de matchs (un match couvre jusqu'à six marchés). À défaut de cote de clôture, le ROI utilise la cote enregistrée lors de la collecte, conservée explicitement sur l'observation.
- **Marchés de buts** : les libellés précisent le favori (« Plus de 2,5 buts » / « Moins de 2,5 buts ») et les profils G1–G4 sont développés en clair dans les fiches.
- **Navigation** : nouvel onglet « Matchs » avec filtres ligue / statut / date, ligne détaillée (score, mi-temps, favori, signature, marchés, vérification) et liste des matchs dans chaque fiche de ligue.

- **Maquette de référence** : https://claude.ai/artifact/8nvyfLMwRGhzZBjarmXSqF (fichier `truevalue-ui.html`)
- **Dépôt** : https://github.com/Mamaart80/Truevaluue (branche `main`)
- **Inspiration** : captures de l'app Walt (Wallet) sur Telegram

## Application dans le code (1er décembre 2026)

L'interface finale de la maquette est maintenant portée dans le site réel : coquille HTML, feuille de style et contrôleur réécrits (`site/index.html`, `site/style.css`, `site/app.js`), vues Écarts/Résultats/Bilan, Lab v2 et Profil (`site/modules/views/`), suivis et fiches de réglages (`site/modules/follows.js`), adaptateur des API réelles (`site/modules/data.js`). Les fichiers `.min` ont été régénérés et `npm run verify:ui` (Playwright) contrôle les trois onglets, les bascules, les feuilles et l'absence d'erreurs JavaScript.

**Multilingue (ajout)** : `site/modules/i18n.js` traduit l'interface en anglais (langue principale et par défaut), français, russe et espagnol. Détection automatique : langue du compte Telegram (`language_code`), puis langues du navigateur, avec repli anglais ; le mode « Auto » est disponible dans l'onglet Profil en plus du choix manuel, et la préférence est conservée localement. Les dates suivent la locale. Entrées 001 à 011 : toutes reportées pour la partie **interface**. Restent hors périmètre front, conformément aux « À faire » des entrées 006, 007, 010 et 011 : stockage serveur des suivis, envoi réel des alertes Telegram, calcul serveur d'un ROI garanti et table `follows` / `match_follows`. Aucune donnée fictive n'est affichée : les champs non fournis par les API restent « — ».

## Fichiers du dépôt concernés

| Zone | Fichier |
|---|---|
| Structure HTML, en-tête, navigation | `site/index.html` |
| Styles | `site/style.css` (et `style.min.css`) |
| Routage, clics, thème, feuille de détail | `site/app.js` (et `app.min.js`) |
| Vues | `site/modules/views/` : `ecarts.js`, `matchs.js`, `bilan.js`, `labV2.js` |
| Composants | `site/modules/ui/` : `sheet.js`, `toast.js`, `format.js` |
| État | `site/modules/state.js` |

## Règles à conserver dans le code

- Mention « 18+ · aucun gain garanti · non affilié à Betfair ni Polymarket » visible en pied de page.
- Niveaux : Fort ≥ 4 pts nets, Moyen ≥ 2, Faible < 2 ; « limité » si liquidité Polymarket < 5 000 $.
- Thème clair/sombre automatique, compatible Mini App Telegram (`themeParams`).
- Respect des zones sûres (safe-area) en haut et en bas.

---

## Entrée 001 — Refonte complète de l'interface (style Walt)

**Statut : ⏳ à reporter dans le code**

### Changements
1. **En-tête** : titre centré « Truevalue » avec badge vérifié bleu ; bouton glossaire (?) à gauche, bouton actualiser (↻) à droite. Remplace l'en-tête blanc avec sous-titre.
2. **Fond et cartes** : fond gris clair `#f1f2f5` ; cartes blanches, rayon 22 px, sans bordure. Titres de cartes en bleu `#2a8bf2`.
3. **Navigation** : barre flottante en pilule (4 onglets : Écarts, Bilan, Matchs, Lab v2), onglet actif sur fond bleu clair. Remplace la barre pleine largeur collée en bas.
4. **Écran Écarts** :
   - Grand chiffre en tête : valeur nette moyenne des écarts (en pts).
   - Rangée de 4 actions rapides : Alertes, Suivis, Partager, Filtrer.
   - Bannière bleue d'onboarding, fermable.
   - Carte « Meilleurs écarts » : 4 pastilles rondes + pourcentage, lien « Tout voir ».
   - Carte « Carte des écarts » (heatmap) : taille = liquidité Polymarket, couleur = valeur nette.
   - Liste complète des écarts avec pastille de niveau.
5. **Écran Bilan** : taux de confirmation en grand, barres Confirmés/Infirmés/Remboursés, scores de Brier Betfair vs Polymarket.
6. **Écran Matchs** : champ de recherche en pilule en haut, liste filtrée en direct.
7. **Écran Lab v2** : chiffre en tête (72 signatures), liste des 6 vues (Configurations, Performance, Convergences, Contradictions, Mouvements, Comparateur).
8. **Feuille de détail** (bottom sheet) : Betfair vs Polymarket côte à côte, écart, spread, valeur nette, liquidité, boutons « Suivre » et « Partager sur Telegram ».
9. **Feuille Alertes** : interrupteur d'activation + rappel des règles (≥ 4 pts, ≥ 5 000 $, 10/jour).
10. **Toasts** : message court en haut de l'écran.

### À faire dans le code
- [ ] `index.html` : nouvel en-tête, nouvelle barre de navigation flottante.
- [ ] `style.css` : variables de couleur (clair/sombre), cartes, pilule de navigation, heatmap, feuille.
- [ ] `views/ecarts.js` : hero, actions rapides, bannière, pastilles, heatmap, liste.
- [ ] `views/bilan.js`, `views/matchs.js`, `views/labV2.js` : nouvelles mises en page.
- [ ] `app.js` : actions rapides (Alertes, Suivis, Partager, Filtrer), fermeture de la bannière (mémoriser dans `state`).
- [ ] Brancher les vrais champs de l'API v2 (`betfair_pct`, `polymarket_pct`, `valeur_nette_pts`, liquidité) à la place des données fictives de la maquette.
- [ ] Régénérer `app.min.js` et `style.min.css`, puis `npm run build`, `npm run lint`, `npm test`.

### Écarts connus entre maquette et code
- La maquette utilise des données fictives.
- « Filtrer », « Tout voir » et les vues du Lab ne sont pas encore détaillés (message « Bientôt disponible »).
- La heatmap est une grille CSS simple, pas un vrai treemap.

---

## Entrée 002 — Suppression de l'onglet Matchs + refonte de l'onglet Lab v2

**Statut : ⏳ à reporter dans le code**

### Changements
1. **Onglet Matchs supprimé complètement** : la navigation passe à 3 onglets (Écarts, Bilan, Lab v2). La recherche de matchs disparaît avec lui.
2. **Lab v2 : nouvelle vue d'ouverture** = classement des configurations (signatures), de la meilleure à la moins bonne.
   - En tête : la meilleure configuration (taux confirmé en grand).
   - Chaque ligne : rang, code (ex. `1·Oui·1·+2,5`), nombre de signaux, Brier, barre de performance, taux confirmé (vert ≥ 60 %, orange ≥ 52 %, rouge en dessous).
   - Tri au choix : Taux (par défaut, décroissant), Brier (croissant), Volume.
3. **Bascule Configurations / Marchés** : la vue Marchés classe les 4 marchés (Résultat, BTTS, Mi-temps, Buts) par taux confirmé.
4. **Entièrement interactif** :
   - Toucher une configuration ouvre sa fiche : taux, Brier, décodage des 4 blocs, performance de chacun des 4 marchés (taux, signaux, Brier), avertissement « échantillon faible » si moins de 15 signaux sur un marché.
   - Toucher un marché ouvre sa fiche : taux, Brier et classement de toutes les configurations sur ce marché ; on peut ensuite ouvrir la fiche d'une configuration.
5. **Nom « Lab v2 » provisoire** : à renommer plus tard (voir pistes ci-dessous).

### Vues de l'ancien Lab retirées pour l'instant
Performance, Convergences, Contradictions, Mouvements, Comparateur, Patterns. Elles ne sont plus affichées dans la maquette ; à réintégrer ou abandonner selon vos décisions. Les routes `/api/lab/v2/*` restent inchangées.

### À faire dans le code
- [ ] `index.html` : retirer le bouton `data-tab="ma"` de la navigation.
- [ ] `app.js` : supprimer l'import de `views/matchs.js`, la branche `state.tab === 'ma'` dans `view()` et `load()`, le gestionnaire de recherche `#q`, les filtres `labMatch*` et `resetLabMatchFiltres`.
- [ ] Supprimer `modules/views/matchs.js` ; nettoyer `state.js` (`query`, `data.ma`, filtres de matchs) et `api.js` (`api.matchs`). Garder `/api/v2/matchs` côté serveur tant que d'autres vues l'utilisent.
- [ ] `state.js` : `labVue` par défaut = `configurations` (au lieu de `general`), tri par défaut = meilleur taux.
- [ ] `views/labV2.js` : nouvelle vue classement + bascule Configurations / Marchés, tri, feuilles de détail (configuration et marché) via `sheet.js`.
- [ ] Brancher les vraies données : `/api/lab/v2/configurations` (liste) et `/api/lab/v2/performance` (par marché) ; l'API doit fournir par configuration et par marché le nombre de signaux, le taux confirmé et le Brier (à vérifier dans `docs/LAB_V2.md`).
- [ ] Ajouter un seuil minimal de signaux pour le classement (la maquette signale seulement les petits échantillons).
- [ ] Régénérer les fichiers `.min`, puis `npm run build`, `npm run lint`, `npm test`.

### Écarts connus entre maquette et code
- Les configurations et leurs chiffres sont fictifs (12 configurations, générées aléatoirement).
- Le bouton « Comparer avec une autre configuration » n'est pas encore actif.
- Le « taux confirmé » suppose que l'API le fournit ; sinon il faudra le calculer côté serveur.

### Pistes de nom pour remplacer « Lab v2 » (à trancher plus tard)
Signaux · Configurations · Radar · Performances · Observatoire.

---

## Entrée 003 — « Précision » (Brier reformulé) + ROI simulé dans le Lab v2

**Statut : ⏳ à reporter dans le code**

### Changements
1. **Brier affiché sous le nom « Précision »** : jauge + niveau (Haute si Brier ≤ 0,20 · Moyenne ≤ 0,23 · Faible au-delà). Le score exact reste visible dans les fiches (« Brier 0,201 »). Jauge = `clamp((0,30 − Brier) / 0,13 × 100, 5, 100)`.
2. **ROI simulé ajouté** : sur chaque ligne (sous le taux, vert/rouge), dans les fiches configuration et marché (3 chiffres : Taux · Précision · ROI simulé) et par marché dans la fiche d'une configuration.
3. **Tri** : Taux (défaut) · Précision (Brier croissant) · ROI · Volume.
4. **Garde-fous** : bandeau « ROI simulé : mise fixe de 1 unité par signal, résultats passés, très instable sur petit échantillon, pas un gain garanti » dans les fiches ; légende sous la liste ; la barre de chaque ligne montre désormais la précision (plus le taux).
5. Ligne de liste : rang · code · signaux · précision · taux · ROI.

### À faire dans le code
- [ ] `views/labV2.js` : jauge Précision, ROI, nouveau tri, bandeaux d'avertissement.
- [ ] Définir côté serveur le calcul du ROI : mise fixe 1 unité, **quelle cote de référence** (Betfair sans marge, cote d'ouverture, prix Polymarket ?), traitement des remboursés, frais. À trancher avant d'afficher un vrai chiffre.
- [ ] Ajouter un seuil minimal de signaux avant d'afficher le ROI (sinon « — »).
- [ ] Ajouter le terme « Précision » et « ROI simulé » au glossaire (`app.js`, fonction `glossary`).
- [ ] **Conformité** : vérifier règles ANJ / Telegram avant d'afficher un ROI (contenu lié aux paris, 18+, pas de promesse de gain), comme indiqué dans le README.

### Écarts connus
- ROI et Précision fictifs dans la maquette (valeurs aléatoires).
- Les seuils de couleur et de niveau sont provisoires.

---

## Entrée 004 — Corrections d'affichage (chevauchements)

**Statut : ⏳ à reporter dans le code**

### Changements
1. **Lignes de liste** : le texte secondaire (signaux · précision) ne déborde plus sur la colonne de droite (taux, ROI). Il passe à la ligne au lieu d'être forcé sur une ligne. La colonne de droite ne rétrécit plus (`flex:none`, `white-space:nowrap`).
2. **Tri (Taux · Précision · ROI · Volume)** : les boutons passent à la ligne sur petit écran (`flex-wrap`).
3. **Carte des écarts** : lignes plus hautes (60 px), placement `dense`, texte des petites cases contenu.
4. **Pourcentages** : espace insécable avant « % » pour éviter un « % » seul sur la ligne suivante.

### À faire dans le code
- [ ] Reprendre ces règles CSS dans `style.css` : `.grow .mu`, `.rt`, `.chips`, `.heat`.
- [ ] Utiliser une espace insécable (U+00A0) avant « % » et « pts » dans `ui/format.js`.

---

## Entrée 005 — Matchs par configuration + performance par ligue

**Statut : ⏳ à reporter dans le code**

### Changements
1. **Fiche d'une configuration à 3 onglets** : Marchés · Ligues · Matchs (en-tête et 3 chiffres Taux / Précision / ROI conservés au-dessus).
2. **Onglet Matchs** :
   - Bascule **À venir · n** / **Joués · n**.
   - Filtre par ligue (puces défilantes : Toutes, Ligue 1, Premier League, Serie A, La Liga, Bundesliga).
   - Classement **par date**, puis **par ligue** et par heure. À venir : du plus proche au plus lointain. Joués : du plus récent au plus ancien.
   - Un en-tête par jour (« Mardi 1 décembre », nombre de matchs) ; chaque ligne affiche l'heure, les équipes, la ligue (pastille de couleur).
   - À venir : écart en points et probabilités Betfair / Polymarket. Joués : score + statut (Confirmé / Infirmé / Remboursé).
   - Joués limités à 10, bouton « Afficher les N autres ».
3. **Onglet Ligues (dans la fiche d'une configuration)** : performance de la configuration par ligue (taux, précision, ROI, nombre de matchs, « échantillon faible » sous 5 matchs). Toucher une ligue ouvre ses matchs joués.
4. **Nouvelle bascule globale « Ligues »** dans le Lab (à côté de Configurations et Marchés) : classement des ligues par performance, toutes configurations confondues.
5. **Fiche d'une ligue** : taux, précision, ROI, et meilleures configurations dans cette ligue (minimum 5 matchs) ; toucher une configuration ouvre ses matchs joués dans cette ligue.
6. La fiche (bottom sheet) peut monter jusqu'à 92 % de la hauteur.

### À faire dans le code
- [ ] `views/labV2.js` : onglets de la fiche, vue matchs groupée par date/ligue, bascule Ligues, fiche ligue.
- [ ] `state.js` : état de la fiche (configuration ouverte, onglet, à venir/joués, ligue filtrée, « afficher plus »).
- [ ] API : pour chaque configuration, la liste des matchs avec date, heure, ligue, équipes, probabilités Betfair/Polymarket, statut (à venir / joué), score et issue du signal ; endpoint ou champ de performance agrégée par ligue. À vérifier dans `docs/LAB_V2.md` (`/api/lab/v2/matches`, `/configurations`).
- [ ] Format de date en français côté client (`toLocaleDateString('fr-FR')`), fuseau à décider.
- [ ] Remboursés exclus du taux, du Brier et du ROI (règle utilisée dans la maquette).
- [ ] Seuil minimal d'échantillon par ligue (5 dans la maquette) à confirmer.

### Écarts connus
- Matchs, scores et chiffres par ligue générés (fictifs) : ils ne recoupent pas exactement le taux global de la configuration.
- Beaucoup de matchs : prévoir pagination ou chargement progressif côté API.
- Les matchs des différentes configurations se recoupent dans la réalité (un match porte une seule signature) ; la maquette ne le simule pas.

---

## Entrée 006 — Système de suivi (configurations, marchés, ligues, combinaisons)

**Statut : ⏳ à reporter dans le code**

### Principe
Un suivi est un **filtre** à trois champs optionnels : `configuration` · `marché` · `ligue`. Clé = `cfg|mk|lg` (`*` si vide). Cela couvre :
- une configuration (`1·Oui·1·+2,5|*|*`),
- un marché (`*|Buts|*`),
- une ligue (`*|*|0`),
- un marché d'une ligue (`*|Buts|0`),
- une configuration dans une ligue (`1·Oui·1·+2,5|*|0`),
- un marché d'une configuration (`1·Oui·1·+2,5|Buts|*`).

### Changements
1. **Bouton « Suivre » (cœur)** dans l'en-tête des fiches Configuration, Marché et Ligue.
2. **Combinaisons** : puces « + Ligue 1 », « + Buts »… dans la fiche Marché (« Suivre ce marché dans une ligue ») et dans la fiche Ligue (« Suivre un marché de cette ligue ») ; petit cœur sur chaque marché dans la fiche d'une configuration ; bouton « Suivre cette configuration en [ligue] » dans l'onglet Matchs quand une ligue est filtrée.
3. **Page « Mes suivis »** (bouton Suivis de l'écran Écarts, avec pastille du nombre de suivis) :
   - Onglet **Prochains matchs** : matchs à venir de tous les suivis, par date, dédoublonnés.
   - Onglet **Suivis · n** : chaque suivi avec son type, ses matchs joués / à venir, taux et ROI ; toucher ouvre la fiche correspondante ; **cloche** = alertes Telegram pour ce suivi ; ✕ = retirer.
   - **État vide** avec 4 suggestions pour commencer.
4. Chaque match porte désormais son **marché** (affiché dans la ligne : ligue · marché) et sa configuration (dans « Prochains matchs »).
5. Mémorisation locale des suivis dans la maquette (`localStorage`).

### À faire dans le code
- [ ] `state.js` : remplacer le suivi local par match (`toggleFollow`) par la liste de suivis `{cfg, mk, lg, alertes}`.
- [ ] **Stockage serveur** (compte Telegram) : table `follows` (utilisateur, cfg, mk, lg, alertes, date) ; endpoints GET / POST / DELETE ; synchronisation entre appareils.
- [ ] **Alertes** : lier la cloche aux alertes Telegram existantes (`/api/v2/alertes`) : une alerte à l'ouverture d'un match à venir qui correspond à un suivi, en respectant le plafond quotidien (10/jour).
- [ ] `views/labV2.js` : boutons de suivi, puces de combinaison, page Mes suivis.
- [ ] `views/ecarts.js` : pastille sur l'action Suivis ; le bouton « Suivre ce match » des fiches d'écart reste à reconsidérer (suivre un match ≠ suivre un filtre).
- [ ] API : un champ **marché** par match/signal, nécessaire pour filtrer par marché.
- [ ] Définir une limite de suivis par utilisateur.

### Écarts connus
- Dans la maquette, le suivi « marché seul » ou « ligue seule » agrège toutes les configurations (des matchs similaires peuvent apparaître plusieurs fois avec des configurations différentes).
- La cloche n'envoie aucune alerte réelle.
- Suivre un match isolé n'est pas prévu (seulement des filtres).

---

## Entrée 007 — Suivi façon YouTube : carte de réglages (remplace l'interface de l'entrée 006)

**Statut : ⏳ à reporter dans le code**
Le modèle de suivi (filtre `cfg | mk | lg`) de l'entrée 006 reste valable ; seule l'interface change.

### Changements
1. **Un seul point d'entrée** : bouton **Suivre** en haut à droite des fiches Configuration, Marché et Ligue. Une fois suivi, il devient **« 🔔 Suivi ▾ »** (l'icône reflète le mode de notification : cloche pleine = toutes, cloche vide = personnalisées, cloche barrée = aucune).
2. **Suppression** des petits cœurs, des puces de combinaison et du bouton « Suivre cette configuration en [ligue] » (la carte les remplace).
3. **Carte de réglages** (feuille qui s'ouvre au toucher) :
   - Titre « Suivre » (ou « Modifier le suivi ») + résumé du suivi (ex. `2·Non·2·-2,5 · Premier League`).
   - **Ce qu'on suit** : 3 listes déroulantes (Configuration, Marché, Ligue), chacune « Toutes » par défaut. Permet toutes les combinaisons.
   - Compteur en direct : « N matchs à venir concernés ».
   - **Notifications** : Toutes · Perso · Aucune.
     - Perso : interrupteurs *Nouveau match à venir*, *Résultat du match*, *Rappel 1 h avant* + niveau minimum (Tous / Moyen + / Fort).
     - Toutes : rappel du plafond de 10 alertes par jour.
     - Aucune : le suivi reste dans Mes suivis, sans alerte.
   - Bouton principal **Suivre / Enregistrer** (désactivé tant qu'aucun critère n'est choisi) ; **Ne plus suivre** en rouge pour un suivi existant.
4. **Préremplissage intelligent** : le bouton reprend le contexte (configuration ouverte ; ligue filtrée dans l'onglet Matchs ; marché ; ligue).
5. **Mes suivis** : plus de ✕ ni de cloche d'alerte séparée ; la cloche de chaque ligne rouvre la carte pour modifier ou retirer. L'état vide propose 4 suggestions qui ouvrent la carte.

### Modèle de données (mis à jour)
`{ cfg, mk, lg, mode: 'all' | 'custom' | 'none', ev: { up, res, rem }, min: 'all' | 'mid' | 'high' }`, clé unique `cfg|mk|lg`.

### À faire dans le code
- [ ] `views/labV2.js` : bouton Suivre/Suivi dans les en-têtes de fiche, carte de réglages (`ui/sheet.js`, couche au-dessus de la fiche), page Mes suivis.
- [ ] `state.js` + API : stocker `mode`, `ev`, `min` en plus des critères (table `follows`, endpoints GET / PUT / DELETE).
- [ ] **Alertes Telegram** : événements `nouveau match`, `résultat`, `rappel 1 h` ; filtre de niveau (Moyen + ≥ 2 pts nets, Fort ≥ 4) ; plafond de 10 alertes par jour pour l'ensemble des suivis ; ordre de priorité à définir quand le plafond est atteint.
- [ ] Définir ce qui se passe si deux suivis se recoupent (un seul envoi par match).
- [ ] Limite de suivis par utilisateur.

### Écarts connus
- Les notifications ne sont pas envoyées dans la maquette ; seuls les réglages sont enregistrés (localement).
- Le bouton d'en-tête indique « Suivi » seulement si un suivi existe avec exactement les mêmes critères.

---

## Entrée 008 — Fusion Écarts + Bilan en un seul onglet

**Statut : ⏳ à reporter dans le code**

### Changements
1. **Navigation à 2 onglets** : Écarts · Lab v2. L'onglet Bilan disparaît.
2. **Onglet Écarts à deux vues** (bascule **Écarts · n** / **Bilan**), même logique que le Lab :
   - En-tête qui change avec la vue : *Valeur nette moyenne* (Écarts) ou *Taux de confirmation* (Bilan).
   - Actions rapides communes : Alertes · Suivis (avec pastille) · Partager (l'action « Filtrer » est supprimée, remplacée par les puces de niveau).
   - Bannière d'onboarding, visible seulement dans la vue Écarts.
3. **Vue Écarts** : puces de niveau (Tous · Fort · Moyen · Faible) qui filtrent à la fois la carte des écarts et la liste ; carte des écarts (taille = liquidité, couleur = valeur nette) ; liste « Classés par valeur nette ». La carte « Meilleurs écarts » (4 pastilles) est supprimée : doublon avec le haut de la liste.
4. **Vue Bilan** (liée aux écarts) : puces de période (7 jours · 30 jours · Tout) ; répartition Confirmés / Infirmés / Remboursés ; « Qui était le plus juste ? » (Précision et Brier de Betfair vs Polymarket sur les mêmes matchs) ; ROI simulé avec bandeau d'avertissement ; liste des **signaux clôturés** (8 par défaut, « Afficher les N autres »).
5. **Lien Écarts ↔ Bilan** : un écart clôturé de la liste du Bilan ouvre la même fiche que les écarts en cours, avec en plus le résultat (score + Confirmé / Infirmé / Remboursé).
6. **Fiche d'un écart** : le bouton « Suivre ce match » est remplacé par le bouton **Suivre** de la carte de réglages (entrée 007), en en-tête, prérempli avec la ligue du match.

### À faire dans le code
- [ ] `index.html` / `app.js` : retirer l'onglet Bilan (`data-tab="bi"`, `views/bilan.js`, `state.data.bi`) ; ajouter la bascule Écarts / Bilan dans `views/ecarts.js`.
- [ ] `state.js` : `eseg`, période du Bilan, filtre de niveau.
- [ ] API : `/api/v2/bilan` avec filtre de période (7 j / 30 j / tout) ; liste des signaux clôturés avec score, issue et probabilités Betfair / Polymarket pour calculer les Brier côte à côte.
- [ ] Remboursés exclus du taux, des Brier et du ROI.
- [ ] Définir la cote de référence du ROI (la maquette utilise la cote dérivée de Betfair, comme le Lab).
- [ ] Faire correspondre la bascule d'onglets avec le routage Telegram (retour arrière, lien profond vers une vue).

### Écarts connus
- Données fictives (24 signaux clôturés générés sur ~40 jours).
- Le filtre de niveau ne s'applique pas à la vue Bilan.

---

## Entrée 009 — Écran Écarts allégé (en-tête, chiffre géant et bannière supprimés)

**Statut : ⏳ à reporter dans le code**

### Changements
1. **Bannière « Nouvelle interface » supprimée** (et son état de fermeture).
2. **Gros chiffre d'en-tête supprimé** (valeur nette moyenne / taux de confirmation). Les chiffres clés restent visibles de façon compacte : *Bilan · 64 %* dans la bascule, *Moyenne +1,6 pts* dans l'en-tête de la carte des écarts, *64 % confirmés* dans la carte Répartition.
3. **Rangée Alertes · Suivis · Partager supprimée** de la page. **Suivis** (cœur, avec pastille du nombre) et **Alertes** (cloche) passent dans la **barre du haut**, disponibles sur tous les onglets. Glossaire (?) et actualiser (↻) sont regroupés à gauche. Partager reste dans les fiches de détail.
4. Résultat : la bascule Écarts / Bilan et la carte des écarts apparaissent dès le premier écran.

### À faire dans le code
- [ ] `index.html` : en-tête à 3 zones (glossaire + actualiser · titre · suivis + alertes), pastille de suivis mise à jour depuis `state`.
- [ ] `views/ecarts.js` : retirer bannière, hero et actions rapides ; afficher les chiffres clés dans la bascule et les en-têtes de cartes.
- [ ] `state.js` : retirer `ban`.

### Écarts connus
- Le Lab v2 garde son chiffre d'en-tête (« Meilleure configuration ») ; à harmoniser si vous voulez le même allègement.
- Le bouton Partager n'est plus accessible depuis la page d'accueil.

---

## Entrée 010 — Écarts classés par niveaux + suivi de match (distinct du Lab)

**Statut : ⏳ à reporter dans le code**

### Changements
1. **Un match porte plusieurs marchés** (Résultat, BTTS, Buts, Mi-temps…), chacun avec sa probabilité Betfair, son prix Polymarket (s'il existe), son spread, son écart et sa valeur nette.
2. **Classement en 3 niveaux**, avec un en-tête par niveau dans la vue Écarts :
   - **Prioritaires** : plusieurs marchés **et** au moins une correspondance Polymarket.
   - **Plusieurs marchés** : sans correspondance Polymarket (écart non calculable, étiquette « Betfair seul »).
   - **Autres écarts** : un seul marché.
   - À l'intérieur d'un niveau : valeur nette décroissante, puis liquidité.
3. **Filtre de niveau (Fort / Moyen / Faible)** : s'applique à la valeur nette du meilleur marché ; les matchs « Betfair seul » n'apparaissent que sous « Tous ».
4. **Carte des écarts** déplacée **sous** les listes (uniquement les matchs avec Polymarket).
5. **Ligne de match** : ligue, nombre de marchés, heure, valeur nette du meilleur marché, ♥ si suivi.
6. **Fiche d'un écart** : pastille de niveau (Prioritaire / Plusieurs marchés / Un seul marché) et **liste des marchés** du match (Betfair, Polymarket, spread, valeur nette, niveau, ou « pas de correspondance Polymarket »).
7. **Suivi de match, différent de celui du Lab** (le Lab suit des filtres ; ici on suit **un match**) :
   - Bouton Suivre / « Suivi ▾ » dans l'en-tête de la fiche (masqué pour les matchs clôturés).
   - Carte de réglages : **marchés suivis** (Tous ou sélection multiple) ; **notifications** Toutes / Perso / Aucune ; en Perso : *Valeur nette au-dessus du seuil* (seuil 2 / 4 / 6 pts), *Nouveau marché disponible* (ou *Correspondance Polymarket trouvée* si le match n'en a pas encore), *Rappel 1 h avant*, *Résultat du signal*.
   - Le cœur de la barre du haut ouvre **« Matchs suivis »** sur l'onglet Écarts et **« Mes suivis »** (filtres) sur le Lab ; la pastille compte la liste concernée.

### Modèle de données
- Match : `{ id, ligue, equipes, heure, liquidite, marches: [{ marche, betfair, polymarket|null, spread }] }` ; niveau = `plusieurs marchés ? (au moins un polymarket ? 1 : 2) : 3`.
- Suivi de match : `{ matchId, marches: [] (vide = tous), mode: 'all' | 'custom' | 'none', evenements: { seuil, nouveau, rappel, resultat }, seuil: 2 | 4 | 6 }`.

### À faire dans le code
- [ ] API : renvoyer les marchés de chaque match et l'indicateur de correspondance Polymarket (ou `polymarket: null`).
- [ ] `views/ecarts.js` : sections par niveau, ligne de match, fiche avec liste des marchés ; carte des écarts en bas.
- [ ] `state.js` + serveur : table `match_follows` distincte de `follows` (Lab) ; endpoints dédiés.
- [ ] Alertes Telegram : événements écart ≥ seuil, nouveau marché / correspondance, rappel 1 h, résultat ; plafond de 10 par jour commun avec le Lab.
- [ ] Décider si un match « Betfair seul » peut passer en « Prioritaire » automatiquement quand Polymarket apparaît (la maquette le suppose).
- [ ] Nettoyer les suivis de matchs terminés (archivage dans le Bilan ?).

### Écarts connus
- Données fictives : 10 matchs, dont 4 prioritaires, 2 multi-marchés sans Polymarket, 4 à un seul marché.
- La carte « Suivre » du Lab reste inchangée.

---

## Entrée 011 — Suppression du partage Telegram + nouvelle page Résultats

**Statut : ⏳ à reporter dans le code**

### Changements
1. **« Partager sur Telegram » supprimé** : bouton retiré de la fiche d'un match (le bouton Partager de la page d'accueil avait déjà disparu, entrée 009).
2. **Nouvel onglet « Résultats »** (navigation à 3 onglets : Écarts · Résultats · Lab v2).
   - **En direct** en premier (pastille rouge, minute de jeu en rouge, score, étiquette « En jeu »).
   - Ensuite les matchs terminés, **groupés par jour, du plus récent au plus ancien** (« Mardi 1 décembre »…), avec le score et le **résultat du signal** (Confirmé / Infirmé / Remboursé).
   - **Filtres** (une seule rangée défilante) : Tous · Direct · ♥ Suivis · une puce par ligue.
   - ♥ Suivis = résultats des matchs suivis depuis l'onglet Écarts (suivi de match, entrée 010).
   - 14 matchs affichés, bouton « Afficher les N autres ».
   - Pied de page : « Scores : ESPN, à défaut la source de données du Lab v2. »
3. **Fiche d'un match** (depuis les résultats) : score, minute en cas de match en direct, résultat du signal, et ligne **« Source du score »** (ESPN ou Lab v2).
4. Le cœur de la barre du haut ouvre « Matchs suivis » sur Écarts **et** Résultats, « Mes suivis » (filtres) sur le Lab v2.

### ⚠️ Source de données des résultats (à respecter dans le code)
- **Source principale : API ESPN.**
- **Pour tous les matchs introuvables via l'API ESPN, utiliser exactement la même source de données que le Lab v2 pour les résultats des matchs** (même fournisseur, même mécanisme de récupération, mêmes règles de rapprochement des équipes), sans en créer une nouvelle.
- Règles à définir :
  - [ ] Ordre de résolution : ESPN d'abord ; si le match n'est pas trouvé (ou n'a pas de score fiable), repli sur la source du Lab v2.
  - [ ] Rapprochement des matchs entre sources (noms d'équipes normalisés, ligue, date et heure) : réutiliser la fonction de rapprochement du Lab v2.
  - [ ] Si les deux sources divergent : règle de priorité à documenter (ESPN prioritaire proposé), et alerte en log.
  - [ ] Stocker la source utilisée pour chaque résultat (`source: 'espn' | 'lab'`) et l'afficher dans la fiche.
  - [ ] Statuts à unifier : à venir / en direct (+ minute) / terminé / reporté / annulé ; mapping des statuts des deux sources.
  - [ ] Cache et fréquence : rafraîchissement court pour les matchs en direct (ex. 30–60 s), long pour les terminés ; respecter les limites des deux sources.
  - [ ] Règle des remboursés (match reporté, annulé, abandonné) et délai de confirmation avant de clôturer un signal.

### À faire dans le code
- [ ] Nouvelle vue `views/resultats.js` + onglet dans `index.html` / `app.js` ; état `state.js` (filtre, « afficher plus »).
- [ ] Endpoint `/api/v2/resultats` (en direct + terminés, filtre ligue et suivis, pagination) ; il applique le repli ESPN → source du Lab v2.
- [ ] Retirer tout code lié au partage Telegram (`shareMatch`, etc.).
- [ ] Mettre à jour le glossaire (« En jeu », « FT », « Source du score »).

### Écarts connus
- Données fictives : 3 matchs en direct, 2 terminés aujourd'hui, 24 clôturés ; une partie des sources est simulée « Lab v2 ».
- Le filtre ♥ Suivis fait le lien par noms d'équipes dans la maquette ; en production, utiliser l'identifiant de match commun.
- Pas de rafraîchissement automatique des matchs en direct dans la maquette.

---

<!-- Modèle pour les prochaines entrées

## Entrée 00X — Titre
**Statut : ⏳**
### Changements
### À faire dans le code
### Écarts connus
-->
