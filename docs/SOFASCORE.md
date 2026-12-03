# Sofascore — inspection des flux XHR (2026-11-29)

Objectif : savoir si Sofascore peut fournir les **matchs**, leurs **cotes** et les
**marchés secondaires** pour Truevalue. Ce document consigne ce qui est
documenté, ce qui a été testé, et ce qui reste invérifiable depuis ce réseau.

## Verdict

- **Les données existent** côté API non officielle : programme du jour, cote
  principale 1X2 de chaque match, tableau complet des marchés d'un événement,
  historique de mouvement de la cote principale, liste des bookmakers par pays.
- **L'accès n'est pas libre.** L'edge renvoie `403 {"error":{"code":403,"reason":"Forbidden"}}`
  pour *tous* les chemins — y compris la page d'accueil HTML — depuis une IP
  datacenter (AS8075, Londres). Ce n'est pas une route disparue : c'est un refus
  de client/IP.
- **Ce n'est donc pas une source exploitable en production aujourd'hui** sans
  navigateur headless (challenge JS/TLS) ou proxy résidentiel payant, et sans
  décision de conformité (voir plus bas).

## Endpoints

Base : `https://api.sofascore.com` (`www.sofascore.com/api` proxifie la même chose).
`{provider}` = identifiant de bookmaker ; `1` = bet365, celui que l'app affiche
par défaut.

| Endpoint | Contenu | Statut |
|---|---|---|
| `GET /api/v1/sport/football/scheduled-events/{YYYY-MM-DD}` | Tous les matchs de la date (`events[]`, `hasNextPage`) | Documenté, non vérifié ici (403) |
| `GET /api/v1/sport/football/odds/{provider}/{YYYY-MM-DD}` | Cote principale de **tous** les matchs de la date, sous forme de map `odds[eventId]` | Documenté par sources tierces, non vérifié ici |
| `GET /api/v1/event/{id}/odds/{provider}/all` | **Tous les marchés** de l'événement, principal + secondaires | Documenté, non vérifié ici (403) |
| `GET /api/v1/event/{id}/odds/{provider}/featured` | Sous-ensemble « marché principal » | Documenté, non vérifié ici |
| `GET /api/v1/event/{id}/odds/{provider}/changes` | Historique de mouvement de la cote principale | Documenté, non vérifié ici |
| `GET /api/v1/odds/providers/{pays}/web` | Bookmakers disponibles (`id`, `name`) | Documenté, non vérifié ici |
| `GET /api/v1/event/{id}` | Fiche match (équipes, tournoi, `startTimestamp`) | Documenté, non vérifié ici |
| `GET /api/external/v1/betting-odds/{prematch\|live}/{event}` | Cotes **officielles** (Swagger public) | `Authorization: Bearer` obligatoire → offre partenaire |

## Forme des réponses (d'après la documentation publique)

```
scheduled-events → { events: [{ id, startTimestamp, status.type,
                                tournament.name, homeTeam.name, awayTeam.name }],
                     hasNextPage }

odds/{provider}/{date} → { odds: { "<eventId>": { choices: [
                             { name: "1", decimalValue, fractionalValue },
                             { name: "X", ... }, { name: "2", ... } ] } } }

event/{id}/odds/{provider}/all → { eventId,
                                   markets: [{ id, name, isMain, suspended,
                                               choices: [{ name, decimalValue,
                                                           fractionalValue,
                                                           initialDecimalValue,
                                                           sourceId }] }] }

event/{id}/odds/{provider}/changes → { changes: [...] }   // points de mouvement
```

`isMain` sépare le marché principal (1X2) des secondaires ; `suspended`
signale un marché gelé, `initialDecimalValue` donne la cote d'ouverture
(équivalent de l'axe ouverture → clôture de l’Observatoire).

## Marchés secondaires

Le contenu dépend du bookmaker et du pays résolus par l'appelant, et
l'ensemble exact n'est pas garanti (un 404 signifie « aucune cote publiée pour
ce match »). Les familles classiquement présentes dans ce tableau :
double chance, Over/Under (lignes 0,5 à 5,5), BTTS, handicaps asiatiques,
résultat mi-temps, mi-temps/fin de match, nombre de buts exact, premier buteur.
Le schéma à plat `markets[]` + `choices[]` est directement normalisable, mais
les noms sont localisés : un mapping stable par `id` de marché est nécessaire
avant tout calcul.

## Contraintes d'accès constatées

1. `403` dès le premier octet, sur tous les chemins, sans distinction
   200/404 : blocage à l'edge, pas une erreur de route.
2. `X-Requested-With` est requis par leur WAF (ajouté dans le script, sans
   effet ici).
3. Les IP datacenter sont refusées indépendamment des en-têtes ; un client
   navigateur (Chromium headless + challenge résolu) ou un proxy résidentiel
   est nécessaire. Un cookie de session valide (`cf_clearance`) peut suffire
   tant qu'il vit.
4. Sofascore ne fournit **pas** d'API publique : leur FAQ indique que les
   accords avec les fournisseurs de données interdisent la redistribution, et
   leurs CGU limitent l'usage à un usage personnel non commercial.

## Conséquences pour Truevalue

- Les cotes Sofascore sont celles d'un **seul** bookmaker (bet365), pas un
  consensus de marché : elles ne remplacent ni Arbworld/Betfair ni Polymarket
  pour le calcul d'écarts, tout au plus une 5e source de contrôle.
- Les marchés secondaires (BTTS, handicaps, O/U) sont précisément ce que
  Flashscore le publie sur `FULL_TIME` (TheRundown, l'ancienne source, ne le
publiait pas). C'est le seul apport
  réel, mais il dépend d'un accès payant/proxy et d'une validation juridique.
- Intégration réaliste : proxy résidentiel + cache 60–120 s + mapping par `id`,
  en lecture seule, sans contournement de challenge.

## Comparaison

Flashscore, testé le même jour, expose les mêmes familles de marchés **sans
cookie ni proxy** (feed `x-fsign` + GraphQL `_hash=oce`), avec les bookmakers
français et la cote d'ouverture. Voir [`FLASHSCORE.md`](FLASHSCORE.md) : c'est
la piste la plus réaliste des deux pour les marchés secondaires.

## Rejouer l'inspection

```bash
node scripts/sofascore-probe.mjs --date 2026-11-29
node scripts/sofascore-probe.mjs --event 14025013 --provider 1 --country FR \
  --dump artifacts/sofascore
```

Le script essaie les six routes dans l'ordre, affiche code HTTP, taille et
latence, résume le schéma (nombre de matchs, marchés, clés), écrit les
réponses brutes avec `--dump`, et conclut :

- `0` cotes complètes récupérées ;
- `1` API joignable mais pas de cotes pour cet événement/provider ;
- `2` refus systématique (IP ou challenge) — c'est le cas depuis ce réseau.

Variables : `SOFASCORE_COOKIE` (cookie de session), `SOFASCORE_UA`,
`SOFASCORE_HOST`.
