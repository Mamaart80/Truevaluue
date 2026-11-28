# Laboratoire v2 — Phase 0 + Phase 1

Implémentation du plan `football_market_configuration_lab_plan_v2 (1).md` dans l'application Node existante. API-Football est une **source complémentaire** : Arbworld/Polymarket/ESPN restent en place pour les écarts et les alertes.

## Modules

| Module | Fichier | Rôle |
|---|---|---|
| Data Hub | `src/apiFootball.js` | Collecte quotidienne (fixtures, résultats, cotes), cache brut horodaté, quota et réserve, back-off 429, idempotence, normalisation des réponses. |
| Moteur pur | `src/labV2.js` | Retrait de marge (proportionnel / Shin / puissance), favori, drapeau d'équilibre, 72 signatures, profils de buts, variation ouverture→clôture, métriques (n, période, Wilson, Brier, log-loss, calibration, base rate), FDR Benjamini-Hochberg, ROI indicatif. |
| API | `server.js` (`/api/lab/v2/*`) | Vue générale, configurations filtrables, performance par marché/ligue, convergences, contradictions, mouvements, motifs, comparateur, collecte admin. |
| UI | `site/modules/views/labV2.js` | Onglet « Lab v2 » avec 8 vues. |

Le stockage persistant ajoute deux fichiers dans Cloudflare KV : `lab-observations.json` et `lab-meta.json`. Les valeurs absentes restent `null` / « échantillon insuffisant » : aucune cote n'est inventée.

## Variables d'environnement à ajouter

```env
API_FOOTBALL_KEY=          # obligatoire pour la collecte
API_FOOTBALL_URL=https://v3.football.api-sports.io
API_FOOTBALL_HOST=v3.football.api-sports.io
API_FOOTBALL_RESERVE=10    # requêtes gardées en réserve
# Proxy HTTP à IP de sortie DÉDIÉE (obligatoire pour API-Football en hébergement partagé).
API_FOOTBALL_PROXY_URL=http://utilisateur:motdepasse@hote:port
LAB_MARGIN_METHOD=proportional
LAB_BALANCED_THRESHOLD_PP=4
LAB_MIN_SIGNATURE_N=100
LAB_MIN_LEAGUE_N=20
LAB_PRIORITY_LEAGUES=      # IDs ou noms, ordre de priorité
```

Ne pas committer ces valeurs : `.env` reste gitignoré.

## Source alternative : TheRundown (gratuite)

Si aucune IP dédiée n'est disponible, TheRundown fonctionne depuis une IP partagée :
plan gratuit **20 000 points/jour**, 3 bookmakers, délai 5 min, sans carte bancaire.

- Clé : `THERUNDOWN_API_KEY`, envoyée dans l'en-tête `X-TheRundown-Key`.
- Ligues : `11,12,13,14,15,16,17` (EPL, Ligue 1, Bundesliga, Liga, Serie A, UCL, UEL) — `id`s soccer 10 à 19.
- Marchés : `1` = 1X2 (3 participants domicile/nul/extérieur), `4` = résultat première mi-temps, `3` = Over/Under (lignes 1,5 / 2,5 / 3,5).
- **BTTS n'est pas publié** dans les marchés documentés : le bloc reste `?`, jamais inventé.
- Collecte : `POST /api/lab/v2/collect-rundown` (admin) avec `{"date":"YYYY-MM-DD"}`.
- `/api/lab/v2/overview` expose `source_rundown` (active, quota, ligues).

Le quota est mesuré via les en-têtes `X-Datapoints-*` renvoyés par l'API.

## Sortie réseau dédiée

API-Football suspend les comptes dont les requêtes arrivent depuis une IP partagée (Render, Cloudflare Workers, etc.). Le support exige une **IP de sortie dédiée**, pas seulement une IP statique partagée.

- Seules les requêtes vers `v3.football.api-sports.io` passent par `API_FOOTBALL_PROXY_URL` (`ProxyAgent` undici). Les autres appels (KV, Telegram, ESPN…) gardent la sortie normale.
- Le proxy doit fournir une IP **exclusive**, pas un pool partagé.
- `/api/lab/v2/overview` expose `source.proxy_dedie` pour vérifier que le proxy est actif.
- Après configuration, redonner l'IP au support API-FOOTBALL pour la réactivation du compte.

## Phase 0 — à vérifier dès que la clé est présente

1. `GET /api/lab/v2/overview` → `source.active = true`, quota lisible.
2. `POST /api/lab/v2/collect` (admin) avec `{"date":"YYYY-MM-DD"}` → rapport `fixtures`, `results`, `oddsPages`, `quota`, `warnings`.
3. Vérifier sur une réponse brute d'odds : 1X2, BTTS, Over/Under 1,5/2,5/3,5 et résultat mi-temps ; nombre de bookmakers par ligue.
4. Vérifier les en-têtes de quota et l'heure de réinitialisation (les noms peuvent varier selon le plan).
5. Vérifier la disponibilité des scores mi-temps et les conditions d'usage (stockage/réutilisation).

## Déclenchement de la collecte

```bash
# 1. Se connecter comme admin (POST /api/auth/admin/login avec le passcode)
# 2. POST /api/lab/v2/collect  Authorization: Bearer <token>
#    {"date":"2026-11-27","maxPages":85}
```

Une seule passe de cotes par jour : les cotes API-Football sont mises à jour environ une fois par jour. Le cache brut évite de redemander un match déjà récupéré. En cas de 429, back-off exponentiel ; la collecte s'arrête dès que le quota restant atteint la réserve.

## Limites assumées en Phase 1

- Un snapshot par jour : l'axe variation est **ouverture → clôture**, jamais une trajectoire horaire.
- Les signatures ne sont affichées avec statistiques qu'au-dessus de `LAB_MIN_SIGNATURE_N` (100 par défaut).
- Les cellules marché × ligue sous `LAB_MIN_LEAGUE_N` (20) sont marquées « échantillon insuffisant » ; entre 20 et 100, « fiabilité faible ».
- Les comparaisons de ligues utilisent une correction FDR et le nombre de tests explorés est affiché.
- Le ROI est indicatif uniquement (cotes de clôture, pas de cote réellement obtenue).
- L'intensité reste globale en v1 ; la segmentation par ligue n'est adoptée que si elle prouve un gain.

## Tests

`npm test` couvre les moteurs purs (normalisation, 72 signatures, incohérence des profils, Wilson/FDR/shrinkage, métriques, ROI), le client API (quota, cache, 429), les routes et la protection admin.
