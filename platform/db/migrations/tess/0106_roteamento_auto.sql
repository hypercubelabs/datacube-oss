-- ADR-27: Tess Auto routing. The `automatic` mode of the policy comes into existence: it is a set of local rules (model level, task type and cost range), without external
-- decision maker, and stays in `rules` (jsonb) as the rest of the table. No new table. Jev, OpenAI Decisions and `decider` are still rejected in the API.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.routing_policies DROP CONSTRAINT routing_policies_mode_check;
ALTER TABLE tess.routing_policies ADD CONSTRAINT routing_policies_mode_check CHECK (mode IN ('fixed', 'rules', 'automatic'));
RESET ROLE;
