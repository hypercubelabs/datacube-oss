-- DAT-66: groups of ontology, immutable in this version. Metadata of the type remain in the JSON version.
SET LOCAL ROLE ontologia_owner;

CREATE TABLE ontologia.object_type_groups (
  tenant_id fundacao.identifier NOT NULL,
  workspace_id fundacao.identifier NOT NULL,
  group_id fundacao.identifier NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 256),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  created_by fundacao.identifier NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, group_id)
);
ALTER TABLE ontologia.object_type_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE ontologia.object_type_groups FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ontologia.object_type_groups
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON ontologia.object_type_groups TO datacube_app;

-- Integrity defense also against a direct insertion: reference never crosses tenant/workspace.
CREATE FUNCTION ontologia.check_object_type_groups() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.definition ? 'groups' THEN
    IF jsonb_typeof(NEW.definition->'groups') <> 'array' THEN
      RAISE EXCEPTION 'groups inválido' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT FROM jsonb_array_elements(NEW.definition->'groups') AS entry(value)
      WHERE jsonb_typeof(entry.value) <> 'string' OR NOT EXISTS (
        SELECT FROM ontologia.object_type_groups g
        WHERE g.tenant_id = NEW.tenant_id AND g.workspace_id = NEW.workspace_id AND g.group_id = entry.value #>> '{}'
      )
    ) THEN
      RAISE EXCEPTION 'groups inválido' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION ontologia.check_object_type_groups() FROM PUBLIC;
CREATE TRIGGER object_type_groups_exist BEFORE INSERT ON ontologia.object_type_versions
  FOR EACH ROW EXECUTE FUNCTION ontologia.check_object_type_groups();

RESET ROLE;
