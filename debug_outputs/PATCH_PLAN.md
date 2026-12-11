# Plan de correctif minimal (approuvé par la demande « règle le problème »)

Aucun changement de schéma ni de données. Parité `worker/index.js` ↔
`server.js` conservée (test de parité legacy/migré existant).

1. **`buildStats` (worker + server)** :
   - ne plus calculer `par_ligue_marche` pour les marges (`extra.marginal`)
     → `{}` (le frontend gère déjà l'absence : « Détail par marché
     indisponible pour cette ligue »). Conserve le plein détail pour les
     19 configurations réelles.
   - alléger les `roi_indicatif` imbriqués (`par_ligue_marche`,
     `roi_par_ligue`) : garder `{staked, profitUnits, roiPct}` (seuls
     champs lus par `roiFrom` côté client), ne plus répéter
     avertissement/bases/version à chaque ligue×marché.
   - Effet attendu : payload ~10,4 Mo → ~2 Mo, et surtout suppression
     du gros du calcul à froid (97 marges × ligues × marchés).
2. **Cache edge Worker** : `s-maxage` 60 s → 300 s pour les lectures
   analytiques lourdes (configurations/performance) uniquement ; autres
   routes inchangées à 60 s. Divise par ~5 les recalculs à froid.
3. **Client** (`site/modules/api.js`) : `fetchRetryGet` retente les GET
   5xx jusqu'à 3 tentatives avec petit délai (l'isolate se réchauffe
   entre tentatives ; mesuré : succès à la 3ᵉ tentative à froid).
4. **URL canonique** : remplacer `truevalue-zsw1.onrender.com` par
   `truevalue.ratdepromo80.workers.dev` dans `site/index.html`,
   `worker/index.js`, `src/config.js`, `server.js`, `site/legal.js`
   (défauts ; le secret `PUBLIC_BASE_URL` du Worker reste prioritaire).
   `render.yaml` inchangé (chemin de retour arrière Render).

## Vérification

- `npm run build && npm run lint && npm test`
- Test ajouté : marges sans `par_ligue_marche`, ROI imbriqués allégés
  (conservent `staked`/`roiPct`), configurations inchangées sur ce champ.
- Déploiement Worker (`wrangler deploy`, token `<REDACTED>` depuis `.env`),
  puis sondes prod : `configurations` à froid (cache-bust répétés),
  `/api/ready`, accueil navigateur, canonique servi.

## Risques / retour arrière

- Détail ligue×marché indisponible dans la fiche d'une *marge*
  uniquement (message déjà prévu) ; page configuration complète inchangée.
- Aucune donnée touchée. Retour arrière = redéployer le commit précédent
  (`078a5ec`) ; Render/Supabase intacts.
- Pas de push/commit Git sans demande explicite (AGENTS.md) : le code
  reste local, seul le Worker déployé change.
