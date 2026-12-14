# Truevalue

- **But** : l’**Observatoire des marchés** — enregistrer les cotes Flashscore (source unique), explorer les signatures de marché et mesurer quelles configurations ont réellement fonctionné sur des résultats vérifiés. L’ancienne fonctionnalité Écarts (Arbworld × Polymarket) a été abandonnée. **Outil d’analyse statistique, 18+, aucun gain garanti.**
- **Prérequis** : Node.js ≥ 22.13 (voir `engines` dans `package.json`) et npm. `node:sqlite` est utilisé à partir de Node 22.5 ; un repli JSON lecture/écriture couvre les versions antérieures.
- **Configuration** : copier `.env.example` vers `.env`. `ADMIN_PASSCODE` est obligatoire en production (amorçage/secours de l’auth admin par session). Voir la section conformité ci-dessous avant toute monétisation.
- **Lancement** : `npm install` puis `npm start` (ou `npm run dev`) ; écoute sur `PORT` (3000 par défaut).
- **Tests** : `npm run build`, `npm run lint` et `npm test` avant chaque commit. `npm run verify:ui` lance la vérification navigateur (Playwright Chromium) de l'interface finale ; `npm run audit:ui` lance le contrôle qualité strict (axe-core accessibilité, erreurs JS/réseau/CSP, responsive, clavier, multilingue) ; captures dans `/tmp/opencode/truevalue-*.png`.

## Surface HTTP

- **Interface** : `/` (Observatoire seul : Découvrir · Explorer · Mon espace), modules ES servis depuis `/modules/`. Suivis et préférences mémorisés localement ; alertes Telegram via Mon espace. La maquette de référence est `truevalue-ui.html` et l'historique des changements `TRUEVALUE_UI_CHANGELOG.md`.
- **Alertes** : `/api/v2/alertes` (état + activation, utilisateur Telegram authentifié). Les anciennes routes Écarts (`/api/v2/ecarts…`, `/api/compare`, `/api/signals`, `/api/calibration`…) répondent **410 Gone** avec un en-tête `Link` vers l’Observatoire.
- **Paiements & promo** : Stars (`/api/billing/checkout` + webhook Telegram) et crypto NOWPayments (`/api/billing/crypto/checkout` + IPN signé, activation sur `finished` seul) ; codes promo réduction/jours gratuits (`/api/billing/promo/*`, une fois par personne) et affiliation 20 % sur 180 jours (`/api/billing/affiliate/*`), gestion des codes et solde des commissions dans la page admin dédiée `#/admin`.
- **Observatoire** (Flashscore, source unique) : `/api/observatoire/*` — voir [`docs/OBSERVATOIRE.md`](docs/OBSERVATOIRE.md).
- L’ancienne interface `/legacy` et les routes sources Arbworld/Polymarket/ESPN/SportScore ont été supprimées avec la fonctionnalité Écarts.
- Bot Telegram : `/start`, `/alertes`, `/stop` via `POST /api/billing/telegram-webhook` avec le secret `X-Telegram-Bot-Api-Secret-Token`.

## Conformité (décisions du propriétaire)

- **Collecte Flashscore** : respecter le throttle intégré (délai plancher 200 ms, disjoncteur anti-ban) ; ne jamais marteler le feed.
- **Contenu lié aux paris** : mention 18+ et absence de promesse de gain dans l’UI et les messages Telegram ; vérifier les règles Telegram/ANJ avant toute monétisation.

Déploiement : Render (plan gratuit) + cron Cloudflare + stockage Supabase — guide complet dans [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

Architecture, tables et flux de données : [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Audit initial et décisions de refonte : [`docs/AUDIT.md`](docs/AUDIT.md).
