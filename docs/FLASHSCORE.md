# Flashscore — inspection des flux XHR (2026-11-29)

Contrairement à Sofascore, **Flashscore répond depuis cette IP datacenter** :
aucun cookie, aucun challenge, aucun proxy. Un en-tête statique `x-fsign`
ouvre le feed des matchs, et un GraphQL à requête persistée donne les cotes de
tous les bookmakers du pays demandé, marchés secondaires compris.

## Verdict

- **Matchs** : feed complet par journée, format propriétaire, ~600 Ko pour une
  date (951 matchs aujourd'hui, 231 demain au moment du test).
- **Cotes** : 1 appel par match, mais il renvoie **tout** : 8 bookmakers
  français, 10 types de marchés, 3 périodes, cote d'ouverture + cote courante.
- **Marchés secondaires confirmés** : BTTS, Over/Under (lignes 0,5 à 8,5
  observées), handicap asiatique et européen, double chance, draw no bet, score
  exact, mi-temps/fin de match, pair/impair — sur `FULL_TIME`, `FIRST_HALF` et
  `SECOND_HALF`.
- **Fragilité** : ce n'est pas une API publique. La requête est adressée par un
  hash (`_hash=oce`) qui peut disparaître sans préavis, et les CGU Flashscore
  interdisent l'extraction automatisée. C'est désormais la source unique du Lab
  v2, mais avec un débit volontairement faible, un volume borné et un
  disjoncteur : à traiter comme une brique d'analyse interne, pas comme un
  service public de redistribution.

## Endpoints

| Endpoint | Contenu | Testé |
|---|---|---|
| `GET https://local-global.flashscore.ninja/2/x/feed/f_1_{offset}_3_en_1` | Matchs du jour `offset` (0 = aujourd'hui, 1 = demain, -1 = hier) | 200, 572 Ko |
| `GET https://www.flashscore.com/x/feed/f_1_{offset}_3_en_1` | Même feed en same-origin | 200 |
| `GET .../x/feed/df_hh_1_{id}` | Confrontations directes | 200, 84 Ko |
| `GET .../x/feed/df_st_1_{id}` | Statistiques | non testé ici |
| `GET .../x/feed/dc_1_{id}` | En-tête du match, `DX` = onglets disponibles (`OD`, `HH`, `LI`…) | 200 |
| `GET https://global.ds.lsapp.eu/odds/pq_graphql?_hash=oce&eventId={id}&projectId=2&geoIpCode={pays}&geoIpSubdivisionCode={sub}` | Cotes de tous les bookmakers, tous marchés | 200 |

**Sans `x-fsign`** → `401` (page d'erreur HTML). La valeur observée est
`SW9D1eZo`, identique sur toutes les requêtes (pas de signature par appel).

**Endpoints de cotes historiques, désormais morts** :

- `dho_1_{id}` → `301` vers `2.flashscore.ninja/...` puis `404` ;
- `df_od_1_{id}` → `200` avec un corps `0` (onglet vide) ;
- `df_dos_1_{id}_1` → `200` mais uniquement un bandeau publicitaire bet365.

## Format du feed

Enregistrements séparés par `~`, champs par `¬`, clé/valeur par `÷` :

```
ZA÷ENGLAND: Premier League¬ZEE÷dYlOSQOD¬...
AA÷0Y5Zf24m¬AD÷1795987800¬AB÷1¬AE÷Corinthians¬AF÷Gremio¬AG÷0¬AH÷0¬...
```

| Clé | Sens |
|---|---|
| `AA` | identifiant du match (8 caractères, réutilisé par le GraphQL) |
| `AD` | coup d'envoi (timestamp Unix) |
| `AB` | statut : `1` à venir, `2` en direct, `3` terminé |
| `AE` / `AF` | équipe domicile / extérieur |
| `AG` / `AH` | score domicile / extérieur |
| `ZA` | compétition (en-tête de groupe) |
| `ZEE` | identifiant de compétition |

## Réponse des cotes

```
data.findOddsByEventId
├── eventId
├── settings.bookmakers[]        // { bookmaker: { id, name }, numOrder, premiumStatusId }
└── odds[]                       // une ligne par (bookmaker, bettingType, bettingScope)
    ├── bookmakerId
    ├── bettingType              // HOME_DRAW_AWAY, OVER_UNDER, BOTH_TEAMS_TO_SCORE, …
    ├── bettingScope             // FULL_TIME, FIRST_HALF, SECOND_HALF
    ├── hasLiveBettingOffers
    └── odds[]                   // { value, opening, active, handicap: { value },
                                 //   selection, bothTeamsToScore, score, winner,
                                 //   eventParticipantId, result }
```

- `value` = cote courante, `opening` = cote d'ouverture → axe ouverture → clôture.
- `active: false` = marché suspendu.
- Le sens du pari est porté par un champ différent selon le type :
  `eventParticipantId` (1X2, double chance, draw no bet, handicaps),
  `selection` (`OVER`/`UNDER`, `ODD`/`EVEN`), `bothTeamsToScore` (booléen),
  `score` (`3:1` pour le score exact), `winner` (`1/X`, `X/1` pour MT/FT),
  `handicap.value` pour la ligne.

## Marchés observés

Sur Corinthians–Gremio (GB, 20 bookmakers) : 353 lignes, 10 types, 1 577 cotes.

| `bettingType` | Périodes |
|---|---|
| `HOME_DRAW_AWAY` | FT, 1re MT, 2e MT |
| `OVER_UNDER` | FT, 1re MT, 2e MT |
| `BOTH_TEAMS_TO_SCORE` | FT, 1re MT, 2e MT |
| `DOUBLE_CHANCE` | FT, 1re MT, 2e MT |
| `DRAW_NO_BET` | FT, 1re MT, 2e MT |
| `ASIAN_HANDICAP` | FT, 1re MT, 2e MT |
| `EUROPEAN_HANDICAP` | FT, 1re MT, 2e MT |
| `CORRECT_SCORE` | FT, 1re MT, 2e MT |
| `ODD_OR_EVEN` | FT, 1re MT, 2e MT |
| `HALF_FULL_TIME` | FT |

## Effet du paramètre `geoIpCode`

Les bookmakers et donc les cotes dépendent du pays demandé (test sur le même
match) :

| Géo | Bookmakers | Lignes | Exemples |
|---|---|---|---|
| `GB` | 20 | 353 | bet365, BetMGM.uk, Betfred, Unibetuk, Betway |
| `FR` | 8 | 56–102 | Betclic.fr, Winamax, Unibet.fr, Pmu, Betsson.fr, Bet365.fr, bwin.fr, NetBet.fr |
| `DE` | 7 | 122 | Neobet, bwin, Oddset.de, Winamax.de, Interwetten |
| `IT` | 13 | 189 | bet365.it, Sisal, GoldBet, Eurobet.it |
| `US` | 3 | 9 | Kalshi, Polymarket.usa, Novig |

La France est directement exploitable : les huit opérateurs ANJ sont présents
et couvrent tous les types de marchés.

## Limites constatées

1. **Paramètres stricts** : les cinq paramètres sont obligatoires ; un
   paramètre en trop ou un `eventId` inconnu renvoie `400` (page HTML, pas du
   JSON), un `_hash` inconnu renvoie `404 Query not stored`.
2. **Pas de filtre** : impossible de demander un seul bookmaker ou un seul
   marché ; chaque appel renvoie tout le tableau (56 Ko à 755 Ko selon le pays
   et le match). Pour 231 matchs français, compter ~20 Mo par collecte.
3. **Pas d'historique intraday** : uniquement ouverture + cote courante, sans
   horodatage des mouvements. Le Lab conserve un snapshot par passage (phase
   `opening` puis `close`), donc une trajectoire ouverture → clôture, mais pas
   de courbe horaire.
4. **Requête persistée non documentée** : le hash `_hash=oce` peut être retiré
   ou remplacé lors d'un déploiement Flashscore, sans annonce.
5. **Cotes live** : présentes via `hasLiveBettingOffers` et `active` quand le
   match est en cours, mais l'endpoint est le même (pas de flux dédié).
6. **Cadre légal** : les CGU Flashscore interdisent la collecte automatisée ;
   les cotes affichées sont informatives. Toute réutilisation publique impose
   la mention 18+ et la vérification des règles ANJ applicables aux sources externes.

## Intérêt pour Truevalue

- Les marchés secondaires **BTTS, handicap, score exact, MT/FT** manquaient au
  catalogue TheRundown ; Flashscore les fournit déjà normalisés par type et
  période, avec l'ouverture. Le BTTS est le gain réel : c'est le quatrième bloc
  de la signature Observatoire qui était vide.
- Les cotes françaises (Betclic, Winamax, PMU…) permettraient une 5e source
  réellement comparable aux écarts Betfair × Polymarket.
- Contraintes restantes : volume par collecte, absence d'historique horodaté,
  hash non contractuel et interdiction des CGU. D'où le branchement prudent
  décrit ci-dessous.

## Intégration au Observatoire

Le client `src/flashscore.js` remplace TheRundown (`src/theRundown.js` supprimé).
Il collecte `1x2`, `half-time`, `btts`, `over-under-1-5/2-5/3-5`,
`half-full-time` (mi-temps / fin de match) et `correct-score` (score exact,
grille commune 0:0–4:4 exigée complète chez chaque bookmaker retenu), agrège
les bookmakers en une médiane par issue et conserve le détail dans
`oddsByBookmaker`. Le pays des
bookmakers est réglé par `FLASHSCORE_GEO` (FR par défaut) ; tous les
bookmakers renvoyés pour ce pays sont agrégés, sans filtre français.

| Garde-fou | Valeur par défaut |
|---|---|
| Appels séquentiels | oui |
| Délai entre appels | 0,8× à 1,5× `FLASHSCORE_DELAY_MS=1500` (tiré à chaque appel) |
| Ordre des matchs | mélangé à chaque lot |
| Compétitions | toutes celles du feed, aucun filtre |
| Matchs par date | aucun plafond, mais des lots de 0,6× à 1,4× `LAB_BATCH_SIZE=20` |
| Marchés requis | au moins 3 des 8 marchés Lab, sinon le match est écarté (`ignores`) ; en dessous de 8, la signature porte des « ? » |
| Retry 429/5xx | `Retry-After` puis backoff, 2 tentatives |
| 403 | disjoncteur 30 min, date non marquée collectée |
| Cotes toutes en échec | date non marquée, lot retenté au même offset |
| Cote d'ouverture | `opening` agrégé en `openingOdds` par issue (médiane) |
| Identité des équipes | mapping domicile/extérieur du payload quand il existe, sinon ordre du feed |
| Cohérence du score | somme des périodes de `df_sui_1_{id}` comparée aux champs `AG`/`AH` |
| Parallélisme cron/admin | verrou d'exécution |
| Journées collectées automatiquement | J0 (jour courant) et J-1 à J-`LAB_BACKFILL_DAYS` (3) |
| Lots par passage de cron | 1 pour J0 + 1 pour le plus ancien jour manquant |

Le jour courant est collecté comme les autres : à chaque passage de cron, un lot
de ses matchs est tenté, donc les cotes des rencontres à venir sont rafraîchies
et les scores (final et mi-temps) arrivent dès que le match est terminé. La date
du jour reste hors de `collectedDays` : elle est reprise à chaque passage.

Une collecte manuelle de toute une date reste possible via
`POST /api/observatoire/collect-flashscore` (admin).

## Rejouer l'inspection

```bash
node scripts/flashscore-probe.mjs --date 2026-11-30 --geo FR
node scripts/flashscore-probe.mjs --event 0Y5Zf24m --geo GB --bookmaker 16 \
  --dump artifacts/flashscore
```

La sonde lit le feed de la date, enchaîne sur les cotes du premier match à
venir (ou de `--event`), résume bookmakers, types de marchés, 1X2, BTTS,
Over/Under, handicap et score exact avec ouverture → courante, puis conclut :

- `0` feed et cotes récupérés ;
- `1` feed OK mais cotes rejetées (paramètres, hash, eventId) ;
- `2` feed refusé (401/403) — vérifier `FLASHSCORE_FSIGN` et l'IP.

Variables : `FLASHSCORE_FEED_HOST`, `FLASHSCORE_FSIGN`, `FLASHSCORE_UA`.
