-- DAT-248 (CMP-05): branch child of another branch. The parent becomes production or NOME of another branch of the same project; the existence of the parent is
-- validated by the API under the FOR UPDATE project (the name of the branch does not change and the DELETE refuses to delete a parent with children).
-- it remains lb_..._b_..., so the backup databases list (lakebase-tool.sh) remains valid.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.lakebase_branches DROP CONSTRAINT lakebase_branches_parent_check;
ALTER TABLE dados.lakebase_branches ADD CONSTRAINT lakebase_branches_parent_check CHECK (parent ~ '^[a-z0-9-]{1,63}$');

RESET ROLE;
