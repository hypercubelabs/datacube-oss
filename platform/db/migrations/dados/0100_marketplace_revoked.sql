-- DAT-324: Who manages Marketplace removes access from a person without unpublished the product. Revoked state is final: do not return by restore.
SET LOCAL ROLE dados_owner;
ALTER TABLE dados.marketplace_access DROP CONSTRAINT marketplace_access_status_check;
ALTER TABLE dados.marketplace_access ADD CONSTRAINT marketplace_access_status_check
 CHECK(status IN ('Pending','Installed','Removed','Rejected','Cancelled','Revoked'));
RESET ROLE;
