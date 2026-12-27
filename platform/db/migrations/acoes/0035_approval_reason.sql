-- DAT-136. Additive. Optional reason for human decision (approve or refuse), shown in the approvals box.
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.approvals ADD COLUMN reason text CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500);
RESET ROLE;
