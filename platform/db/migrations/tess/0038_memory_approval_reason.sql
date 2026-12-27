-- DAT-136. Additive. Optional reason for human decision on memory (approve or refuse).
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.memory_approvals ADD COLUMN reason text CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500);
RESET ROLE;
