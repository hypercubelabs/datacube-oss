-- DAT-217: AI Gateway template deletion. Model and policy remain immutable by version: delete save the next version with
-- `deleted = true` (copy of the previous one; created_by and created_at say who deleted it and when). When the larger version is excluded, the
-- resource ceases to exist for reading, listing and routing. The previous versions remain, because the invocations ledger points to them.
-- deleted identifier does not return to use: the access rule granted to the old model cannot be valid for another. Additive: today's lines
-- are `deleted = false` and nothing changes for them.
SET LOCAL ROLE tess_owner;
ALTER TABLE tess.models ADD COLUMN deleted boolean NOT NULL DEFAULT false;
ALTER TABLE tess.routing_policies ADD COLUMN deleted boolean NOT NULL DEFAULT false;
RESET ROLE;
