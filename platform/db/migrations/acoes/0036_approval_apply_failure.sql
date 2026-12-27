-- DAT-187. Additive. Approving applies Action on the same call; if application is refused, the short reason remains in approval
-- and the approval box shows "failed" instead of leaving the approved proposal unsolved.
SET LOCAL ROLE acoes_owner;
ALTER TABLE acoes.approvals ADD COLUMN apply_failure text CHECK (apply_failure IS NULL OR length(apply_failure) BETWEEN 1 AND 300);
GRANT UPDATE (apply_failure) ON acoes.approvals TO datacube_app;
RESET ROLE;
