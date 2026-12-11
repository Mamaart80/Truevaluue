# Plan — incohérences navigation (Q1-Q9 approuvées par l'utilisateur : oui à tout)

## Lot 1 (bloquants)

- Fiche ligue : alimenter `detailPage`/`counts` par la page filtrée ligue
  (vérifier `ensureDetailPage` + clé de cache) ; à défaut de page,
  retomber sur les matchs de la ligue de la fenêtre, jamais le global.
- Onglet Matchs config : défaut sur « Joués » (les preuves) ; « À venir »
  reste accessible en un clic.
- Fiche marge : Brier marge via `marches['1x2'].brier` ; filtres signature
  « à masque » (`*` = n’importe quelle valeur) côté serveur+worker pour
  `/matches` (param signature) et `/movements` (param code), pour que
  Matchs/Mouvements des marges se remplissent.

## Lot 2 (système, Q2-Q9)

- Q2 Liens directs `<a>` partout où un `old-open` ouvrait une sheet de
  navigation (accueil, Explorer, onglet Ligues config) ; destinations :
  cfg→config, mk→marché, lg→ligue, zone→zone, cfg-mk/cfg-lg→config,
  mk-lg→marché, zone-mk→zone, cfglg→ligue. La sheet glossaire (dialogue,
  non navigation) est conservée.
- Q3 Unité UI « matchs » (observés/évaluables/joués) ; suppression de
  « signaux », « joués/signaux », « observations » dans les textes
  d’interface (les agrégats multi-marchés zone-mk et la tendance ligue
  par enregistrements disent « évaluations » pour rester exacts).
- Q4 Favoris traduits : Over→Plus, Under→Moins sur les marchés de buts ;
  « MT »→« Mi-temps » ; « Favori 1X2 »→« Favori Résultat (1X2) ».
- Q5 Titres propres par fiche (entité comprise), zone → onglet Explorer
  actif, retours contextuels (page précédente mémorisée en session,
  repli = page parente logique).
- Q6 Glossaire in-app aligné sur `GLOSSARY.md` (+ Convergences, Zone,
  Motif ajoutés aux deux endroits) : Configuration, Marché, Favori,
  Couverture, Relevé/Snapshot, Petit échantillon (existant), etc.
- Q7 Seuil unique Petit échantillon <30 (fiche ligue/zone alignées) ;
  un seul badge d’échantillon sur la fiche config.
- Q8 Route inconnue → page Introuvable explicite ; alias conservés ;
  `#/match` sans paramètre → Introuvable (plus de chargement éternel).
- Q9 Anglais terminé sur le chrome (nav, titres, dates, badges, segments,
  intro accueil) ; formats de date localisés selon la langue.
- Divers relevés : accords pluriels (helper), heures 00:00 masquées quand
  l’heure est factice (date seule), « récent 30 j » reformulé quand la
  fenêtre couvre tout l’historique, note Brier de l’accueil corrigée,
  Profil anonyme alertes : message explicite hors Telegram, fiche Zone :
  ROI/tendance scopés zone (vérifier le calcul serveur), admin : libellés
  de session explicites.

## Vérification

build + lint + tests (ajouts : signature à masque matches/movements,
brier marge, route inconnue) ; déploiement Worker ; re-navigation
Playwright prod sur les points 9/11/12 et échantillons lot 2.
Aucun push/commit sans demande (l'utilisateur a approuvé les correctifs
et le déploiement finaux seulement après vérification — à confirmer).
