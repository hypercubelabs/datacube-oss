-- DAT-102b: Tess fills in "Describe your automation" (scope, conditions and shares) by the same assistant with private receipt.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.assistant_responses DROP CONSTRAINT assistant_responses_operation_check;
ALTER TABLE tess.assistant_responses ADD CONSTRAINT assistant_responses_operation_check
  CHECK (operation IN ('sql.generate','sql.explain','sql.fix','catalog.describe','catalog.ask','dashboard.widget','notebook.generate','automation.describe'));
RESET ROLE;
