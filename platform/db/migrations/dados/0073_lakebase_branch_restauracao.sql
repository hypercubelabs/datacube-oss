-- DAT-248 (CMP-05): restoration in Lakebase time (PITR). A branch can be born from another's state in a past instant: CREATING (the load
-- runs on the Lakebase sidecar), turns ACTIVE when the job result arrives and FAILED, with the message, if the job fails. origin guard
-- "restore@<installant>" (ISO 8601 UTC). database_since is when the physical database of the branch came into existence (creation or last reset): the branch
-- only serves as a parent for an instant when its database already existed.
SET LOCAL ROLE dados_owner;

ALTER TABLE dados.lakebase_branches ADD COLUMN state text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('CREATING', 'ACTIVE', 'FAILED'));
ALTER TABLE dados.lakebase_branches ADD COLUMN message text CHECK (message IS NULL OR char_length(message) <= 2000);
ALTER TABLE dados.lakebase_branches ADD COLUMN origin text CHECK (origin IS NULL OR origin ~ '^restore@[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$');
ALTER TABLE dados.lakebase_branches ADD COLUMN database_since timestamptz;
UPDATE dados.lakebase_branches SET database_since = created_at;
ALTER TABLE dados.lakebase_branches ALTER COLUMN database_since SET NOT NULL;
ALTER TABLE dados.lakebase_branches ALTER COLUMN database_since SET DEFAULT clock_timestamp();

RESET ROLE;
