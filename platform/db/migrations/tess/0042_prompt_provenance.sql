-- DAT-172: Internal metadata additives; no text, secret or change in the public contract.
ALTER TABLE tess.invocations ADD COLUMN prompt_provenance jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(prompt_provenance) = 'array');
ALTER TABLE tess.invocations FORCE ROW LEVEL SECURITY;
