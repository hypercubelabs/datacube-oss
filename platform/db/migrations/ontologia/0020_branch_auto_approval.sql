-- DAT-169: Branch policy, even off in legacy. No concession is created.
SET LOCAL ROLE ontologia_owner;
ALTER TABLE ontologia.ontology_branches ADD COLUMN auto_approve_proposals boolean NOT NULL DEFAULT false;
-- Domain zoom preserves all previous activities without erasing history.
ALTER TABLE ontologia.ontology_branch_activity DROP CONSTRAINT ontology_branch_activity_kind_check;
ALTER TABLE ontologia.ontology_branch_activity ADD CONSTRAINT ontology_branch_activity_kind_check
 CHECK (kind IN ('created','changed','reverted','rebased','proposal_opened','comment','approved','auto_approved','changes_requested','merged','merge_failed','discarded'));
RESET ROLE;
