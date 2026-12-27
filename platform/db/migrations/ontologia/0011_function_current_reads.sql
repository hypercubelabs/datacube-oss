-- DAT-120: additive to 0010 already published in PR121; never changes its checksum.
-- Previous executions kept properties in the spec and not the original arguments.
-- There is no reliable reconstruction of IDs/delegation: NULL historical mark without revalidation,
-- which the execution/reading ports refuse. New calls record signature and IDs.
SET LOCAL ROLE ontologia_owner;
ALTER TABLE ontologia.function_executions
  ADD COLUMN delegate_subject_id fundacao.identifier,
  ADD COLUMN parameters jsonb CHECK (parameters IS NULL OR jsonb_typeof(parameters)='array'),
  ADD COLUMN arguments jsonb CHECK (arguments IS NULL OR jsonb_typeof(arguments)='object'),
  ADD COLUMN preparations jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(preparations)='object');
GRANT UPDATE (preparations) ON ontologia.function_executions TO datacube_app;
RESET ROLE;
