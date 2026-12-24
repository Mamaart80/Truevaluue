# Glossaire — Observatoire des marchés

Vocabulaire canonique du produit. Aucun détail d'implémentation : définitions
métier uniquement, alignées sur l'interface et les calculs servis. Quand un
terme change de sens, c'est ce fichier qui fait foi — trancher ici avant
d'écrire specs, tests ou textes d'interface.

## Concepts

**Configuration**
Groupe de matchs partageant la même signature. C'est l'unité d'analyse de
l'Observatoire : on mesure comment une configuration a performé sur des
résultats réels et vérifiés.

**Signature**
Combinaison des favoris de 4 blocs : Résultat (1/X/2), BTTS (Oui/Non),
Mi-temps (1/X/2) et profil de buts (G1 à G4). « ? » = bloc non observé sur
ce match.

**Marge (configuration marginale)**
Regroupement de matchs défini par 1 à 3 blocs connus de la signature, les
autres blocs restant libres (« * »). Plus large qu'une configuration, il
rassemble plus de matchs mais décrit un profil moins précis. Dans
l'interface : « Par bloc », « Config. 2 blocs », « Config. 3 blocs ».

**Croisement**
Périmètre défini par deux dimensions à la fois (configuration × ligue,
configuration × marché, marché × ligue, zone × marché). Plus fin qu'une
dimension seule, il contient donc moins de matchs joués évaluables et son
taux est plus instable.

**Profil de buts (G1–G4)**
Direction favorite des lignes Plus/Moins de 1,5, 2,5 et 3,5 buts.
G1 = moins de partout, G4 = plus de partout.

**Marché**
L'un des huit marchés observés : Résultat (1X2), BTTS, Mi-temps, Plus/Moins
de 1,5 / 2,5 / 3,5 buts, Mi-temps / fin et Score exact.

**Favori**
Issue la plus probable d'un marché, d'après la probabilité consensuelle.
Pour le Résultat (1X2), c'est le favori de ce marché qui est comparé au
score final.

**État de mouvement du favori**
Classement de la variation de probabilité du favori entre l'ouverture et
le dernier relevé retenu : `hausse_forte`, `hausse_faible`, `stable`,
`baisse_faible`, `baisse_forte`. Il se lit toujours avec l'échantillon et
le taux de confirmation réel associé, jamais comme une prédiction.

**Mouvement avant coup d'envoi**
Variation entre l'ouverture et le dernier relevé situé avant le coup
d'envoi du match. C'est la variante predictive : elle ne peut pas avoir
vu le résultat.

**Mouvement tous relevés**
Variation entre l'ouverture et le dernier relevé collecté, y compris
d'éventuels relevés postérieurs au coup d'envoi. C'est la variante
descriptive, celle des fiches matchs existantes : sur un match collecté
en retard, elle peut refléter le match en cours plutôt que le marché
d'avant-match.

## Mesures

**Taux de confirmation**
Part des matchs joués où le favori du marché Résultat (1X2) correspond au
score final. Calculé uniquement sur les matchs évaluables (favori présent).

**Précision (Brier)**
Erreur quadratique entre probabilités annoncées et issues réelles : plus
elle est basse, plus les probabilités étaient justes. Les échelles diffèrent
selon les marchés (favori seul ou toutes issues) : aucun seuil qualitatif
ne s'applique universellement.

**ROI simulé**
Simulation à mise fixe de 1 unité sur les résultats passés, sur cotes de
clôture à défaut de cote enregistrée. Affiché dès qu'il est calculable
(au moins un pari coté), mais neutralisé et marqué « non concluant » sous
50 paris cotés : à lire avec le nombre de matchs joués. Ce n'est pas un
gain garanti.

**Meilleur marché**
Marché au ROI simulé le plus élevé du périmètre affiché (configuration,
ligue, zone), parmi ceux dont le ROI est calculable. C'est un maximum choisi
après coup, donc indicatif par construction ; l'affichage en titre retient
le ROI poolé du périmètre (tous marchés confondus), neutralisé et marqué
« non concluant » sous 50 paris cotés.

**ROI du marché (tous matchs)**
ROI simulé du marché lui-même, sur tous les matchs (fiche d'un marché).
À ne pas confondre avec le meilleur marché d'une configuration.

**Meilleure configuration**
Configuration au taux de confirmation le plus élevé parmi celles d'au
moins 100 matchs joués évaluables (seuil exploitable ; sinon l'accueil
signale qu'aucune preuve ne suffit encore), mise en avant sur l'accueil.

**Confirmé / Infirmé**
Issue du favori 1X2 après le score final. « Non évaluable » = favori absent
ou score manquant : le match ne pèse pas dans le taux.

**Petit échantillon**
Moins de 20 matchs joués évaluables : le taux peut varier fortement d'un
match à l'autre. À interpréter avec prudence.

**Échantillon exploitable**
Au moins 100 matchs joués évaluables sur la configuration. En dessous,
les classements sont des tendances à confirmer, pas des recommandations.

**Tendance à confirmer**
20 à 99 matchs joués évaluables : au-dessus du petit échantillon, sous le
seuil exploitable. Un signal à confirmer, pas une recommandation.

**Couverture**
Part des matchs d'une configuration pour lesquels les huit marchés sont
observés (signature complète) ; se lit aussi marché par marché.

**Snapshot**
Relevé des cotes d'un match à un passage de collecte. L'historique des
snapshots d'un match permet de suivre l'évolution des probabilités entre
l'ouverture et la clôture.

**Zone**
Regroupement géographique des ligues par préfixe avant « : » (« ENGLAND: … »).
Une ligue sans préfixe est sa propre zone.

**Suivi**
Périmètre choisi par un utilisateur (configuration, marché, ligue ou
zone) dont il veut voir les prochains matchs et recevoir les alertes.
Un suivi de zone couvre toutes les ligues de la zone.

**Motif**
Configuration dont le taux de confirmation s'écarte du reste des matchs
au-delà du hasard, après correction des comparaisons multiples (FDR).
Minimum 100 matchs joués évaluables.

**Convergences**
Sur un match, marchés où tous les bookmakers désignent le même favori
(neutres et contradictions comptent les désaccords).

## Paiements

**Période de grâce**
Délai de 3 jours suivant la date d'expiration payée d'un abonnement Pro,
pendant lequel l'accès reste actif le temps de renouveler. La date payée
ne change pas : la grâce se mesure à partir d'elle.

**Rappel d'échéance**
Avertissement envoyé à un abonné 3 jours puis 1 jour avant l'expiration
de son accès Pro — par Telegram quand le bot peut lui écrire, sinon
visible dans son espace de l'app.

**Paiement partiel**
Montant reçu inférieur au prix d'une formule : il ne donne aucun accès
tant que le total dû n'est pas couvert. Seul un paiement soldé active ou
prolonge l'abonnement.

**Code promo**
Avantage ponctuel créé par l'administrateur — réduction en pourcentage
sur le prix d'une formule, ou jours offerts crédités immédiatement —
valable jusqu'à sa date d'expiration ou l'épuisement de son plafond
d'utilisations, et utilisable une seule fois par personne.

**Affilié**
Utilisateur qui recommande l'abonnement au moyen de son lien ou de son
code affilié personnel.

**Filleul**
Utilisateur rattaché à un affilié par son premier lien ou code affilié :
ce rattachement est définitif et ne peut pas être soi-même.

**Commission**
Part de 20 % du montant réellement payé par un filleul pendant les
180 jours suivant son rattachement, due à son affilié et versée
manuellement par l'administrateur.
