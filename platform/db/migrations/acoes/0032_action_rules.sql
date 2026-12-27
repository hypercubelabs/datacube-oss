-- DAT-108. Additive extension of action-proposal, canonical_storage: acoes.proposals.
ALTER TABLE acoes.proposals ADD COLUMN rules_input jsonb;
ALTER TABLE acoes.proposals ADD COLUMN edits jsonb;
ALTER TABLE acoes.proposals ADD COLUMN read_properties jsonb;
ALTER TABLE acoes.proposals ADD CONSTRAINT proposals_rules_bundle CHECK (
  (rules_input IS NULL AND edits IS NULL AND read_properties IS NULL) OR
  (rules_input IS NOT NULL AND edits IS NOT NULL AND read_properties IS NOT NULL
   AND jsonb_typeof(rules_input) = 'array' AND jsonb_array_length(rules_input) BETWEEN 1 AND 100
   AND jsonb_typeof(edits) = 'array' AND jsonb_array_length(edits) BETWEEN 1 AND 1000
   AND jsonb_typeof(read_properties) = 'object'));
ALTER TABLE acoes.proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE acoes.proposals FORCE ROW LEVEL SECURITY;

ALTER TABLE acoes.proposals DROP CONSTRAINT proposals_read_set_check;
ALTER TABLE acoes.proposals DROP CONSTRAINT proposals_effects_check;
ALTER TABLE acoes.proposals ADD CONSTRAINT proposals_read_set_check CHECK (jsonb_typeof(read_set)='array' AND (jsonb_array_length(read_set)>0 OR rules_input IS NOT NULL));
ALTER TABLE acoes.proposals ADD CONSTRAINT proposals_effects_check CHECK (jsonb_typeof(effects)='array' AND (jsonb_array_length(effects)>0 OR edits IS NOT NULL));
