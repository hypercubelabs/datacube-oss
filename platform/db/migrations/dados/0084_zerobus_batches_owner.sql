-- dados/0062 created dados.zerobus_batches without SET LOCAL ROLE dados_owner: the table remained from the migration runners (postgres),
-- outside the standard of ADR-20 (all schema table is dados_owner, NOLOGIN and NOBYPASSRLS). Migration applied does not change; this corrects the owner.
-- Policies, indices and GRANTs follow the table; RLS and FORCE RLS remain linked.
ALTER TABLE dados.zerobus_batches OWNER TO dados_owner;
