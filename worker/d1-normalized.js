// Double écriture normalisée D1 (phase 2a de PLAN-MIGRATION-D1) : le blob
// kv_chunks reste la source lue ; ces lignes alimentent les tables
// matches/sides/snapshots pour les lectures SQL des phases suivantes.
// Écritures idempotentes (PK naturelles), pensées pour le quota gratuit :
// un re-passage sur la même observation ne réinsère que les snapshots
// réellement nouveaux (INSERT OR IGNORE sur la clé naturelle).

export const MATCH_COLUMNS = [
  'fixture_id', 'date_day', 'date', 'kickoff_at', 'league', 'zone', 'home', 'away',
  'home_score', 'away_score', 'home_ht', 'away_ht', 'result_verified',
  'signature_code', 'signature_complet', 'signature_coherent', 'intensity',
  'conv_convergences', 'conv_neutrals', 'conv_contradictions',
  'captured_at', 'first_captured_at',
];
export const SIDE_COLUMNS = [
  'fixture_id', 'date_day', 'market', 'side',
  'prob_pct', 'consensus_odds', 'opening_odds', 'recorded_odds', 'raw_pct', 'odds_by_bookmaker',
];
export const SNAPSHOT_COLUMNS = [
  'fixture_id', 'date_day', 'market', 'side', 'phase', 'at', 'prob_pct',
];

const numOrNull = (v) => (Number.isFinite(v) ? v : null);
const strOrNull = (v) => (v == null || v === '' ? null : String(v));
const zoneOf = (league) => {
  const name = String(league || '?');
  const idx = name.indexOf(':');
  return idx > 0 ? name.slice(0, idx).trim() : name;
};

export function obsToRows(obs) {
  if (!obs?.fixtureId) return null;
  const dateDay = String(obs.date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateDay)) return null;
  const fixtureId = String(obs.fixtureId);
  const match = [
    fixtureId, dateDay, strOrNull(obs.date), strOrNull(obs.kickoffAt), strOrNull(obs.league) || '?',
    zoneOf(obs.league), strOrNull(obs.home), strOrNull(obs.away),
    numOrNull(obs.results?.homeScore), numOrNull(obs.results?.awayScore),
    numOrNull(obs.results?.homeHt), numOrNull(obs.results?.awayHt),
    obs.results?.resultVerified === true ? 1 : obs.results?.resultVerified === false ? 0 : null,
    strOrNull(obs.signature?.code),
    obs.signature?.complet ? 1 : 0,
    obs.signature?.coherent === false ? 0 : 1,
    strOrNull(obs.intensity),
    numOrNull(obs.concordance?.convergences), numOrNull(obs.concordance?.neutrals), numOrNull(obs.concordance?.contradictions),
    strOrNull(obs.capturedAt), strOrNull(obs.firstCapturedAt || obs.capturedAt),
  ];
  const sides = [];
  for (const [market, list] of Object.entries(obs.markets || {})) {
    for (const s of list || []) {
      if (!s?.label) continue;
      sides.push([
        fixtureId, dateDay, market, String(s.label),
        numOrNull(s.probPct), numOrNull(s.consensusOdds), numOrNull(s.openingOdds),
        numOrNull(s.recordedOdds), numOrNull(s.rawPct),
        JSON.stringify(s.oddsByBookmaker || {}),
      ]);
    }
  }
  const snapshots = [];
  for (const s of obs.snapshots || []) {
    if (!s?.market || !s?.side || !Number.isFinite(s.probPct)) continue;
    snapshots.push([
      fixtureId, dateDay, String(s.market), String(s.side),
      s.phase === 'opening' ? 'opening' : 'close',
      strOrNull(s.at), numOrNull(s.probPct),
    ]);
  }
  return { match, sides, snapshots };
}

const MATCH_UPSERT = `INSERT INTO matches (${MATCH_COLUMNS.join(', ')}) VALUES (${MATCH_COLUMNS.map(() => '?').join(', ')})
  ON CONFLICT(fixture_id, date_day) DO UPDATE SET
  date=excluded.date, kickoff_at=excluded.kickoff_at, league=excluded.league, zone=excluded.zone,
  home=excluded.home, away=excluded.away, home_score=excluded.home_score, away_score=excluded.away_score,
  home_ht=excluded.home_ht, away_ht=excluded.away_ht, result_verified=excluded.result_verified,
  signature_code=excluded.signature_code, signature_complet=excluded.signature_complet,
  signature_coherent=excluded.signature_coherent, intensity=excluded.intensity,
  conv_convergences=excluded.conv_convergences, conv_neutrals=excluded.conv_neutrals,
  conv_contradictions=excluded.conv_contradictions, captured_at=excluded.captured_at,
  first_captured_at=excluded.first_captured_at`;
const SIDE_UPSERT = `INSERT INTO sides (${SIDE_COLUMNS.join(', ')}) VALUES (${SIDE_COLUMNS.map(() => '?').join(', ')})
  ON CONFLICT(fixture_id, date_day, market, side) DO UPDATE SET
  prob_pct=excluded.prob_pct, consensus_odds=excluded.consensus_odds, opening_odds=excluded.opening_odds,
  recorded_odds=excluded.recorded_odds, raw_pct=excluded.raw_pct, odds_by_bookmaker=excluded.odds_by_bookmaker`;
const SNAPSHOT_INSERT = `INSERT OR IGNORE INTO snapshots (${SNAPSHOT_COLUMNS.join(', ')}) VALUES (${SNAPSHOT_COLUMNS.map(() => '?').join(', ')})`;

export async function writeNormalizedObs(db, observations = []) {
  if (!db || typeof db.prepare !== 'function' || !observations?.length) return { written: 0 };
  const stmts = [];
  let written = 0;
  for (const obs of observations) {
    const rows = obsToRows(obs);
    if (!rows) continue;
    written += 1;
    stmts.push(db.prepare(MATCH_UPSERT).bind(...rows.match));
    for (const side of rows.sides) stmts.push(db.prepare(SIDE_UPSERT).bind(...side));
    for (const snap of rows.snapshots) stmts.push(db.prepare(SNAPSHOT_INSERT).bind(...snap));
  }
  if (!stmts.length) return { written: 0 };
  if (typeof db.batch === 'function') await db.batch(stmts);
  else for (const s of stmts) await s.run();
  return { written };
}

export async function deleteNormalizedDay(db, dateDay) {
  if (!db || typeof db.prepare !== 'function' || !dateDay) return;
  const stmts = [
    db.prepare('DELETE FROM snapshots WHERE date_day = ?').bind(dateDay),
    db.prepare('DELETE FROM sides WHERE date_day = ?').bind(dateDay),
    db.prepare('DELETE FROM matches WHERE date_day = ?').bind(dateDay),
  ];
  if (typeof db.batch === 'function') await db.batch(stmts);
  else for (const s of stmts) await s.run();
}
