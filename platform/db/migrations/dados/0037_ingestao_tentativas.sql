-- DAT-149: attempts to publish the upload. Additive.
-- Publishing a policy (e.g., reading the owner of a newly created table) changes the policy version of workspace; a load that was already in
-- progress and was admitted with the previous version is refused on the commit (policy_revoked). Server resends load, with new admission (authorization
-- is re-evaluated from zero), up to a limit; this counter distinguishes the attempts and limits the referral.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.imports ADD COLUMN publish_attempts integer NOT NULL DEFAULT 0 CHECK (publish_attempts BETWEEN 0 AND 10);
GRANT UPDATE (publish_attempts) ON dados.imports TO datacube_app;

RESET ROLE;
