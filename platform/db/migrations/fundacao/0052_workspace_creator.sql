-- The change of owner (DAT-101) does not change who created the asset.
SET LOCAL ROLE fundacao_owner;
CREATE FUNCTION fundacao.workspace_creator() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.created_by := coalesce(NEW.created_by, nullif(current_setting('app.subject',true),''), NEW.owner_subject_id);
 RETURN NEW;
END $$;
CREATE TRIGGER workspace_creator BEFORE INSERT ON fundacao.assets FOR EACH ROW EXECUTE FUNCTION fundacao.workspace_creator();
RESET ROLE;
-- Administrative Backfill: versions preserve the original author when the owner has already changed.
UPDATE fundacao.assets a SET created_by=coalesce((SELECT v.created_by FROM fundacao.versions v WHERE v.tenant_id=a.tenant_id AND v.workspace_id=a.workspace_id AND v.asset_id=a.asset_id ORDER BY v.version_no LIMIT 1),a.owner_subject_id) WHERE a.created_by IS NULL;
ALTER TABLE fundacao.assets FORCE ROW LEVEL SECURITY;
