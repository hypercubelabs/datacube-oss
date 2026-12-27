SET LOCAL ROLE fundacao_owner;
ALTER TABLE fundacao.feedback ADD COLUMN may_contact boolean NOT NULL DEFAULT false,
 ADD COLUMN screenshot bytea CHECK(octet_length(screenshot)<=2097152),
 ADD COLUMN screenshot_mime text CHECK(screenshot_mime IN ('image/png','image/jpeg')),
 ADD CONSTRAINT feedback_screenshot_pair CHECK ((screenshot IS NULL)=(screenshot_mime IS NULL));
ALTER TABLE fundacao.feedback FORCE ROW LEVEL SECURITY;
RESET ROLE;
