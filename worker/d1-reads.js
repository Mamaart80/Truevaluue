// Lectures SQL D1 (phase 2b) : équivalents agrégés des handlers blob,
// mêmes définitions que handleOverview (worker/index.js) et la vue publique
// retardée (src/publicDelay.js : coup d'envoi = date complète si présente,
// sinon fin du jour UTC).

import { LAB_MARKETS } from './collect.js';
import { PUBLIC_DELAY_MS } from '../src/publicDelay.js';
import { UPCOMING_GRACE_MS, variationFromSnapshots, hoursBeforeKickoff, kickoffFromDate, favoriteOf, balancedFlag, goalsProfile } from '../src/observatoire.js';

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

// Liste des matchs depuis les tables normalisées : même sémantique que le
// handler blob (filtres, phases via matchPhase, comptes sur la base filtrée
// avant filtre de phase, tri date puis fixture, pagination). Retourne null
// quand la voie SQL ne s'applique pas (source autre que flashscore) ;
// toute erreur SQL lève vers l'appelant, qui retombe sur le blob.
export async function matchesFromD1(db, q, { delayed = false, now = Date.now() } = {}) {
  if (!db || typeof db.prepare !== 'function') return null;
  const get = (k) => String(q.get(k) || '');
  const tri = get('tri') === 'date-asc' ? 'date-asc' : 'date-desc';
  const dateFilter = get('date') || 'all';
  const leagueFilter = get('league') || 'all';
  const requestedSource = get('source') || 'observatoire';
  const sourceFilter = requestedSource === 'observatoire' ? 'flashscore' : requestedSource;
  if (sourceFilter !== 'all' && sourceFilter !== 'flashscore') return null;
  const parsedLimit = Number.parseInt(get('limit'), 10);
  const limit = Number.isFinite(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 200;
  const parsedOffset = Number.parseInt(get('offset'), 10);
  const offset = Number.isFinite(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
  const signatureFilter = get('signature');
  const fixtureFilter = get('fixtureId');
  const marketFilter = get('market');
  const whenFilter = ['up', 'past'].includes(get('when')) ? get('when') : 'all';
  const zoneFilter = get('zone').trim().toUpperCase();

  const cutoffIso = new Date(now - PUBLIC_DELAY_MS).toISOString();
  const graceIso = new Date(now - UPCOMING_GRACE_MS).toISOString();
  const startExpr = `(CASE WHEN m.date LIKE '%T%' THEN m.date ELSE m.date_day || 'T23:59:59.999Z' END)`;
  const phaseExpr = `(CASE WHEN m.home_score IS NOT NULL AND m.away_score IS NOT NULL THEN 'past' WHEN ${startExpr} >= ? THEN 'up' ELSE 'past' END)`;

  function baseParts() {
    const clauses = [];
    const params = [];
    const add = (sql, ...ps) => { clauses.push(sql); params.push(...ps); };
    if (delayed) add(`${startExpr} <= ?`, cutoffIso);
    if (dateFilter !== 'all') add('m.date_day = ?', dateFilter);
    if (leagueFilter !== 'all') add('m.league = ?', leagueFilter);
    if (fixtureFilter) add('m.fixture_id = ?', fixtureFilter);
    if (signatureFilter) {
      for (const [i, part] of signatureFilter.split('|').map((p) => p.trim()).entries()) {
        if (part && part !== '*' && part !== '?' && i < 4) add(`m.sig${i} = ?`, part);
      }
    }
    if (marketFilter) {
      add('EXISTS (SELECT 1 FROM sides sx WHERE sx.fixture_id = m.fixture_id AND sx.date_day = m.date_day AND sx.market = ? AND sx.prob_pct IS NOT NULL)', marketFilter);
      add(`NOT (m.home_score IS NOT NULL AND m.away_score IS NOT NULL AND COALESCE(m.result_verified, 1) != 0 AND (? = 'half-time' OR ? = 'half-full-time') AND (m.home_ht IS NULL OR m.away_ht IS NULL))`, marketFilter, marketFilter);
    }
    if (zoneFilter) add('UPPER(m.zone) = ?', zoneFilter);
    return { where: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params };
  }
  const whenClause = whenFilter === 'all' ? '' : ` AND ${phaseExpr} = ?`;
  const whenParams = whenFilter === 'all' ? [] : [graceIso, whenFilter];
  const whereWithWhen = (base) => `${base}${whenFilter === 'all' ? '' : base ? whenClause : ` WHERE ${phaseExpr} = ?`}`;
  const favJoin = (alias, marketExpr) => `LEFT JOIN sides ${alias} ON ${alias}.fixture_id = m.fixture_id AND ${alias}.date_day = m.date_day AND ${alias}.market = ${marketExpr} AND ${alias}.rowid = (SELECT s2.rowid FROM sides s2 WHERE s2.fixture_id = m.fixture_id AND s2.date_day = m.date_day AND s2.market = ${marketExpr} AND s2.prob_pct IS NOT NULL ORDER BY s2.prob_pct DESC, s2.rowid ASC LIMIT 1)`;

  // Comptes sur la base filtrée (avant filtre de phase), comme le handler blob.
  const cb = baseParts();
  const outcomeExpr = `(CASE WHEN m.home_score > m.away_score THEN '1' WHEN m.home_score < m.away_score THEN '2' WHEN m.home_score IS NOT NULL THEN 'X' END)`;
  const evalExpr = `(m.home_score IS NOT NULL AND m.away_score IS NOT NULL AND fav.prob_pct IS NOT NULL)`;
  const hitExpr = `(fav.side = ${outcomeExpr})`;
  const countsSql = `SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN ${phaseExpr} = 'up' THEN 1 ELSE 0 END), 0) AS up,
      COALESCE(SUM(CASE WHEN ${phaseExpr} = 'past' THEN 1 ELSE 0 END), 0) AS past,
      COALESCE(SUM(CASE WHEN ${evalExpr} THEN 1 ELSE 0 END), 0) AS evaluable,
      COALESCE(SUM(CASE WHEN ${evalExpr} AND ${hitExpr} THEN 1 ELSE 0 END), 0) AS hits,
      COALESCE(SUM(CASE WHEN ${evalExpr} THEN (fav.prob_pct / 100 - (CASE WHEN ${hitExpr} THEN 1 ELSE 0 END)) * (fav.prob_pct / 100 - (CASE WHEN ${hitExpr} THEN 1 ELSE 0 END)) ELSE 0 END), 0) AS brier_sum
    FROM matches m ${favJoin('fav', `'1x2'`)}${cb.where}`;
  const countsRes = await db.prepare(countsSql).bind(graceIso, graceIso, ...cb.params).first();
  if (!countsRes) return null;
  const evaluable = Number(countsRes.evaluable) || 0;
  const counts = {
    total: Number(countsRes.total) || 0,
    up: Number(countsRes.up) || 0,
    past: Number(countsRes.past) || 0,
    evaluable,
    hits: Number(countsRes.hits) || 0,
    brier: evaluable ? Math.round((Number(countsRes.brier_sum) / evaluable) * 1000) / 1000 : null,
  };

  const dir = tri === 'date-asc' ? 'ASC' : 'DESC';
  const favmJoin = marketFilter ? ` ${favJoin('favm', '?')}` : '';
  const pageSql = `SELECT m.fixture_id, m.date_day, m.date, m.league, m.home, m.away,
      m.home_score, m.away_score, m.home_ht, m.away_ht, m.result_verified,
      m.signature_code, m.signature_complet, m.signature_coherent, m.intensity,
      m.conv_convergences, m.conv_neutrals, m.conv_contradictions, m.captured_at,
      fav.side AS fav_label, fav.prob_pct AS fav_prob
      ${marketFilter ? `, favm.side AS favm_label, favm.prob_pct AS favm_prob` : ''},
      (SELECT COUNT(DISTINCT market) FROM sides sx WHERE sx.fixture_id = m.fixture_id AND sx.date_day = m.date_day AND sx.prob_pct IS NOT NULL) AS marches_count
    FROM matches m ${favJoin('fav', `'1x2'`)}${favmJoin}${whereWithWhen(cb.where)}
    ORDER BY m.date_day ${dir}, m.fixture_id ${dir} LIMIT ? OFFSET ?`;
  const pageParams = [...(marketFilter ? [marketFilter, marketFilter] : []), ...cb.params, ...whenParams, limit, offset];
  const pageRes = await db.prepare(pageSql).bind(...pageParams).all();

  const datesRes = await db.prepare(`SELECT DISTINCT m.date_day AS d FROM matches m${whereWithWhen(cb.where)} ORDER BY m.date_day DESC`).bind(...cb.params, ...whenParams).all();
  const leaguesRes = await db.prepare(`SELECT DISTINCT m.league AS league FROM matches m${whereWithWhen(cb.where)}`).bind(...cb.params, ...whenParams).all();

  const toSummary = (r) => ({
    fixtureId: String(r.fixture_id ?? ''),
    date: String(r.date_day || ''),
    kickoff: r.date ? String(r.date) : null,
    league: r.league || '?',
    home: r.home || null,
    away: r.away || null,
    score: r.home_score != null && r.away_score != null ? `${r.home_score}-${r.away_score}` : null,
    miTemps: r.home_ht != null && r.away_ht != null ? `${r.home_ht}-${r.away_ht}` : null,
    verified: r.result_verified == null ? null : r.result_verified === 1,
    favori: r.fav_label ? { label: r.fav_label, probPct: r.fav_prob } : null,
    ...(marketFilter ? { favoriMarche: r.favm_label ? { label: r.favm_label, probPct: r.favm_prob } : null, marche: marketFilter } : {}),
    signature: r.signature_code || null,
    complet: r.signature_complet === 1,
    coherent: r.signature_coherent !== 0,
    concordance: {
      convergences: Number(r.conv_convergences) || 0,
      neutrals: Number(r.conv_neutrals) || 0,
      contradictions: Number(r.conv_contradictions) || 0,
    },
    intensity: r.intensity || null,
    marches: Number(r.marches_count) || 0,
    source: 'flashscore',
    capturedAt: r.captured_at || null,
  });

  return {
    ok: true,
    total: whenFilter === 'up' ? counts.up : whenFilter === 'past' ? counts.past : counts.total,
    counts,
    dates: (datesRes?.results || []).map((r) => r.d),
    leagues: [...new Set((leaguesRes?.results || []).map((r) => r.league || '?'))].sort((a, b) => a.localeCompare(b, 'fr')),
    sources: ['flashscore'],
    source: sourceFilter,
    matchs: (pageRes?.results || []).map(toSummary),
  };
}

// Reconstruit les observations légères (forme lightObservation) depuis les
// tables normalisées, pour alimenter les agrégations JS existantes
// (configurations, performance, patterns, détecteur) sans les réécrire en
// SQL. withSnapshots ne charge que les points du marché Résultat (les
// familles mouvement/bandes n'en lisent pas d'autres).
// withAllSnapshots (route odds) charge tous les marchés mais ne conserve
// que trois points par issue — ouverture, dernier relevé avant coup
// d'envoi, dernier relevé — les seuls que lisent les agrégats de cotes.
export async function fetchLightObservations(db, { delayed = false, now = Date.now(), withSnapshots = false, withAllSnapshots = false } = {}) {
  const cutoffIso = new Date(now - PUBLIC_DELAY_MS).toISOString();
  const where = delayed ? ` WHERE (CASE WHEN m.date LIKE '%T%' THEN m.date ELSE m.date_day || 'T23:59:59.999Z' END) <= ?` : '';
  const matchesRes = await db.prepare(`SELECT * FROM matches m${where} ORDER BY m.date_day, m.fixture_id`).bind(...(delayed ? [cutoffIso] : [])).all();
  const sidesRes = await db.prepare('SELECT * FROM sides').bind().all();
  const snapRes = withAllSnapshots
    ? await db.prepare(`SELECT * FROM snapshots ORDER BY fixture_id, date_day, market, side, at`).bind().all()
    : withSnapshots
      ? await db.prepare(`SELECT * FROM snapshots WHERE market = '1x2' ORDER BY fixture_id, date_day, side, at`).bind().all()
      : null;

  const medianOfBooks = (map) => {
    const values = Object.values(map || {}).filter((v) => Number.isFinite(v) && v > 1).sort((a, b) => a - b);
    if (!values.length) return null;
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  };

  const byKey = new Map();
  for (const m of matchesRes?.results || []) {
    byKey.set(`${m.fixture_id}|${m.date_day}`, {
      fixtureId: m.fixture_id,
      date: m.date,
      kickoffAt: m.kickoff_at || null,
      league: m.league || '?',
      home: m.home || null,
      away: m.away || null,
      results: {
        homeScore: m.home_score ?? null, awayScore: m.away_score ?? null,
        homeHt: m.home_ht ?? null, awayHt: m.away_ht ?? null,
        resultVerified: m.result_verified == null ? null : m.result_verified === 1,
      },
      signature: { code: m.signature_code || null, complet: m.signature_complet === 1, coherent: m.signature_coherent !== 0, flags: {} },
      intensity: m.intensity || null,
      concordance: {
        convergences: Number(m.conv_convergences) || 0,
        neutrals: Number(m.conv_neutrals) || 0,
        contradictions: Number(m.conv_contradictions) || 0,
      },
      markets: {},
      snapshots: [],
      source: 'flashscore',
      capturedAt: m.captured_at || null,
      firstCapturedAt: m.first_captured_at || m.captured_at || null,
    });
  }
  for (const s of sidesRes?.results || []) {
    const obs = byKey.get(`${s.fixture_id}|${s.date_day}`);
    if (!obs) continue;
    let books = {};
    try { books = JSON.parse(s.odds_by_bookmaker || '{}'); } catch { books = {}; }
    const median = medianOfBooks(books);
    const consensusOdds = s.consensus_odds ?? median;
    if (!obs.markets[s.market]) obs.markets[s.market] = [];
    obs.markets[s.market].push({
      label: s.side,
      probPct: s.prob_pct ?? null,
      rawPct: s.raw_pct ?? null,
      openingOdds: s.opening_odds ?? null,
      odds: consensusOdds != null ? [consensusOdds] : [],
      consensusOdds: consensusOdds ?? null,
      recordedOdds: s.recorded_odds ?? median ?? null,
      oddsByBookmaker: books,
    });
  }
  for (const obs of byKey.values()) {
    const blockFor = (keyName) => {
      const sides = obs.markets[keyName] || [];
      const fav = favoriteOf(sides);
      return fav ? { ...fav, balanced: balancedFlag(sides) } : null;
    };
    const lines = [1.5, 2.5, 3.5].map((line) => {
      const sides = obs.markets[`over-under-${String(line).replace('.', '-')}`] || [];
      const fav = favoriteOf(sides);
      return { line, issue: fav?.label ?? null, probPct: fav?.probPct ?? null };
    });
    const goals = goalsProfile(lines, {});
    obs.signature.flags = {
      ft: blockFor('1x2')?.balanced ?? null,
      btts: blockFor('btts')?.balanced ?? null,
      ht: blockFor('half-time')?.balanced ?? null,
      goals: goals?.balanced ?? null,
    };
  }
  if (withAllSnapshots) {
    const groups = new Map();
    for (const s of snapRes?.results || []) {
      const key = `${s.fixture_id}|${s.date_day}|${s.market}|${s.side}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    }
    for (const rows of groups.values()) {
      const first = rows[0];
      const obs = byKey.get(`${first.fixture_id}|${first.date_day}`);
      if (!obs) continue;
      const byAt = [...rows].sort((a, b) => String(a.at).localeCompare(String(b.at)));
      const openRow = byAt.find((r) => r.phase === 'opening') || byAt[0];
      const lastRow = byAt.at(-1);
      obs.snapshots.push({ at: openRow.at, phase: 'opening', market: first.market, side: first.side, probPct: openRow.prob_pct });
      const koMs = Date.parse(obs.kickoffAt || '');
      let preRow = null;
      if (Number.isFinite(koMs)) {
        for (const r of byAt) {
          if (r === openRow) continue;
          const ms = Date.parse(r.at || '');
          if (Number.isFinite(ms) && ms <= koMs) preRow = r;
        }
      }
      if (preRow && preRow !== lastRow) {
        obs.snapshots.push({ at: preRow.at, phase: 'close', market: first.market, side: first.side, probPct: preRow.prob_pct });
      }
      if (lastRow !== openRow) {
        obs.snapshots.push({ at: lastRow.at, phase: 'close', market: first.market, side: first.side, probPct: lastRow.prob_pct });
      }
    }
  } else {
    for (const s of snapRes?.results || []) {
      const obs = byKey.get(`${s.fixture_id}|${s.date_day}`);
      if (!obs) continue;
      obs.snapshots.push({ at: s.at, phase: s.phase, market: s.market, side: s.side, probPct: s.prob_pct });
    }
  }
  return [...byKey.values()];
}

// Mouvements depuis les snapshots normalisés.
// - Détail (fixture + vue=detail) : points complets par issue, variation
//   calculée par le même moteur pur que le blob — sémantique identique.
// - Liste avec filtre code : agrégats par issue (ouverture/fermeture/min/max)
//   puis déduplication plus forte variation côté JS ; volatilité et
//   renversement non calculables depuis les seuls agrégats (null), points
//   omis (les listes ne les affichent pas).
// - Liste sans filtre : retourne null (repli blob) pour éviter un scan
//   complet des snapshots à chaque exécution.
export async function movementsFromD1(db, q, { delayed = false, now = Date.now() } = {}) {
  if (!db || typeof db.prepare !== 'function') return null;
  const codeFilter = String(q.get('code') || '');
  const fixtureFilter = String(q.get('fixtureId') || '');
  const detail = String(q.get('vue') || '') === 'detail' && Boolean(fixtureFilter);
  if (!detail && !codeFilter) return null;
  const parsedLimit = Number.parseInt(String(q.get('limit')), 10);
  const limit = Number.isFinite(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 100;
  const cutoffIso = new Date(now - PUBLIC_DELAY_MS).toISOString();
  const clauses = [];
  const params = [];
  const add = (sql, ...ps) => { clauses.push(sql); params.push(...ps); };
  if (fixtureFilter) add('m.fixture_id = ?', fixtureFilter);
  if (codeFilter) {
    for (const [i, part] of codeFilter.split('|').map((p) => p.trim()).entries()) {
      if (part && part !== '*' && part !== '?' && i < 4) add(`m.sig${i} = ?`, part);
    }
  }
  if (delayed) add(`(CASE WHEN m.date LIKE '%T%' THEN m.date ELSE m.date_day || 'T23:59:59.999Z' END) <= ?`, cutoffIso);
  const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';

  if (detail) {
    const res = await db.prepare(
      `SELECT s.market, s.side, s.phase, s.at, s.prob_pct, m.fixture_id, m.home, m.away, m.league, m.date, m.signature_code, m.kickoff_at
       FROM matches m JOIN snapshots s ON s.fixture_id = m.fixture_id AND s.date_day = m.date_day${where}
       ORDER BY s.market, s.side, s.at`
    ).bind(...params).all();
    const bySide = new Map();
    for (const r of res?.results || []) {
      const key = `${r.market}|${r.side}`;
      if (!bySide.has(key)) bySide.set(key, []);
      bySide.get(key).push({ at: r.at, phase: r.phase, market: r.market, side: r.side, probPct: r.prob_pct });
    }
    const items = [];
    for (const [key, points] of bySide) {
      const variation = variationFromSnapshots(points);
      if (!variation) continue;
      const [market, side] = key.split('|');
      const first = res.results.find((r) => r.market === market && r.side === side);
      items.push({
        fixtureId: first.fixture_id, home: first.home, away: first.away, league: first.league, date: first.date,
        code: first.signature_code || null, market, side, ...variation,
        delaiAvantCoupEnvoiH: hoursBeforeKickoff(first.kickoff_at || kickoffFromDate(first.date), variation.points?.at(-1)?.at),
      });
    }
    items.sort((a, b) => (LAB_MARKETS.indexOf(a.market) - LAB_MARKETS.indexOf(b.market)) || String(a.side).localeCompare(String(b.side)));
    return { ok: true, total: items.length, items: items.slice(0, limit) };
  }

  const aggSql = `SELECT m.fixture_id, m.home, m.away, m.league, m.date, m.signature_code, m.kickoff_at, s.market, s.side,
      COUNT(*) AS npoints, MIN(s.prob_pct) AS min_pct, MAX(s.prob_pct) AS max_pct,
      (SELECT s2.prob_pct FROM snapshots s2 WHERE s2.fixture_id = s.fixture_id AND s2.date_day = s.date_day AND s2.market = s.market AND s2.side = s.side AND s2.phase = 'opening' ORDER BY s2.at ASC, s2.rowid ASC LIMIT 1) AS open_phase_pct,
      (SELECT s3.prob_pct FROM snapshots s3 WHERE s3.fixture_id = s.fixture_id AND s3.date_day = s.date_day AND s3.market = s.market AND s3.side = s.side ORDER BY s3.at ASC, s3.rowid ASC LIMIT 1) AS first_pct,
      (SELECT s4.prob_pct FROM snapshots s4 WHERE s4.fixture_id = s.fixture_id AND s4.date_day = s.date_day AND s4.market = s.market AND s4.side = s.side ORDER BY s4.at DESC, s4.rowid DESC LIMIT 1) AS last_pct,
      (SELECT s5.at FROM snapshots s5 WHERE s5.fixture_id = s.fixture_id AND s5.date_day = s.date_day AND s5.market = s.market AND s5.side = s.side ORDER BY s5.at DESC, s5.rowid DESC LIMIT 1) AS last_at
    FROM matches m JOIN snapshots s ON s.fixture_id = m.fixture_id AND s.date_day = m.date_day${where}
    GROUP BY s.fixture_id, s.date_day, s.market, s.side
    HAVING COUNT(*) >= 2`;
  const aggRes = await db.prepare(aggSql).bind(...params).all();
  const byPair = new Map();
  for (const r of aggRes?.results || []) {
    const openPct = r.open_phase_pct ?? r.first_pct;
    const closePct = r.last_pct;
    if (openPct == null || closePct == null) continue;
    const round2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
    const deltaPp = round2(closePct - openPct);
    const amplitudePct = openPct > 0 ? round2((deltaPp / openPct) * 100) : null;
    let state = 'stable';
    if (Math.abs(amplitudePct ?? 0) >= 5 && Math.abs(deltaPp) >= 2) state = deltaPp > 0 ? 'hausse_forte' : 'baisse_forte';
    else if (Math.abs(amplitudePct ?? 0) >= 1.5) state = deltaPp > 0 ? 'hausse_faible' : 'baisse_faible';
    const it = {
      fixtureId: r.fixture_id, home: r.home, away: r.away, league: r.league, date: r.date,
      code: r.signature_code || null, market: r.market, side: r.side,
      state, openPct, closePct, deltaPp, amplitudePct,
      basis: 'ouverture_derniere_collecte', snapshots: Number(r.npoints) || 0,
      points: [], amplitudePp: round2(r.max_pct - r.min_pct), volatilitePp: null, renversement: null,
      delaiAvantCoupEnvoiH: hoursBeforeKickoff(r.kickoff_at || kickoffFromDate(r.date), r.last_at),
    };
    const k = `${it.fixtureId}|${it.market}`;
    const cur = byPair.get(k);
    if (!cur || Math.abs(it.deltaPp || 0) > Math.abs(cur.deltaPp || 0)) byPair.set(k, it);
  }
  const filtered = [...byPair.values()]
    .sort((a, b) => Math.abs(b.deltaPp || 0) - Math.abs(a.deltaPp || 0) || String(b.date || '').localeCompare(String(a.date || '')));
  return { ok: true, total: filtered.length, items: filtered.slice(0, limit) };
}
