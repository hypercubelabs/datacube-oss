-- ontologia/0001: object types, objects, relationships and projection dataset -> objects (DAT-41, A09).
-- Own schema and own owner (ontologia_owner: NOLOGIN, without BYPASSRLS), as ADR-20 commands. Every table has ENABLE
-- + FORCE ROW LEVEL SECURITY and policy by app.tenant_id. Each table is the canonical_storage of a group concept:
--   ontologia.object_type_versions concept ontology-type-version ObjectTypeVersion (immutable: application only makes INSERT
--   and SELECT) ontologia.objects concept ontology-object ObjectRecord and ObjectRef (review, snapshot of origin)
--   ontologia.relations concept ontology-relation Relationship (cardinality and removal restricted, unlink or tombstone)
--   ontologia.projection_runs concept ontology-projection each dataset projection -> objects: watermark, counts and the outbox event that fired it
-- Objects are DERIVADOS of dataset (properties of origin) rather than the ontology guard (operational and derivative). No line
-- here decides access: who reads applies the policy of type (columns and line filter) in the query itself. The application never
-- deletes object nor type version (purging is of the deletion task): remove is `lifecycle = 'tombstone'`. Relation yes: `unlink` is DELETE.
-- This migration runs like the migrating role (superuser), such as fundacao/0001.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ontologia_owner') THEN
    CREATE ROLE ontologia_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END $$;
ALTER ROLE ontologia_owner NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

CREATE SCHEMA ontologia AUTHORIZATION ontologia_owner;
-- The ontology schema owner uses the fundacao.identifier domain (only USAGE in schema; no Foundation table).
GRANT USAGE ON SCHEMA fundacao TO ontologia_owner;

SET LOCAL ROLE ontologia_owner;

REVOKE ALL ON SCHEMA ontologia FROM PUBLIC;
GRANT USAGE ON SCHEMA ontologia TO datacube_app;

-- One line per type version. Immutable. Current version of a type is the largest version_no (the creation of a new version is a
-- compare-and-swap: the primary key refuses two versions with the same number). `definition` saves the standard definition (includes the
-- derivations, which the contract only exposes as digest); `source_snapshot` is the SnapshotRef against which the version was defined.
CREATE TABLE ontologia.object_type_versions (
  tenant_id         fundacao.identifier NOT NULL,
  workspace_id      fundacao.identifier NOT NULL,
  type_id           fundacao.identifier NOT NULL CHECK (type_id ~ '^[A-Za-z][A-Za-z0-9_-]{0,31}$'),
  version_no        integer NOT NULL CHECK (version_no > 0),
  definition        jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  definition_digest text NOT NULL CHECK (definition_digest ~ '^sha256:[a-f0-9]{64}$'),
  source_dataset_id fundacao.identifier NOT NULL,
  source_snapshot   jsonb NOT NULL CHECK (jsonb_typeof(source_snapshot) = 'object'),
  strategy          text NOT NULL CHECK (strategy IN ('virtual', 'materialized')),
  policy_version    fundacao.identifier NOT NULL,
  created_by        fundacao.identifier NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, type_id, version_no)
);
CREATE INDEX object_type_versions_by_dataset ON ontologia.object_type_versions (tenant_id, workspace_id, source_dataset_id);

-- An object by type key. object_id is `<tipo>:<chave>` (or `<tipo>::<hash>` when the key does not fit into an identifier).
-- The revision goes up with each change (projection that changed origin property, operational writing, life cycle change) and is ETag
-- and the If-Match of the object. `properties` is an ParameterValues (property -> TypedValue) with the three owners together; who can
-- write each property is decided by the code from the type. `last_seen_run` marks the last projection run that saw the line at origin:
-- That's how you find out what's missing from the dataset.
CREATE TABLE ontologia.objects (
  tenant_id              fundacao.identifier NOT NULL,
  workspace_id           fundacao.identifier NOT NULL,
  object_id              fundacao.identifier NOT NULL,
  type_id                fundacao.identifier NOT NULL,
  type_version_no        integer NOT NULL CHECK (type_version_no > 0),
  key_text               text NOT NULL CHECK (length(key_text) BETWEEN 1 AND 512),
  revision               integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  properties             jsonb NOT NULL CHECK (jsonb_typeof(properties) = 'object'),
  source_digest          text NOT NULL CHECK (source_digest ~ '^sha256:[a-f0-9]{64}$'),
  source_dataset_id      fundacao.identifier NOT NULL,
  source_version_no      integer NOT NULL CHECK (source_version_no > 0),
  source_snapshot_id     fundacao.identifier NOT NULL,
  source_snapshot_digest text NOT NULL CHECK (source_snapshot_digest ~ '^sha256:[a-f0-9]{64}$'),
  lifecycle              text NOT NULL DEFAULT 'live' CHECK (lifecycle IN ('live', 'inconsistent', 'tombstone')),
  last_seen_run          uuid NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at             timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, object_id),
  UNIQUE (type_id, tenant_id, workspace_id, key_text),
  FOREIGN KEY (tenant_id, workspace_id, type_id, type_version_no) REFERENCES ontologia.object_type_versions (tenant_id, workspace_id, type_id, version_no),
  CONSTRAINT objects_id_has_type CHECK (left(object_id, length(type_id) + 1) = type_id || ':')
);
-- Secondary indexes begin with a column that checks foreign relationships keys never use (type_id, source_dataset_id), on purpose:
-- the reference integrity query (tenant, workspace, object_id) has to fall into the primary key. With the prefix (tenant, workspace) the planner, without
-- statistics (initial load in the same transaction), chose the lower index and scanned the entire tenant with each line: 20 thousand relations carried more than 30 s.
CREATE INDEX objects_by_type ON ontologia.objects (type_id, tenant_id, workspace_id, lifecycle);
CREATE INDEX objects_by_dataset ON ontologia.objects (source_dataset_id, tenant_id, workspace_id);

