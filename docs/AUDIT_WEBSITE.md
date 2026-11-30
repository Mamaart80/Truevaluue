# Audit du site — squirrelscan

## Résultat (30/11/2026)

| | Avant | Après |
|---|---|---|
| Score / grade | **34 / F** (1 page, 3 erreurs) | **99 / A** (5 pages, 0 erreur) |
| Crawl | quick, `--offline --no-publish` | `--level full --refresh` (sign-off) |
| Diff | — | 17 findings supprimés, 0 régression |

Les 3 avertissements restants sont des choix ou du jugement, pas des erreurs :
`core/robots-meta` (noindex **volontaire** : mini-app privée),
`links/no-contextual-inbound` (pages légales liées depuis le footer, choix de
présentation) et `ax/markdown-response` (info : pas de variante Markdown pour
cette interface applicative). Les règles qui ne s'appliquent pas sont
désactivées et documentées dans `squirrel.toml`.

Le site est audité avec le skill `audit-website` et le CLI `squirrelscan`
(`npx squirrelscan`). Le compte n'étant pas connecté, les audits sont locaux,
gratuits et ne publient rien.

```bash
npx squirrelscan audit https://truevalue-zsw1.onrender.com \
  --level quick --format llm --offline --no-publish --refresh
```

La configuration `squirrel.toml` désactive les règles qui ne s'appliquent pas
à une Mini App Telegram privée :

- **Indexation** : le site ne doit pas être indexé (`X-Robots-Tag: noindex,
  nofollow` sur les pages HTML, `<meta name="robots">`). Pas de `robots.txt`
  ni de `sitemap.xml` intentionnellement.
- **Intégration Telegram** : Telegram Web ouvre la Mini App dans une iframe
  `web.telegram.org`. Une CSP `frame-ancestors 'self' https://web.telegram.org
  https://*.telegram.org` est envoyée à la place de `X-Frame-Options` (qui ne
  sait pas autoriser une liste d'origines) : la règle `security/x-frame-options`
  est donc désactivée.
- **Nature applicative** : pas de contenu éditorial (seuil de 300 mots, byline,
  dates de publication, ratio texte/HTML) : ces règles sont désactivées.

Les pages publiques `/about`, `/contact`, `/privacy` et `/terms` sont générées
par `site/legal.js` et servies par `server.js`. Le contact passe par le bot
Telegram `https://t.me/truvaluebot` (aucune adresse email n'est publiée).
`/.well-known/security.txt` et `/llms.txt` sont servis par le serveur.

Les assets de production sont minifiés par `npm run build:assets` (terser) ;
`server.js` sert `site/app.min.js` et `site/style.min.css` quand `NODE_ENV=production`.

## Limites de l'audit offline

`--offline` implique un crawl HTTP sans rendu navigateur : sur une SPA, le texte
généré côté client est invisible pour l'audit. Les règles dépendant du rendu
(contrastes, erreurs JS après chargement, etc.) ne sont pas couvertes. Les
liens externes, la 404 personnalisée et les fichiers sensibles exposés restent
`not checked` tant qu'on ne relance pas avec un probe actif/agressif : un
résultat « non vérifié » n'est jamais un résultat « propre ».
