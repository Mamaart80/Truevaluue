# Étude — Migration des données vers Cloudflare D1

Étude du 22 décembre 2026. **Statut au 22/12/2026 : migration terminée** —
phase 1 blob déployée (`772a1faf`), phase 2a double écriture (`86ecf549`),
phase 2b lectures SQL overview/matchs/mouvements/configurations/
performance/patterns/détecteur (`57159cf0` → `5dc8ddc3`), arrêt des
écritures blob des fichiers-jours et retrait des secrets Supabase du Worker
vérifiés en prod. Seuls les agrégats incrémentaux restent différés
(conditionnels à la croissance du trafic ; les lectures mesurées tiennent
dans le quota gratuit à rétention 90 j). Sources : limites officielles
Cloudflare D1/R2 (docs vérifiées le 22/12/2026), mesures sur le backup local
du 21/12 (`backups/app_state-2026-12-21T19-25-49-276Z.json`), code `worker/`.

## Pourquoi D1 est sur la table

Le quota d'**egress Supabase** (5 Go/mois, épuisé : 34,39 Go consommés sur le
cycle) a mis la production en 503. La cause n'est pas le volume stocké
(~20 Mo de fichiers-jours) mais le *pattern* de lecture : rechargements
complets répétés (ticks de cron, routes lourdes). Toute solution durable doit
rendre ce pattern impossible ou sans coût — pas seulement le réduire.

D1 supprime la dimension « Go transférés » : la facturation/les quotas y sont
en **lignes lues/écrites**, requêtes internes au réseau Cloudflare. Encore
faut-il que nos volumes d'écritures/lectures quotidiens restent sous les
plafonds gratuits — c'est l'objet de cette étude.

## Limites officielles (vérifiées le 22/12/2026)

| Limite | Workers Free | Workers Paid (~5 $/mois) |
|---|---|---|
| Taille max d'une base | **500 Mo** | 10 Go |
| Stockage compte | 5 Go | 5 Go inclus, +0,75 $/Go-mois |
| Lignes lues | **5 M/jour** | 25 Mds/mois inclus |
| Lignes écrites | **100 000/jour** | 50 M/mois inclus (~1,6 M/j) |
| Requêtes par invocation | 50 (un `batch()` = 1 requête) | 1 000 |
| Paramètres liés / requête | 100 | 100 |
| Durée max d'une requête | 30 s | 30 s |
| Time Travel (restauration) | 7 jours | 30 jours |
| Bases par compte | 10 | 100 000 incluses |
| Taille max d'une ligne | 2 Mo | 2 Mo |

Dépassement gratuit = requêtes bloquées jusqu'à reset quotidien (00:00 UTC),
pas de facture surprise. Le Paid lève les plafonds quotidiens en quelques
minutes pour 5 $/mois — porte de sortie à garder en tête, pas un plan A.

## Nos volumes mesurés (backup du 21/12, calculés localement)

- 26 fichiers-jours, **1 316 observations uniques** (clé fixture|date),
  période 29/11 → 24/12, **≈ 50 nouvelles observations/jour** en moyenne
  (médiane journalière 36, pic 173 un jour de grosses affiches).
- **14,2 issues** (côtés de marchés) par match en moyenne, **80,7 snapshots**
  par match (re-collectes multiples), **12,1 Ko** de JSON par match.
- Fichiers-jours : 19,6 Mo au total (~0,75 Mo/jour).

### Projection de croissance

| Scénario | Observations | Lignes `sides` | Snapshots (append-all) | Snapshots (politique bornée*) | Taille JSON totale |
|---|---|---|---|---|---|
| Rétention 90 j (actuelle) | ~4 600 | ~65 000 | ~370 000 | ~110 000 | ~68 Mo |
| Rétention 365 j | ~18 500 | ~263 000 | ~1,5 M | ~445 000 | ~270 Mo |

