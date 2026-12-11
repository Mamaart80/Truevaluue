# Diagnostic — incohérences de navigation (audit Playwright prod, 2026-12-11)

Méthode : navigation interactive Playwright sur
`https://truevalue.ratdepromo80.workers.dev` (accueil, segments, Explorer
11 regroupements, sheets, fiches config/marché/ligue/zone/match, onglets,
Suivre, Profil, langue EN, login admin sans collecte) + relectures ciblées.

## Bloquants (lot 1)

1. **Fiche Ligue fausse** : en-tête = totaux globaux (639 joués, 36 à venir,
   taux 55 %) pour toute ligue (Israël et France testées) ; « Matchs de
   cette ligue » liste tous les matchs (20 du jour, « 655 autres »).
   L’API filtre correctement (`matches?league=ISRAEL…` → total 16, que
   cette ligue) : le bug est dans le câblage client (`state.detailPage`
   de la fiche ligue alimenté par la page globale `upcoming`).
2. **Onglet Matchs (fiche config)** : défaut « À venir · 0 » → écran vide
   alors que « Joués · 23 » existe.
3. **Fiche marge** (`* | Oui | 1 | G4`) : Brier toujours « — » (le mapping
   client des marges lit `m.brier`, absent du payload, au lieu de
   `m.marches['1x2'].brier`) ; onglets Matchs/Mouvements vides (filtres
   signature exacts côté serveur alors que le code contient `*`).

## Systémique (lot 2, décisions Q2-Q9 approuvées)

- Navigation à deux patrons : boutons→sheet (accueil/Explorer, 2 clics,
  hors URL) vs liens directs (fiches).
- Sheets : boutons de destination hétérogènes selon le regroupement,
  « ROI SIMULÉ ROI +x % » doublé (mk/lg/zone).
- Titres `<title>` absents pour config/marché/ligue/match ; zone sans
  onglet actif (mapping `app.js`).
- Retours arrière toujours vers l’accueil (sauf zone→Explorer) ;
  route inconnue → accueil silencieux ; `#/match` sans paramètre bloqué
  en « Chargement du match… » éternel.
- Terminologie : signaux/observations/joués-signaux (unités mixtes,
  « signal » jamais défini), Over/Under vs Plus/Moins, MT vs Mi-temps,
  1X2 vs Résultat, « Petit échantillon » seuils <30 et <10, double badge
  échantillon fiche config, glossaire in-app amputé vs `GLOSSARY.md`,
  accords (« 1 joués », « 1 matchs », « marché(s) »), heures 00:00
  factices, fenêtre « récent 30 j » ≈ globale sur 12 j de données.
- i18n EN à moitié traduite (nav/dates/badges FR).
- Profil anonyme : « Charger le statut » alertes sans effet ni message ;
  fiche Zone : ROI/tendance globaux, pas de Suivre.
