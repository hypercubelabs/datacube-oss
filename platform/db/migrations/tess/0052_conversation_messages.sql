-- DAT-177 / T5: Messages from the conversation in own table (without 100 limit and without rerecording JSONB at each commit), token count by
-- message and abstract versioned long conversation. The tess.conversations line starts to save only metadata; `body.messages` is empty.
-- The forgetful ledger continues to erase only the conversation: the messages and abstracts come out together by ON DELETE CASCADE.
SET LOCAL ROLE tess_owner;

CREATE TABLE tess.conversation_messages (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  conversation_id fundacao.identifier NOT NULL,
  seq             integer NOT NULL CHECK (seq > 0),
  message_id      fundacao.identifier NOT NULL,
  role            text NOT NULL CHECK (role IN ('user','assistant')),
  body            jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object'),
  -- Message count. `estimated` = conservative limit by bytes (no local tokenizer for model); `provider` = number returned by provider.
  token_count     integer NOT NULL CHECK (token_count >= 0),
  token_method    text NOT NULL CHECK (token_method IN ('estimated','provider')),
  -- It goes up to each correction of the content (e.g.: pending step closed); summary covering the message ceases to hold.
  content_revision integer NOT NULL DEFAULT 1 CHECK (content_revision > 0),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, conversation_id, seq),
  UNIQUE (tenant_id, workspace_id, conversation_id, message_id),
  FOREIGN KEY (tenant_id, workspace_id, conversation_id) REFERENCES tess.conversations ON DELETE CASCADE
);

CREATE TABLE tess.conversation_summaries (
  tenant_id       fundacao.identifier NOT NULL,
  workspace_id    fundacao.identifier NOT NULL,
  conversation_id fundacao.identifier NOT NULL,
  summary_id      uuid NOT NULL DEFAULT gen_random_uuid(),
  version         integer NOT NULL CHECK (version > 0),
  -- Minimum references of what the abstract covers: seq range, ids and content review of each message (without copying text).
  covers_to_seq   integer NOT NULL CHECK (covers_to_seq > 0),
  covered         jsonb NOT NULL CHECK (jsonb_typeof(covered) = 'array' AND jsonb_array_length(covered) BETWEEN 1 AND 100000),
  text            text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 20000),
  token_count     integer NOT NULL CHECK (token_count >= 0),
  token_method    text NOT NULL CHECK (token_method IN ('estimated','provider')),
  prompt_version  text NOT NULL,
  state           text NOT NULL DEFAULT 'active' CHECK (state IN ('active','invalidated')),
  invalid_reason  text CHECK (invalid_reason IS NULL OR char_length(invalid_reason) <= 64),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, conversation_id, summary_id),
  UNIQUE (tenant_id, workspace_id, conversation_id, version),
  FOREIGN KEY (tenant_id, workspace_id, conversation_id) REFERENCES tess.conversations ON DELETE CASCADE
);
CREATE UNIQUE INDEX conversation_summaries_active ON tess.conversation_summaries (tenant_id, workspace_id, conversation_id) WHERE state = 'active';

ALTER TABLE tess.conversation_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.conversation_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.conversation_messages USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
ALTER TABLE tess.conversation_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE tess.conversation_summaries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tess.conversation_summaries USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON tess.conversation_messages, tess.conversation_summaries TO datacube_app;
GRANT UPDATE (body, token_count, token_method, content_revision) ON tess.conversation_messages TO datacube_app;
GRANT UPDATE (state, invalid_reason) ON tess.conversation_summaries TO datacube_app;
GRANT DELETE ON tess.conversation_messages, tess.conversation_summaries TO datacube_app;

RESET ROLE;

-- Copy of existing messages (conservative estimate by bytes) and emptying JSONB. Additive: nothing disappears, only changes place.
INSERT INTO tess.conversation_messages (tenant_id, workspace_id, conversation_id, seq, message_id, role, body, token_count, token_method)
SELECT c.tenant_id, c.workspace_id, c.conversation_id, m.ord::integer, m.value->>'id', m.value->>'role', m.value,
       ceil(octet_length(m.value->>'content') / 3.0)::integer + 4, 'estimated'
FROM tess.conversations c, LATERAL jsonb_array_elements(c.body->'messages') WITH ORDINALITY AS m(value, ord)
WHERE jsonb_typeof(c.body->'messages') = 'array';
UPDATE tess.conversations SET body = jsonb_set(body, '{messages}', '[]'::jsonb) WHERE jsonb_typeof(body->'messages') = 'array' AND jsonb_array_length(body->'messages') > 0;