\* Politique bornée : ouverture insérée une fois, clôture mise à jour sur
place, points intermédiaires seulement si la probabilité bouge d'au moins
0,1 pt (voir budget d'écritures). Taille relationnelle estimée : ~60–90 Mo
à 90 j, ~250–400 Mo à 365 j, index compris **dans les deux cas sous le
plafond de 500 Mo/base du gratuit** — mais à 365 j la marge devient mince,
d'où la recommandation de garder 90 j en gratuit.

### Budget d'écritures quotidien (le vrai plafond à surveiller)

Le tick de collecte tourne chaque minute ; les écritures ne doivent porter
que sur ce qui a changé :

| Poste (par jour) | Naïf (append-all) | Conception bornée (retenue) |
|---|---|---|
| Nouvelles observations (~50/j) | match + côtés + snapshots ≈ 50 × ~95 ≈ 4 800 | idem ≈ 4 800 |
| Re-collectes (~70 matchs revisités/j) | snapshots ré-appendés ≈ 70 × 80 ≈ 5 600 | clôtures mises à jour seulement si mouvement matériel ≈ 1 500 |
| Résultats du jour (~50/j) | match + côtés ≈ 1 000 | ≈ 1 000 |
| Agrégats incrémentaux (si tables d'agrégats) | — | ~600 |
| Meta/réglages/état alertes | < 100 | < 100 |
| **Total** | **~12 000 (pic ~35 000 les gros jours)** | **~7 000 (pic ~20 000)** |

Même en jour de pic (×3), la conception bornée reste ≤ ~20 % du quota
gratuit (100 000/j). Attention, piège documenté : **écrire une colonne
indexée compte une ligne écrite supplémentaire** — limiter les index
secondaires sur `matches` (date, ligue, code suffisent) multiplie le budget
par ~1,5 au pire, ce qui laisse encore une marge confortable.

### Budget de lectures quotidien

- **Mode « blob » D1** (une ligne par clé, voir option B) : une route lourde
  relit ~26 lignes (les fichiers-jours) par exécution à froid — négligeable
  devant 5 M/j, même à des milliers d'exécutions.
- **Mode normalisé + agrégats SQL à la volée** : une agrégation
  `configurations` scannant ~65 000 lignes `sides` coûte ~65 000 lectures ;
  ~75 exécutions à froid/jour suffisent à saturer le quota gratuit. Le cache
  edge (300 s) borne les exécutions réelles par colo, mais c'est fragile.
- **Mode normalisé + agrégats incrémentaux** (tables de compteurs mises à
  jour à l'écriture) : lectures par requête ~10²–10³ lignes — sans rapport
  avec le quota. C'est la condition pour rester en gratuit durablement.

## Options comparées

| | **A. R2 blob** (implémenté localement, non déployé) | **B. D1 blob (phase 1)** | **C. D1 normalisé + agrégats (cible)** | **D. Supabase SQL** (proposition du journal du 22/12) |
|---|---|---|---|---|
| Principe | Un objet par clé, même interface `BlobStore` | Une ligne `kv_files(key, text)` par clé dans D1 | Tables `matches/sides/snapshots/kv_state` + agrégats incrémentaux | Tables Postgres équivalentes à C |
| Egress | Gratuit, toujours | Aucun compteur Go (lignes) | Aucun compteur Go | Agrégats compacts = Ko/requête, mais reste un quota Go mensuel à surveiller |
| Écritures/jour | ~4 000 flush (Class A, 1 M/mois gratuits) | ~4 000 lignes | ~7 000 (pic 20 000) / 100 000 gratuits | Faible (même discipline) |
| Lectures/jour | ~26 objets/requête lourde (Class B, 10 M/mois) | ~26 lignes/requête | ~10²–10³ lignes/requête | Faible si agrégats |
| Stockage gratuit | 10 Go | 500 Mo/base (68 Mo à 90 j, 270 Mo à 365 j) | 500 Mo/base (60–400 Mo selon rétention/politique snapshots) | 500 Mo (free) |
| CPU Worker | Inchangé (JS agrège, cold exceed déjà vus) | Inchangé | **Résolu** (SQL agrège côté base) | **Résolu** |
| Effort restant | Bucket à créer + import + deploy | Écrire `D1BlobStore` (~1 j, miroir de `R2BlobStore` + tests, comme `test/worker-r2.test.js`) | Le plus gros : schéma, import transformé, double écriture, bascule route par route | Le plus gros + rester sur l'hébergeur du quota |
| Réversibilité | Repli binding Supabase (inchangé) | Idem + Time Travel 7 j | Par route (blob gardé en secours 1 cycle) | Via reprise des blobs |

## Recommandation

**Phase 1 — `D1BlobStore` en mode blob, derrière la même interface**
(commutée par la présence du binding, comme R2) : restaure un stockage
durable sans quota d'egress, avec les mêmes tests que le store R2. Pourquoi
D1 plutôt que R2 alors que R2 est déjà codé ? Parce que la phase 2 (SQL) se
fait alors **dans la même base, sans seconde migration de support** — les
blobs sont importés une fois, les tables créées à côté, la double écriture
s'installe, et on bascule route par route. R2 resterait un support
jetable. En revanche, si l'objectif immédiat est de *rouvrir la prod au plus
vite*, R2 (prêt aujourd'hui) est le chemin le plus court, et D1-normalisé
peut alors se brancher ensuite par-dessus les mêmes clés.

**Phase 2 — normalisation ciblée** : tables `matches` (clés : fixture+date,
index date/ligue/code), `sides` (PK fixture/marché/issue), `snapshots`
(PK fixture/marché/issue/phase, politique bornée ci-dessus), `kv_state`
(meta/réglages/abonnements/état alertes), tables d'agrégats incrémentaux
par jour/ligue/marché/configuration (et buckets hebdomadaires pour le
détecteur/séries). P-values/FDR restent en JS sur ces totaux compacts.
Élagage de rétention **budgété** (~2 000 lignes supprimées/tick max, par
morceaux — une purge de 90 jours d'un coup dépasserait le quota d'écritures
du jour).

**Garde-fous permanents** (pour que le problème ne revienne pas) :
budgets par tick (batchs ≤ ~200 écritures, snapshots seulement sur
mouvement matériel), lectures lourdes servies par les agrégats ou le cache
edge — jamais de scan complet non borné en requête utilisateur — et
surveillance des compteurs D1 (la surveillance arrière-plan en place
s'étend aux lignes lues/écrites du jour).

## Décisions à arbitrer

1. **Support de phase 1** : R2 tout de suite (prêt) ou D1 blob (~1 j de
   store supplémentaire, mais pas de double migration ensuite) ?
   Recommandation de l'étude : **D1 blob** si le délai d'un jour est
   acceptable, sinon R2 en attendant la phase 2.
2. **Rétention** : garder 90 jours en gratuit (recommandé ; 365 j pousse la
   base normalisée vers 400 Mo, proche du plafond de 500 Mo) ou passer en
   Workers Paid (5 $/mois : 10 Go, 50 M d'écritures/mois, lève le sujet) ?
3. **Politique snapshots** : bornée (ouverture + clôture + mouvements
   ≥ 0,1 pt) recommandée ; l'append-all reste sous quota en régime de
   croisière mais explose en jours de pic (~35 000 écritures/j).
