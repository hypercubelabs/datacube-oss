-- DAT-143: one line of presence per person and tab (session). The table is ephemeral (UNLOGGED, expires in 45 s), so changing the key does not lose given it matters.
ALTER TABLE transformacao.resource_presence ADD COLUMN session_id text NOT NULL DEFAULT '';
ALTER TABLE transformacao.resource_presence DROP CONSTRAINT resource_presence_pkey;
ALTER TABLE transformacao.resource_presence ADD PRIMARY KEY (tenant_id, workspace_id, kind, resource_id, subject_id, session_id);
