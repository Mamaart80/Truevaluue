// Lectures SQL D1 (phase 2b) : équivalents agrégés des handlers blob,
// mêmes définitions que handleOverview (worker/index.js) et la vue publique
// retardée (src/publicDelay.js : coup d'envoi = date complète si présente,
// sinon fin du jour UTC).

import { LAB_MARKETS } from './collect.js';
import { PUBLIC_DELAY_MS } from '../src/publicDelay.js';

const VISIBILITY = `(CASE WHEN date LIKE '%T%' THEN date ELSE date_day || 'T23:59:59.999Z' END) <= ?`;

/**
 * Agrégats d'overview depuis les tables normalisées.
 * Retourne null si les tables sont vides (bascule pas encore alimentée) ;
 * lève si la requête échoue (l'appelant retombe sur le blob).
 */
export async function overviewFromD1(db, { delayed = false, now = Date.now() } = {}) {
  if (!db || typeof db.prepare !== 'function') return null;
  const cutoff = new Date(now - PUBLIC_DELAY_MS).toISOString();
  const where = delayed ? ` WHERE ${VISIBILITY}` : '';
  const params = delayed ? [cutoff] : [];

  const aggStmt = db.prepare(
    `SELECT COUNT(*) AS n,
       COALESCE(SUM(signature_complet), 0) AS complet,
       COALESCE(SUM(CASE WHEN signature_coherent = 0 THEN 1 ELSE 0 END), 0) AS incoherent,
       COALESCE(SUM(CASE WHEN result_verified = 1 THEN 1 ELSE 0 END), 0) AS verifies,
       COALESCE(SUM(CASE WHEN result_verified = 0 THEN 1 ELSE 0 END), 0) AS conflicts,
       COALESCE(SUM(CASE WHEN result_verified IS NULL THEN 1 ELSE 0 END), 0) AS non_verifies,
       MIN(date_day) AS mn, MAX(date_day) AS mx,
       MIN(CASE WHEN home_score IS NOT NULL AND away_score IS NOT NULL AND COALESCE(result_verified, 1) != 0 THEN date_day END) AS pmn,
       MAX(CASE WHEN home_score IS NOT NULL AND away_score IS NOT NULL AND COALESCE(result_verified, 1) != 0 THEN date_day END) AS pmx
     FROM matches${where}`
  ).bind(...params);
  const aggRes = await aggStmt.first();
  if (!aggRes || !(Number(aggRes.n) > 0)) return null;

  const covStmt = db.prepare(
    `SELECT s.market AS market, COUNT(DISTINCT s.fixture_id || '|' || s.date_day) AS n
     FROM sides s JOIN matches m ON m.fixture_id = s.fixture_id AND m.date_day = s.date_day
     WHERE s.prob_pct IS NOT NULL${delayed ? ` AND (CASE WHEN m.date LIKE '%T%' THEN m.date ELSE m.date_day || 'T23:59:59.999Z' END) <= ?` : ''}
     GROUP BY s.market`
  ).bind(...params);
  const covRes = await covStmt.all();
  const couverture = {};
  for (const m of LAB_MARKETS) couverture[m] = 0;
  for (const row of covRes?.results || []) couverture[row.market] = Number(row.n) || 0;

  let masquees = 0;
  if (delayed) {
    const totRes = await db.prepare('SELECT COUNT(*) AS n FROM matches').bind().first();
    masquees = Math.max(0, (Number(totRes?.n) || 0) - Number(aggRes.n));
  }

  return {
    observations: Number(aggRes.n) || 0,
    couverture,
    signatures_completes: Number(aggRes.complet) || 0,
    profils_incoherents: Number(aggRes.incoherent) || 0,
    resultats_verifies: Number(aggRes.verifies) || 0,
    resultats_conflicts: Number(aggRes.conflicts) || 0,
    resultats_non_verifies: Number(aggRes.non_verifies) || 0,
    periode: aggRes.mn ? { min: aggRes.mn, max: aggRes.mx } : null,
    periode_jouee: aggRes.pmn ? { min: aggRes.pmn, max: aggRes.pmx } : null,
    masquees,
  };
}
