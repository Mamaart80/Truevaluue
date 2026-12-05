# Observatoire historique — module autonome

Objectif : refaire l'analyse de l'**Observatoire** (signatures, métriques,
calibration) sur des **données historiques**, avec BetExplorer comme source
primaire et OddsPortal en repli.

**Isolement** : tout le code est dans le nouveau dossier `historique/`. Aucun
fichier existant n'a été réécrit, à part 4 petites insertions de branchement dans
`server.js` (voir [`docs/INTEGRATION.md`](docs/INTEGRATION.md)). Le moteur pur
`src/labV2.js` est une copie vendored de `src/labV2.js` du dépôt principal.

Le module tourne dans le même service Render, sous le préfixe
`/observatoire-historique`, avec sa page dédiée et ses propres clés dans
`app_state` Supabase.

## État

- [x] Exploration OddsPortal (pages d'archives, endpoints XHR, schéma de chiffrement)
- [x] Exploration BetExplorer (résultats, cotes, ouverture) — source retenue
- [x] Parseur de résultats BetExplorer (380 matchs par saison)
- [x] Client de cotes + déchiffrement OddsPortal
- [x] Adaptateur vers le format d'observation de l'Observatoire
- [x] Collecteur séquentiel reprenable
- [x] Tests sur fixtures (aucun réseau) + smoke test réel 1 match
- [ ] Collecte d'une saison complète (débit volontairement lent)
- [x] Branchement sur le service Render (préfixe dédié + cron partagé + Supabase)
- [ ] Collecte d'une saison complète (débit volontairement lent)

## Utilisation

```bash
cd /workspaces/Truevaluue/historique
node --test

# Un match, pour vérifier
node scripts/collect-season.mjs --limit 1 --delay 2500 \
  --out data/observations/smoke.json

# Une saison complète, reprenable (le fichier est réécrit après chaque match)
node scripts/collect-season.mjs --delay 3000 \
  --ht-url 'https://www.oddsportal.com/football/england/premier-league-2024-2025/results/' \
  --out data/observations/premier-league-2024-2025.json
```

Options utiles : `--opening-bookies 3` récupère l'ouverture pour les 3 premiers
bookmakers de chaque marché (1 appel par issue) ; `--limit N` borne la collecte.

Les observations sont écrites dans `data/observations/*.json`. Le format est
celui de l'Observatoire : `markets`, `signature`, `intensity`, `concordance`,
`snapshots`, `source: 'betexplorer'`, `provenance`. Une valeur absente reste
`null` : aucune cote ni aucun score n'est inventé.

Une fois déployé, la page est servie sur
`https://<service>/observatoire-historique`. Le cron Cloudflare existant
déclenche un lot de 8 matchs toutes les 10 minutes via `/api/cron/sync`.

Voir [`docs/SOURCES.md`](docs/SOURCES.md) pour les endpoints, la cartographie des
marchés, les limites de débit et le cadre légal, et
[`docs/INTEGRATION.md`](docs/INTEGRATION.md) pour le branchement exact.
