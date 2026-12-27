-- DAT-117: Markings (mandatory controls that follow the lineage). Additive.
-- Category groups markings; those who do NOT have the markup do not access the marked feature (dataset, objects designed from it).
-- resource_markings guard the materialized effect (direct + inherited by the lineage); removes guard the explicit removal (unmark)
-- made in a derivative resource, which also applies to everything that descends from it.
SET LOCAL ROLE dados_owner;

CREATE TABLE dados.marking_categories (
  tenant_id    text NOT NULL,
  workspace_id text NOT NULL,
  category_id  text NOT NULL CHECK (category_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'),
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 128),
  description  text CHECK (description IS NULL OR char_length(description) <= 1000),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, category_id)
);
CREATE UNIQUE INDEX marking_categories_name ON dados.marking_categories (tenant_id, workspace_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE dados.markings (
  tenant_id    text NOT NULL,
  workspace_id text NOT NULL,
  marking_id   text NOT NULL CHECK (marking_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'),
  category_id  text NOT NULL,
  name         text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 128),
  description  text CHECK (description IS NULL OR char_length(description) <= 1000),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, workspace_id, marking_id),
  FOREIGN KEY (tenant_id, workspace_id, category_id) REFERENCES dados.marking_categories (tenant_id, workspace_id, category_id)
);
CREATE UNIQUE INDEX markings_name ON dados.markings (tenant_id, workspace_id, category_id, lower(name)) WHERE deleted_at IS NULL;

-- Roles: member (accesses the one with the marking), appler (applys), remove (remove into a transformation), manager (administrates members).
CREATE TABLE dados.marking_members (
  tenant_id      text NOT NULL,
  workspace_id   text NOT NULL,
  marking_id     text NOT NULL,
  principal_kind text NOT NULL CHECK (principal_kind IN ('human', 'service', 'group')),
  principal_id   text NOT NULL CHECK (char_length(principal_id) BETWEEN 1 AND 256),
  role           text NOT NULL CHECK (role IN ('member', 'applier', 'remover', 'manager')),
  added_by       text NOT NULL,
  added_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, marking_id, principal_kind, principal_id, role),
  FOREIGN KEY (tenant_id, workspace_id, marking_id) REFERENCES dados.markings (tenant_id, workspace_id, marking_id)
);
CREATE INDEX marking_members_by_principal ON dados.marking_members (tenant_id, workspace_id, principal_kind, principal_id);

-- Current effect: one line per resource and mark. origin='direct 'was applied to the hand; 'inherited' came from the lineage (inherited_from = source dataset).
CREATE TABLE dados.resource_markings (
  tenant_id      text NOT NULL,
  workspace_id   text NOT NULL,
  resource_kind  text NOT NULL CHECK (resource_kind IN ('dataset')),
  resource_id    text NOT NULL,
  marking_id     text NOT NULL,
  origin         text NOT NULL CHECK (origin IN ('direct', 'inherited')),
  inherited_from text,
  applied_by     text NOT NULL,
  applied_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, resource_kind, resource_id, marking_id),
  FOREIGN KEY (tenant_id, workspace_id, marking_id) REFERENCES dados.markings (tenant_id, workspace_id, marking_id)
);
CREATE INDEX resource_markings_by_marking ON dados.resource_markings (tenant_id, workspace_id, marking_id);

-- Explicit removal (unmark/declassify) in a derivative resource: the inheritance does not put the mark back there or below.
CREATE TABLE dados.resource_marking_removals (
  tenant_id     text NOT NULL,
  workspace_id  text NOT NULL,
  resource_kind text NOT NULL CHECK (resource_kind IN ('dataset')),
  resource_id   text NOT NULL,
  marking_id    text NOT NULL,
  removed_by    text NOT NULL,
  removed_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason        text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  PRIMARY KEY (tenant_id, workspace_id, resource_kind, resource_id, marking_id),
  FOREIGN KEY (tenant_id, workspace_id, marking_id) REFERENCES dados.markings (tenant_id, workspace_id, marking_id)
);

ALTER TABLE dados.marking_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.marking_categories FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.markings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.markings FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.marking_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.marking_members FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.resource_markings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.resource_markings FORCE ROW LEVEL SECURITY;
ALTER TABLE dados.resource_marking_removals ENABLE ROW LEVEL SECURITY;
ALTER TABLE dados.resource_marking_removals FORCE ROW LEVEL SECURITY;
CREATE POLICY marking_categories_tenant ON dados.marking_categories USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY markings_tenant ON dados.markings USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY marking_members_tenant ON dados.marking_members USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY resource_markings_tenant ON dados.resource_markings USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY resource_marking_removals_tenant ON dados.resource_marking_removals USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON dados.marking_categories, dados.markings TO datacube_app;
GRANT SELECT, INSERT, DELETE ON dados.marking_members, dados.resource_markings, dados.resource_marking_removals TO datacube_app;
GRANT UPDATE ON dados.resource_markings, dados.resource_marking_removals TO datacube_app;
RESET ROLE;