-- Relationship between two objects. `single` is the `one` cardinality of the definition: at most a living relationship by origin and type
-- of relation (partial index guarantees, in database). Relationship never connects objects from different tenants or workspaces (keys
-- foreign composites take tenant and workspace). `tombstone` marks the relationship that remained as historical (`tombstone` removal).
CREATE TABLE ontologia.relations (
  tenant_id        fundacao.identifier NOT NULL,
  workspace_id     fundacao.identifier NOT NULL,
  relation_id      fundacao.identifier NOT NULL,
  relation_type    fundacao.identifier NOT NULL,
  source_object_id fundacao.identifier NOT NULL,
  target_object_id fundacao.identifier NOT NULL,
  source_type_id   fundacao.identifier NOT NULL,
  target_type_id   fundacao.identifier NOT NULL,
  on_delete        text NOT NULL CHECK (on_delete IN ('restrict', 'unlink', 'tombstone')),
  single           boolean NOT NULL,
  tombstone        boolean NOT NULL DEFAULT false,
  revision         integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  last_seen_run    uuid,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, relation_id),
  FOREIGN KEY (tenant_id, workspace_id, source_object_id) REFERENCES ontologia.objects (tenant_id, workspace_id, object_id),
  FOREIGN KEY (tenant_id, workspace_id, target_object_id) REFERENCES ontologia.objects (tenant_id, workspace_id, object_id)
);
CREATE UNIQUE INDEX relations_single_per_source ON ontologia.relations (tenant_id, workspace_id, source_object_id, relation_type) WHERE single AND NOT tombstone;
CREATE INDEX relations_by_target ON ontologia.relations (tenant_id, workspace_id, target_object_id);
CREATE INDEX relations_by_source ON ontologia.relations (tenant_id, workspace_id, source_object_id);

-- Each projection of a type. Immutable. `event_id` is the `dataset.snapshot_committed` event of the outbox that fired it (nil = requested
-- without event, for example right after creating the type): the UNIQUE restriction (event, type) is what makes the same event never be
-- processed twice. `watermark` is the moment of the projected snapshot commit (or the moment of finding if the dataset is missing).
-- The freshness of the type is calculated by comparing the last run with the current snapshot of the dataset and the current version of the type.
CREATE TABLE ontologia.projection_runs (
  tenant_id         fundacao.identifier NOT NULL,
  workspace_id      fundacao.identifier NOT NULL,
  run_id            uuid NOT NULL,
  type_id           fundacao.identifier NOT NULL,
  type_version_no   integer NOT NULL CHECK (type_version_no > 0),
  dataset_id        fundacao.identifier NOT NULL,
  source_version_no integer CHECK (source_version_no > 0),
  snapshot_id       fundacao.identifier,
  snapshot_digest   text CHECK (snapshot_digest ~ '^sha256:[a-f0-9]{64}$'),
  event_id          uuid,
  outcome           text NOT NULL CHECK (outcome IN ('projected', 'unchanged', 'source_deleted')),
  rows_read         integer NOT NULL CHECK (rows_read >= 0),
  created           integer NOT NULL CHECK (created >= 0),
  updated           integer NOT NULL CHECK (updated >= 0),
  unchanged         integer NOT NULL CHECK (unchanged >= 0),
  removed           integer NOT NULL CHECK (removed >= 0),
  blocked           integer NOT NULL CHECK (blocked >= 0),
  watermark         timestamptz NOT NULL,
  started_at        timestamptz NOT NULL,
  finished_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, run_id),
  FOREIGN KEY (tenant_id, workspace_id, type_id, type_version_no) REFERENCES ontologia.object_type_versions (tenant_id, workspace_id, type_id, version_no),
  UNIQUE (tenant_id, workspace_id, event_id, type_id),
  -- No snapshot only when the source dataset is gone; with snapshot, the three fields together.
  CONSTRAINT projection_runs_snapshot CHECK (
    (outcome = 'source_deleted' AND source_version_no IS NULL AND snapshot_id IS NULL AND snapshot_digest IS NULL)
    OR (outcome <> 'source_deleted' AND source_version_no IS NOT NULL AND snapshot_id IS NOT NULL AND snapshot_digest IS NOT NULL)
  )
);
CREATE INDEX projection_runs_latest ON ontologia.projection_runs (tenant_id, workspace_id, type_id, finished_at DESC);

ALTER TABLE ontologia.object_type_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.object_type_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.object_type_versions
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE ontologia.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.objects FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.objects
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE ontologia.relations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.relations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.relations
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

ALTER TABLE ontologia.projection_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.projection_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.projection_runs
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));

-- Minimum privileges: type version and projection run are immutable (INSERT and SELECT). Object changes only in the columns that the service
-- changes (identity, type, key and creation stay fixed) and is never deleted. Relationship can be disabled (DELETE) or checked.
GRANT SELECT, INSERT ON ontologia.object_type_versions TO datacube_app;
GRANT SELECT, INSERT ON ontologia.projection_runs TO datacube_app;
GRANT SELECT, INSERT ON ontologia.objects TO datacube_app;
GRANT UPDATE (type_version_no, revision, properties, source_digest, source_dataset_id, source_version_no, source_snapshot_id, source_snapshot_digest, lifecycle, last_seen_run, updated_at) ON ontologia.objects TO datacube_app;
GRANT SELECT, INSERT, DELETE ON ontologia.relations TO datacube_app;
GRANT UPDATE (on_delete, single, tombstone, revision, last_seen_run, updated_at) ON ontologia.relations TO datacube_app;

RESET ROLE;
