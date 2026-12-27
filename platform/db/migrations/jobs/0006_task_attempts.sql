SET LOCAL ROLE jobs_owner;
ALTER TABLE jobs.job_runs DROP CONSTRAINT job_runs_check2;
ALTER TABLE jobs.job_runs ADD CONSTRAINT job_runs_failure_state CHECK(failure_code IS NULL OR state='failed' OR (state='running' AND stop_reason='policy_revoked' AND cancel_requested_at IS NOT NULL));
CREATE TABLE jobs.task_attempts (
 tenant_id fundacao.identifier NOT NULL, workspace_id fundacao.identifier NOT NULL,
 run_id fundacao.identifier NOT NULL, task_id fundacao.identifier NOT NULL, attempt integer NOT NULL CHECK(attempt>0),
 target jsonb, document jsonb NOT NULL, events jsonb NOT NULL DEFAULT '{}', notification_pending boolean NOT NULL DEFAULT false,
 stop_requested boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,workspace_id,run_id,task_id,attempt),
 FOREIGN KEY(tenant_id,workspace_id,run_id) REFERENCES jobs.job_runs,
 CHECK(jsonb_typeof(document)='object' AND jsonb_typeof(events)='object')
);
ALTER TABLE jobs.task_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs.task_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON jobs.task_attempts TO datacube_app,jobs_owner
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON jobs.task_attempts TO datacube_app;
GRANT UPDATE(document,events,notification_pending,stop_requested) ON jobs.task_attempts TO datacube_app;
CREATE INDEX task_attempts_pending ON jobs.task_attempts(tenant_id,run_id) WHERE notification_pending;
CREATE FUNCTION jobs.preserve_task_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record; d record;
BEGIN
 IF NEW.target IS DISTINCT FROM OLD.target OR (OLD.stop_requested AND NOT NEW.stop_requested)
 OR (NEW.document->'execution') IS DISTINCT FROM (OLD.document->'execution')
 OR (NEW.document->'startedAt') IS DISTINCT FROM (OLD.document->'startedAt') THEN
   RAISE EXCEPTION 'tentativa capturada é imutável';
 END IF;
 FOR e IN SELECT key,value FROM jsonb_each(OLD.events) LOOP
   IF NOT(NEW.events ? e.key) OR ((NEW.events->e.key)-'deliveries') IS DISTINCT FROM (e.value-'deliveries') THEN RAISE EXCEPTION 'evento imutável'; END IF;
   FOR d IN SELECT key,value FROM jsonb_each(e.value->'deliveries') LOOP
     IF NEW.events->e.key->'deliveries'->d.key IS DISTINCT FROM d.value THEN RAISE EXCEPTION 'recibo imutável'; END IF;
   END LOOP;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER preserve_task_attempt BEFORE UPDATE ON jobs.task_attempts FOR EACH ROW EXECUTE FUNCTION jobs.preserve_task_attempt();
RESET ROLE;
