-- Absent homes use the real identifier of the subject; identity provisioning completes policies in the next access.
DO $$
DECLARE o record; root_id text; users_id text; home_id text;
BEGIN
 FOR o IN SELECT tenant_id::text t,workspace_id::text w,owner_subject_id::text subject FROM acoes.automations WHERE kind='alert'
 UNION SELECT tenant_id::text,workspace_id::text,owner_subject_id::text FROM tess.genie_agents LOOP
 root_id := 'ws-'||left(encode(sha256(convert_to(o.t||chr(10)||o.w||chr(10)||'root','UTF8')),'hex'),40);
 users_id := 'ws-'||left(encode(sha256(convert_to(o.t||chr(10)||o.w||chr(10)||'users','UTF8')),'hex'),40);
 home_id := 'ws-'||left(encode(sha256(convert_to(o.t||chr(10)||o.w||chr(10)||'home:'||o.subject,'UTF8')),'hex'),40);
 INSERT INTO fundacao.assets(tenant_id,workspace_id,asset_id,kind,name,parent_id,owner_subject_id,classification,workspace_role,home_subject_id) VALUES
 (o.t,o.w,root_id,'folder','Workspace',NULL,'system-installer','internal','root',NULL),
 (o.t,o.w,users_id,'folder','Users',root_id,'system-installer','internal','users',NULL),
 (o.t,o.w,home_id,'folder',o.subject,users_id,o.subject,'internal','home',o.subject) ON CONFLICT DO NOTHING;
 END LOOP;
END $$;
-- Exclusive cross-reading of the migration runners without granting permanent access to the owners.
INSERT INTO fundacao.assets(tenant_id,workspace_id,asset_id,kind,name,parent_id,owner_subject_id,classification,created_at,updated_at)
 SELECT x.tenant_id,x.workspace_id,x.id,x.kind,left(x.name,240)||CASE WHEN EXISTS(SELECT 1 FROM fundacao.assets a WHERE a.tenant_id=x.tenant_id AND a.workspace_id=x.workspace_id AND a.parent_id=h.asset_id AND a.name=x.name AND a.deleted_at IS NULL) THEN ' ('||left(x.id,8)||')' ELSE '' END,h.asset_id,x.owner,'internal',x.created,x.created
 FROM (
 SELECT tenant_id,workspace_id,automation_id::text id,'alert' kind,spec->>'name' name,owner_subject_id::text owner,created_at created FROM acoes.automations WHERE kind='alert'
 UNION ALL SELECT tenant_id,workspace_id,agent_id::text,'tess_agent',body->'definition'->>'name',owner_subject_id::text,created_at FROM tess.genie_agents
 ) x JOIN fundacao.assets h ON h.tenant_id=x.tenant_id AND h.workspace_id=x.workspace_id AND h.home_subject_id=x.owner AND h.deleted_at IS NULL
 ON CONFLICT(tenant_id,workspace_id,asset_id) DO NOTHING;
