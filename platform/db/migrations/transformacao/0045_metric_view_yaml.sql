-- transformacao/0045: Metric view with Databricks YAML (DAT-248, R6A).
-- The editor saves the text as it was written (version, comment, source, filter, joins, fields/dimensions, measures) and the
-- server derives from it the structured definition that the compiler query. comment is `comment` of YAML, for the list and page.
-- The lines that already exist are yaml NULL: the API shows the YAML generated from the definition, without changing what has already been published.
-- The published version saves your YAML, for GET ?version= show the text of that version.

SET LOCAL ROLE transformacao_owner;

ALTER TABLE transformacao.metric_views
  ADD COLUMN yaml text NULL CHECK (yaml IS NULL OR length(yaml) BETWEEN 1 AND 200000),
  ADD COLUMN comment text NULL CHECK (comment IS NULL OR length(comment) BETWEEN 1 AND 4096);

ALTER TABLE transformacao.metric_view_versions
  ADD COLUMN yaml text NULL CHECK (yaml IS NULL OR length(yaml) BETWEEN 1 AND 200000);

RESET ROLE;
