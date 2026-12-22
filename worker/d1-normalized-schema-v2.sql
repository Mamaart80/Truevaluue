-- colonnes signature décomposées (générées) pour les filtres positionnels SQL.
-- À exécuter une fois sur la base distante, après d1-normalized-schema.sql.

ALTER TABLE matches ADD COLUMN sig0 TEXT GENERATED ALWAYS AS (
  substr(signature_code, 1, instr(signature_code || ' | ', ' | ') - 1)
) VIRTUAL;
ALTER TABLE matches ADD COLUMN sig1 TEXT GENERATED ALWAYS AS (
  substr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3),
         1,
         instr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3), ' | ') - 1)
) VIRTUAL;
ALTER TABLE matches ADD COLUMN sig2 TEXT GENERATED ALWAYS AS (
  substr(substr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3),
                instr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3), ' | ') + 3),
         1,
         instr(substr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3),
                     instr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3), ' | ') + 3), ' | ') - 1)
) VIRTUAL;
ALTER TABLE matches ADD COLUMN sig3 TEXT GENERATED ALWAYS AS (
  substr(substr(substr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3),
                       instr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3), ' | ') + 3),
                instr(substr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3),
                             instr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3), ' | ') + 3), ' | ') + 3),
         1,
         instr(substr(substr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3),
                             instr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3), ' | ') + 3),
                      instr(substr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3),
                                   instr(substr(signature_code || ' | ', instr(signature_code || ' | ', ' | ') + 3), ' | ') + 3), ' | ') + 3), ' | ') - 1)
) VIRTUAL;
CREATE INDEX IF NOT EXISTS idx_matches_sig ON matches(sig0, sig1, sig2, sig3);
