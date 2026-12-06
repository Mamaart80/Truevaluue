# Truevalue

- **But** : collecter et comparer les cotes football de 4 sources (Arbworld/Betfair, Polymarket, ESPN, SportScore), explorer les signatures de marché dans l’Observatoire (Flashscore) et publier une calibration empirique. **Outil d’analyse statistique, 18+, aucun gain garanti. Non affilié à Betfair ni Polymarket.**
- **Prérequis** : Node.js ≥ 22.13 (voir `engines` dans `package.json`) et npm. `node:sqlite` est utilisé à partir de Node 22.5 ; un repli JSON lecture/écriture couvre les versions antérieures.
- **Configuration** : copier `.env.example` vers `.env`. `ADMIN_PASSCODE` est obligatoire en production et protège l’ancienne interface sous `/legacy`. Voir la section conformité ci-dessous avant toute monétisation.
- **Lancement** : `npm install` puis `npm start` (ou `npm run dev`) ; écoute sur `PORT` (3000 par défaut).
- **Tests** : `npm run build`, `npm run lint` et `npm test` avant chaque commit. `npm run verify:ui` lance la vérification navigateur (Playwright Chromium) de l'interface finale ; `npm run audit:ui` lance le contrôle qualité strict (axe-core accessibilité, erreurs JS/réseau/CSP, responsive, clavier, multilingue) ; captures dans `/tmp/opencode/truevalue-*.png`.

## Surface HTTP

- **Nouvelle interface** : `/` (Écarts avec Résultats et Bilan · Observatoire · Profil), modules ES servis depuis `/modules/`. Multilingue : **anglais par défaut**, français, russe et espagnol ; détection automatique via le compte Telegram puis le navigateur, avec mode « Auto » et choix manuel dans Profil (préférence mémorisée localement). La maquette de référence est `truevalue-ui.html` et l'historique des changements `TRUEVALUE_UI_CHANGELOG.md`.
- **API v2** (snake_case, sans clé interne) : `/api/v2/ecarts`, `/api/v2/ecarts/:id`, `/api/v2/matchs`, `/api/v2/bilan`, `/api/v2/resultats` (ESPN puis repli Observatoire), `/api/v2/sources/status`, `/api/v2/alertes`.
- **Observatoire** (Flashscore, source unique) : `/api/observatoire/*` — voir [`docs/OBSERVATOIRE.md`](docs/OBSERVATOIRE.md).
- **Anciennes routes `/api/*`** : toujours fonctionnelles, marquées `Deprecation`. Ancienne interface : `/legacy` (authentification Basic avec `ADMIN_PASSCODE` ou session admin).
- Bot Telegram : `/start`, `/alertes`, `/stop` via `POST /api/billing/telegram-webhook` avec le secret `X-Telegram-Bot-Api-Secret-Token`.

## Conformité (décisions du propriétaire)

- **Scraping Arbworld** : vérifier CGU/robots.txt, renseigner `SCRAPER_CONTACT`, respecter cache et rate limit ; un mode dégradé existe si le HTML change.
- **Contenu lié aux paris** : mention 18+ et absence de promesse de gain dans l’UI et les messages Telegram ; vérifier les règles Telegram/ANJ avant toute monétisation.
- **Liens Polymarket** : disponibilité légale variable selon le pays (France notamment). `SHOW_PM_LINKS=0` (défaut en production, `render.yaml`) retire tous les liens et garde `pm_url: null` dans l’API v2 ; ne réactiver (`=1`) qu’après validation juridique par le propriétaire.

Déploiement prévu : Render (plan gratuit) + cron Cloudflare + stockage Cloudflare Workers KV — guide complet dans [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md). Rien n'est poussé sur GitHub pour l'instant.

Architecture, tables et flux de données : [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Audit initial et décisions de refonte : [`docs/AUDIT.md`](docs/AUDIT.md).
