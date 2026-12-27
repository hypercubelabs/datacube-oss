-- DAT-92: narrow exception for a run completed by cached authorized result.
-- Normal executions continue to require CommitReceipt; the cache creates no attempt, lease or fictitious receipt.
SET LOCAL ROLE fundacao_owner;

ALTER TABLE fundacao.runs
  ADD COLUMN from_result_cache boolean NOT NULL DEFAULT false,
  ADD COLUMN cache_origin_run_id fundacao.identifier,
  ADD COLUMN cache_expires_at timestamptz;

ALTER TABLE fundacao.runs DROP CONSTRAINT runs_receipt_iff_succeeded;
ALTER TABLE fundacao.runs ADD CONSTRAINT runs_receipt_iff_succeeded CHECK (
  (state = 'succeeded' AND from_result_cache = false) = (receipt IS NOT NULL)
  AND (from_result_cache = false OR (
    state = 'succeeded' AND receipt IS NULL AND attempt_count = 0
    AND cache_origin_run_id IS NOT NULL AND cache_origin_run_id <> run_id
    AND cache_expires_at IS NOT NULL
    AND coalesce(spec ->> 'engineCapability' = 'duckdb', false)
    AND CASE WHEN jsonb_typeof(spec -> 'outputs') = 'array'
             THEN jsonb_array_length(spec -> 'outputs') = 0 ELSE false END
  ))
);
-- The source cannot be current or a chain: thetrusted `completeCachedQuery` port
-- blocks both under lock of the two lines. CHECKs cannot consult another line.

GRANT UPDATE (from_result_cache, cache_origin_run_id, cache_expires_at) ON fundacao.runs TO datacube_app;
RESET ROLE;
