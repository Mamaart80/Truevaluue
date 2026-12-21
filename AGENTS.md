# Truevalue — instructions agent

Tout agent travaillant dans ce repo suit ce fichier. Il complète `README.md`
(objectifs, surface HTTP, conformité) et la documentation de `docs/`
(`ARCHITECTURE.md`, `OBSERVATOIRE.md`, `DEPLOYMENT.md`, `AUDIT.md`).

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues in `Mamaart80/Truevaluue`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context repo: one `GLOSSARY.md` and `docs/adr/` at the root, created lazily by `domain-modeling`. See `docs/agents/domain.md`.

## Travail autonome

### Chaîne de skills par défaut

- `jobs-to-be-done` — cadrer le job utilisateur (jamais en nommant le produit
  ou une solution). Ne pas avancer tant que le diagnostic du skill est < 9/10.
- `grill-me` / `grilling` — challenger un plan ou un design en rounds
  numérotés. Aucune implémentation avant confirmation explicite de l'utilisateur.
- `domain-modeling` — en continu pendant les étapes de décision : challenger
  le vocabulaire, mettre à jour `GLOSSARY.md` dès qu'un terme est résolu
  (aucun détail d'implémentation dans le glossaire), ADR uniquement si la
  décision est difficile à réverser, surprenante sans contexte et issue d'un
  vrai compromis.
- `prototype` — une seule question à la fois, code jetable clairement nommé,
  état visible à chaque action, sans persistance par défaut. Le verdict est
  capturé par écrit ; le prototype part sur une branche jetable hors `main`,
  seule la décision validée (réécrite proprement) entre dans le code réel.
- `to-spec` — synthétiser sans nouvel interview, dans le vocabulaire du
  glossaire et dans le respect des ADR. Proposer les seams de test (les plus
  hauts, en préférant ceux qui existent) et les faire valider avant rédaction.
- `codebase-design`, `tdd`, `diagnosing-bugs` — en exécution : concevoir des
  modules profonds derrière de petites interfaces, tester le comportement aux
  seams pré-approuvés, diagnostiquer les bugs durs en rédigeant les secrets.
- `security-threat-model` et `security-best-practices` — uniquement sur
  demande explicite de l'utilisateur.
- `retention-engagement` — uniquement après mesures par cohortes réelles ;
  l'activation et la survie se mesurent avant toute mécanique d'engagement.
- `find-skills` — pour découvrir un skill manquant ; vérifier installs,
  source et audits avant de recommander ou d'installer.

### Niveaux d'autonomie

Sans demander : explorer le repo, lire le code et les docs, éditer le code,
lancer les vérifications, créer glossaire / ADR / prototypes / specs en
brouillon local.

Avec l'accord de l'utilisateur : valider les décisions finales d'un grill,
valider les seams d'une spec ou d'un TDD, publier une issue ou une spec sur
GitHub dans le flux `to-spec` convenu (label `ready-for-agent`).

Jamais sans demande explicite : push, déploiement, modification de secrets ou
de données de production, commit (sauf branche de prototype jetable, hors
`main`).

### Journal de développement

- Tenir `docs/JOURNAL-DEVELOPPEMENT.md` : à la fin de chaque session de
  travail significative, ajouter une entrée datée (objectif, fait,
  décisions, vérifications, déployé ou non, reste à faire), sans secret.
- Le committer avec le travail de la session quand celui-ci est committé ;
  il ne remplace ni les issues GitHub ni les docs de référence.

### Vérification

Prérequis : Node.js >= 22.13 et npm (voir `engines` dans `package.json`).

- `npm run build` — syntaxe de tous les fichiers JS + assets minifiés.
- `npm run lint` — ESLint + `node --check` sur tous les fichiers JS.
- `npm test` — suite `node --test` (120 tests après l’abandon des Écarts).
- `npm run verify:ui` — vérification navigateur Playwright de l'interface.
- `npm run audit:ui` — audit strict (axe-core, erreurs JS/réseau/CSP,
  responsive, clavier, multilingue).

Lancer au minimum `build`, `lint` et `test` avant de déclarer un changement
terminé.

### Hygiène et contraintes projet

- Rédiger tout secret en `<REDACTED>` dans les sorties, logs et issues
  (`.env`, `ADMIN_PASSCODE`, secret du webhook Telegram, headers d'auth).
- Respecter les changements locaux existants : ne jamais écraser un arbre
  non committé sans accord.
- 18+, aucun gain garanti, outil d'analyse statistique uniquement.
- Collecte Flashscore : respecter le throttle intégré (délai plancher
  200 ms, disjoncteur anti-ban), ne jamais marteler le feed.
