-- fundacao/0008 lets the system role discover tenants with pending snapshot events (DAT-39).
-- The dataset-to-object projection worker runs outside the API, once per tenant. It looks for dataset.snapshot_committed
-- events in the same way the dispatcher looks for queued runs (fundacao/0006). Only datacube_system (NOLOGIN until
-- bootstrap) can read the tenant, event type and sequence through this grant. The aggregate, payload and cause stay private.
-- The worker then uses the application role and RLS inside a transaction for each tenant. A partial covering index on sequence
-- with the tenant ID included lets the worker scan only new events (sequence greater than the last value seen).
SET LOCAL ROLE fundacao_owner;

CREATE INDEX outbox_snapshot_events ON fundacao.outbox (sequence) INCLUDE (tenant_id) WHERE event_type = 'dataset.snapshot_committed';

CREATE POLICY system_scan ON fundacao.outbox FOR SELECT TO datacube_system USING (true);
GRANT SELECT (tenant_id, event_type, sequence) ON fundacao.outbox TO datacube_system;

RESET ROLE;
