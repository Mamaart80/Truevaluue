# Plan de correctif minimal — connexion Telegram (approbation requise avant patch)

1. **`parseRoute()` (site/app.js)** : retirer les paramètres de lancement
   Telegram du fragment avant le routage
   (`tgWebAppData`, `tgWebAppVersion`, `tgWebAppPlatform`,
   `tgWebAppStartParam`) — le fragment de lancement retombe sur
   l'accueil ; un éventuel `#/route` après les paramètres reste routé.
   C'est LA correction de la page « Introuvable » à l'ouverture.
2. **`site/index.html`** : ajouter
   `<script src="https://telegram.org/js/telegram-web-app.js"></script>`
   dans le `<head>` (avant le module app ; CSP déjà compatible).
   `window.Telegram.WebApp.initData` devient disponible dans la Mini App :
   auth, thème et langue Telegram suivent le code existant, inchangé.
3. (Optionnel, même lot) Ne pas émettre le POST `syncFollows` au boot
   quand il n'y a ni session ni suivi (bruit 401 anonyme).

Aucune donnée, aucun secret, aucun changement serveur. Vérification :
build/lint/tests, déploiement Worker, re-simulation Playwright
(URL `#tgWebAppData=…` → accueil ; faux SDK → POST auth émis ; navigateur
classique inchangé).

Retour arrière : redéployer le Worker précédent ; le HTML statique
revient à l'état actuel.
