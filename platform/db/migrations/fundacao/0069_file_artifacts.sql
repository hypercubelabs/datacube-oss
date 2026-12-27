-- DAT-248 (JOB-01, SQL-07): script artifact. Run of a workspace .py file and the job's Python script task publish the script
-- as an immutable artifact of the `file` type (addressed by digest), executed in the same Python worker of notebooks.
-- Only enlarges the list of accepted types: existing lines remain valid.
SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.artifacts DROP CONSTRAINT artifacts_kind_check;
ALTER TABLE fundacao.artifacts ADD CONSTRAINT artifacts_kind_check CHECK(kind IN('pipeline','query','notebook','app','ontology','action','agent','evaluation_suite','runtime','release','model','skill','function','file'));
RESET ROLE;
