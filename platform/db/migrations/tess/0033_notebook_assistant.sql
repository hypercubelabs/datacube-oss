-- DAT-97: same private reserve, budget and audit as SQL assistant.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.assistant_responses DROP CONSTRAINT assistant_responses_operation_check;
ALTER TABLE tess.assistant_responses ADD CONSTRAINT assistant_responses_operation_check
  CHECK (operation IN ('sql.generate','sql.explain','sql.fix','catalog.describe','catalog.ask','dashboard.widget','notebook.generate'));
RESET ROLE;
