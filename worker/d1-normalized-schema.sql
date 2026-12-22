-- Truevalue — magasin D1 normalisé (phase 2a, double écriture).
-- À exécuter une fois sur la base distante :
--   npx wrangler d1 execute truevalue-lab --remote --file=worker/d1-normalized-schema.sql
-- Le blob kv_chunks (worker/d1-schema.sql) reste la source lue tant que les
-- routes ne sont pas basculées une par une.

CREATE TABLE IF NOT EXISTS matches (
  fixture_id TEXT NOT NULL,
  date_day TEXT NOT NULL,
  date TEXT,
  kickoff_at TEXT,
  league TEXT,
  zone TEXT,
  home TEXT,
  away TEXT,
  home_score INTEGER,
  away_score INTEGER,
  home_ht INTEGER,
  away_ht INTEGER,
  result_verified INTEGER,
  signature_code TEXT,
  signature_complet INTEGER,
  signature_coherent INTEGER,
  intensity TEXT,
  conv_convergences INTEGER,
  conv_neutrals INTEGER,
  conv_contradictions INTEGER,
  captured_at TEXT,
  first_captured_at TEXT,
  PRIMARY KEY (fixture_id, date_day)
);
CREATE INDEX IF NOT EXISTS idx_matches_day ON matches(date_day);
CREATE INDEX IF NOT EXISTS idx_matches_league ON matches(league);
CREATE INDEX IF NOT EXISTS idx_matches_code ON matches(signature_code);
CREATE INDEX IF NOT EXISTS idx_matches_kickoff ON matches(kickoff_at);

CREATE TABLE IF NOT EXISTS sides (
  fixture_id TEXT NOT NULL,
  date_day TEXT NOT NULL,
  market TEXT NOT NULL,
  side TEXT NOT NULL,
  prob_pct REAL,
  consensus_odds REAL,
  opening_odds REAL,
  recorded_odds REAL,
  raw_pct REAL,
  odds_by_bookmaker TEXT,
  PRIMARY KEY (fixture_id, date_day, market, side)
);

CREATE TABLE IF NOT EXISTS snapshots (
  fixture_id TEXT NOT NULL,
  date_day TEXT NOT NULL,
  market TEXT NOT NULL,
  side TEXT NOT NULL,
  phase TEXT NOT NULL,
  at TEXT NOT NULL,
  prob_pct REAL,
  PRIMARY KEY (fixture_id, date_day, market, side, phase, at)
);
