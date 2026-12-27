-- ontologia/0002: Indentation projection failures (DAT-41).
-- A type whose projection persistently fails (repeat key, invalid line, schema that changed) locked the queue: the pair (event, type) continued the first in line
-- with each pass and the others never walked. The failure is recorded by type, with increasing retreat: the type leaves the front until `next_attempt_at`
-- (60 s, 120 s, 240 s... up to 6 h) and returns alone; a success erases the line. It is by TIPO and not by par because the cause lives in the current snapshot, which is the
-- same for all pending events of the type. The recorded cause is only the code of the failure (never line value).
--   ontologia.projection_failures concept ontology-projection-failure current failure of a type
-- This migration runs like the migrating role (superuser), such as ontologia/0001.

SET LOCAL ROLE ontologia_owner;

CREATE TABLE ontologia.projection_failures (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  type_id         fundacao.identifier NOT NULL,
  attempts        integer NOT NULL CHECK (attempts > 0),
  last_code       text NOT NULL CHECK (last_code IN ('unknown_type', 'no_reader', 'schema_mismatch', 'invalid_row', 'duplicate_key', 'too_large', 'unexpected')),
  last_failed_at  timestamptz NOT NULL,
  next_attempt_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, type_id),
  CONSTRAINT projection_failures_backoff CHECK (next_attempt_at >= last_failed_at)
);

ALTER TABLE ontologia.projection_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.projection_failures FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.projection_failures
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, DELETE ON ontologia.projection_failures TO datacube_app;
GRANT UPDATE (attempts, last_code, last_failed_at, next_attempt_at) ON ontologia.projection_failures TO datacube_app;

RESET ROLE;
