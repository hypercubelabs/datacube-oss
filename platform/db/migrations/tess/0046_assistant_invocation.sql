-- DAT-175 T3: the assistant's receipt begins to point to the invocation of the core that produced it (Prefer: respond-async closes the receipt in the reading).
ALTER TABLE tess.assistant_responses ADD COLUMN invocation_id text;
ALTER TABLE tess.assistant_responses FORCE ROW LEVEL SECURITY;
