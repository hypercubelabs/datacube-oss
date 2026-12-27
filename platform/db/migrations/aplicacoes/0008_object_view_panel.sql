SET LOCAL ROLE aplicacoes_owner;
-- DAT-248 (ONT-17): In addition to the full view ('full'), each type of object keeps the panel view ('panel') used in the Map and Workshop.
-- The already published layouts continue as they are and become the 'full' view (default value of the new column); nothing is deleted.
ALTER TABLE aplicacoes.object_view_layout_versions DROP CONSTRAINT object_view_layout_versions_tenant_id_workspace_id_type_id_fkey;
ALTER TABLE aplicacoes.object_view_layout_versions DROP CONSTRAINT object_view_layout_versions_pkey;
ALTER TABLE aplicacoes.object_view_layouts DROP CONSTRAINT object_view_layouts_pkey;
ALTER TABLE aplicacoes.object_view_layouts ADD COLUMN view_kind text NOT NULL DEFAULT 'full' CHECK (view_kind IN ('full','panel'));
ALTER TABLE aplicacoes.object_view_layout_versions ADD COLUMN view_kind text NOT NULL DEFAULT 'full' CHECK (view_kind IN ('full','panel'));
ALTER TABLE aplicacoes.object_view_layouts ADD PRIMARY KEY (tenant_id, workspace_id, type_id, view_kind);
ALTER TABLE aplicacoes.object_view_layout_versions ADD PRIMARY KEY (tenant_id, workspace_id, type_id, view_kind, revision),
  ADD FOREIGN KEY (tenant_id, workspace_id, type_id, view_kind) REFERENCES aplicacoes.object_view_layouts (tenant_id, workspace_id, type_id, view_kind);
RESET ROLE;
