-- DAT-124: Access with justification (Checkpoints). Additive.
-- A rule says that seeing (view) or exporting (export) a resource, or everything that carries a mark, requires justification
-- before access. The registered justification is valid by a window (validity_minutes) for that person, resource and action;
-- It is immutable (only INSERT) and is the auditable proof of who has accessed, when and why.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.checkpoint_rules (
  tenant_id        text NOT NULL,
  workspace_id     text NOT NULL,
  rule_id          text NOT NULL CHECK (rule_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'),
  scope_kind       text NOT NULL CHECK (scope_kind IN ('marking', 'dataset', 'object-type')),
  scope_id         text NOT NULL CHECK (char_length(scope_id) BETWEEN 1 AND 400),
  action           text NOT NULL CHECK (action IN ('view', 'export')),
  prompt_type      text NOT NULL CHECK (prompt_type IN ('text', 'reasons')),
  reasons          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(reasons) <= 20),
  validity_minutes integer NOT NULL CHECK (validity_minutes BETWEEN 1 AND 10080),
  created_by       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at       timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, rule_id),
  CHECK ((prompt_type = 'reasons') = (cardinality(reasons) > 0))
);
-- A live rule per target and action; change the rule retires the previous one.
CREATE UNIQUE INDEX checkpoint_rules_target ON dados.checkpoint_rules (tenant_id, workspace_id, scope_kind, scope_id, action) WHERE deleted_at IS NULL;

CREATE TABLE dados.checkpoint_justifications (
  tenant_id        text NOT NULL,
  workspace_id     text NOT NULL,
  justification_id text NOT NULL,
  subject_kind     text NOT NULL CHECK (subject_kind IN ('human', 'service')),
  subject_id       text NOT NULL,
  resource_kind    text NOT NULL CHECK (resource_kind IN ('dataset', 'object-type')),
  resource_id      text NOT NULL,
  action           text NOT NULL CHECK (action IN ('view', 'export')),
  rule_id          text NOT NULL,
  reason_choice    text CHECK (reason_choice IS NULL OR char_length(reason_choice) BETWEEN 1 AND 120),
  reason_text      text CHECK (reason_text IS NULL OR char_length(reason_text) BETWEEN 1 AND 1000),
  granted_at       timestamptz NOT NULL,
  expires_at       timestamptz NOT NULL,
  request_id       text NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, justification_id),
  CHECK (expires_at > granted_at),
  CHECK (reason_choice IS NOT NULL OR reason_text IS NOT NULL),
  FOREIGN KEY (tenant_id, workspace_id, rule_id) REFERENCES dados.checkpoint_rules (tenant_id, workspace_id, rule_id)
);
CREATE INDEX checkpoint_justifications_lookup ON dados.checkpoint_justifications (tenant_id, workspace_id, subject_kind, subject_id, resource_kind, resource_id, action, expires_at DESC);
CREATE INDEX checkpoint_justifications_by_time ON dados.checkpoint_justifications (tenant_id, workspace_id, granted_at DESC, justification_id);

ALTER TABLE dados.checkpoint_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.checkpoint_rules FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.checkpoint_justifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.checkpoint_justifications FORCE ROW LEVEL SECURITY;
CREATE POLICY checkpoint_rules_tenant ON dados.checkpoint_rules USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY checkpoint_justifications_tenant ON dados.checkpoint_justifications USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON dados.checkpoint_rules TO datacube_app;
GRANT SELECT, INSERT ON dados.checkpoint_justifications TO datacube_app;
RESET ROLE;
