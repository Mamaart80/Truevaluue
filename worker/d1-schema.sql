-- Truevalue — magasin D1 (phase blob) : un fichier d'état = une suite de
-- lignes kv_chunks jointes dans l'ordre d'idx. Un chunk fait au plus
-- 400 000 caractères (plafond D1 : 2 Mo par ligne). À exécuter une fois sur
-- la base distante : npx wrangler d1 execute truevalue-lab --remote --file=worker/d1-schema.sql

CREATE TABLE IF NOT EXISTS kv_chunks (
  key TEXT NOT NULL,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (key, idx)
);
