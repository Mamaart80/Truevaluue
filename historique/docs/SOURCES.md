# Sources historiques — OddsPortal / BetExplorer

## Conclusion courte

BetExplorer et OddsPortal sont deux sites sœurs : **mêmes identifiants d'événement**
(`hnqjYTeK`, etc.), mêmes cotes, mêmes bookmakers. BetExplorer est nettement plus
simple à exploiter : HTML serveur pour les résultats, endpoints JSON en clair pour
les cotes, pas de chiffrement côté client. Il est donc devenu la source primaire de
ce module. OddsPortal reste implémenté comme source de repli et pour le
bloc mi-temps.

## BetExplorer — ce qui fonctionne

| Usage | URL | Format |
|---|---|---|
| Résultats d'une saison | `/football/{pays}/{ligue}-{saison}/results/` | HTML serveur, **380 matchs d'un coup** (scores + cotes 1X2 de clôture + date) |
| Cotes d'un marché | `/match-odds/{eventId}/1/{1x2\|bts\|ou}/odds/?lang=en` | JSON `{odds: "<table HTML>"}` |
| Historique d'une cote | `/archive-odds/{outcomeId}/{bookmakerId}/{bt}/{sc}/{hcp}/` | JSON `[{date, odd, change}]`, ouverture en dernier |
| Onglets de marchés | `/gres/ajax/betting-type-tabs.php?e=...&b=...&s=...&h=...&p=...` | JSON `{tabs: html}` |

Codes de paris valides : `1x2`, `ou`, `bts`, `ah`, `ha`, `dc`. Le scope `sc=2`
est le temps réglementaire, `sc=3` la première mi-temps (côté OddsPortal).

Chaque cellule de cote porte `data-odd`, `data-oid`, `data-pos`, `data-bt`,
`data-sc`, `data-hcp`, `data-bookmaker-id`. Libellés déduits sans invention :

- 1X2 : `outcomeId` → `{1, X, 2}` via la page de résultats (ordre contrôlé par le score) ;
- BTTS : `data-pos = y|n` → `Oui|Non` ;
- Over/Under : `data-pos = 1|2` → `Over|Under`, ligne lue dans `data-hcp`.

Limites observées : 429 après quelques dizaines d'appels rapides ; le client est
donc séquentiel, espacé (2,5 s par défaut), avec jitter et back-off. Aucun
parallélisme.

## OddsPortal — ce qui fonctionne et ce qui est fragile

- La page `/football/{pays}/{ligue}-{saison}/results/` est servie en HTML mais ne
  contient que **50 matchs par page** ; son flux Next.js embarque en plus
  `partialresult` (score mi-temps) et les 3 cotes 1X2 pour ces 50 matchs.
- Les endpoints `/proxy/ajax-event-data-shell/{eventId}/0/` et
  `/proxy/match-event/{v}-{sport}-{eventId}-{bt}-{sc}.dat?geo=en&lang=en`
  répondent avec une charge chiffrée : base64 autour de `cipherB64:ivHex`,
  PBKDF2(pass, salt, 1000, SHA-256) → AES-256-CBC, puis gzip. Clé et sel sont
  publics dans le bundle Next.js (`src/oddsportal-client.mjs` les reimplémente).
- Le flux `bt=1, sc=2` donne la 1X2 temps plein, `bt=1, sc=3` la 1X2 mi-temps,
  `bt=2, sc=2` les Over/Under par ligne (`handicapValue`), `bt=13, sc=2` le BTTS.
- **Fragilité** : le navigateur local se fait 429 sur les endpoints XHR, et les
  pages HTML elles-mêmes finissent par être bloquées après quelques requêtes.
  Le collecteur ne les utilise que pour une poignée d'appels par saison et
  dégrade vers une signature partielle sans inventer de valeur.

## Équivalence avec l'Observatoire existant

L'Observatoire d'origine (Flashscore) exige six marchés : 1X2, mi-temps, BTTS et
Over/Under 1,5 / 2,5 / 3,5. Sa signature a 4 blocs : favori 1X2, BTTS, mi-temps
et profil de buts. L'adaptateur (`src/lab-observation.mjs`) produit exactement la
même forme d'observation : `markets` avec `odds`, `consensusOdds`, `openingOdds`,
`oddsByBookmaker`, `probPct`, `rawPct`, `signature`, `intensity`, `concordance`,
`snapshots`, `source`.

Deux écarts assumés et documentés :

1. Le bloc **mi-temps** n'est disponible que si `--ht-url` (OddsPortal) répond ;
   sinon la signature contient `?` et `complet: false` — jamais une cote inventée.
2. Les cotes **d'ouverture** ne sont récupérées qu'avec `--opening-bookies N`
   (N requêtes `/archive-odds/` par issue) ; sans elles `openingOdds` est `null`
   et la vue « Mouvements » n'a pas de trajectoire. La signature, elle, ne dépend
   que des cotes de clôture.

## Cadre légal

Ces sites interdisent l'extraction automatisée dans leurs CGU. Ce projet reste
une brique d'analyse interne, lente et interruptible ; il ne redistribue aucune
cote et ne doit pas être exposé comme service public.
