# Diagnostic — page affichée à la connexion sur l'app (2026-12-11)

Méthode : Playwright prod (contexte frais fr-FR, horodatage du premier
paint, URLs de lancement Telegram simulées, SDK Telegram simulé injecté).

## Ce qui s'affiche, selon le canal d'ouverture

### Navigateur classique (`GET /`)
1. HTML statique : header + footer + `<main id="app">` **vide**, nav vide
   tant que le module JS n'a pas tourné.
2. Dès le module chargé : skeleton « Observatoire des marchés —
   Chargement des données… » (t=350 ms et t=1500 ms toujours en
   chargement sur ce poste).
3. Puis l'accueil complet (données en ~4 s) : hero « Meilleure
   configuration », Motifs, Explorer les preuves, footer légal.
   Aucune erreur JS ; `/api/v2/alertes` en 401 (anonyme, attendu),
   plus un POST alertes 401 du `syncFollows` au boot même sans suivi.

### Mini App Telegram (bouton menu → `workers.dev`)
🔴 **Page « Introuvable » affichée à l'ouverture** (reproduit) :
Telegram lance l'app avec `#tgWebAppData=…&tgWebAppVersion=…` dans le
fragment. `parseRoute()` prend ce fragment pour une route inconnue →
depuis le lot 2 (route inconnue explicite, Q8), l'app rend la page
Introuvable au lieu de l'accueil. Avant ce lot, le repli silencieux sur
l'accueil masquait le problème.

🔴 **Connexion Telegram impossible en l'état** : aucun
`<script src="https://telegram.org/js/telegram-web-app.js">` n'est servi
(vérifié dans `site/index.html` et les assets du Worker) alors que
`initTelegram()` dépend de `window.Telegram.WebApp`. Sans SDK :
`window.Telegram === undefined` → pas d'`authenticateTelegram()`, pas de
jeton de session, alertes toujours en 401, thème/langue Telegram ignorés.
Preuve du câblage aval : avec un faux SDK injecté, `POST
/api/auth/telegram` est bien émis (401 attendu avec des données factices).

### Connexion admin (Profil, manuel)
Fonctionne : après saisie du code, le panneau Administration remplace le
formulaire (vérifié en session précédente avec le vrai code, aucune
collecte déclenchée).

## Catégorie de cause

Régression d'intégration Telegram sur deux points indépendants :
(a) paramètres de lancement non filtrés par le routeur (#) ;
(b) SDK Telegram jamais chargé par la page. Le parcours navigateur
classique n'est pas affecté (hors skeleton initial de quelques secondes,
comportement normal).

## Hors cause

Données et API (voir historique : 690 matchs, endpoints 200),
CSP (telegram.org est déjà autorisé en `script-src`),
secret webhook et bouton menu déjà pointés sur workers.dev.
