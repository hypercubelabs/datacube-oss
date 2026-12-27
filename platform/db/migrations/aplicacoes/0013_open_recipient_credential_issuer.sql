-- Internal provenance of Open credential. The role of the application cannot change issuer_kind/ref after INSERT.
SET LOCAL ROLE aplicacoes_owner;
ALTER TABLE aplicacoes.credentials
 ADD COLUMN issuer_kind text NOT NULL DEFAULT 'user' CHECK(issuer_kind IN('user','open-sharing')),
 ADD COLUMN issuer_ref fundacao.identifier,
 ADD CONSTRAINT credential_issuer_reference CHECK((issuer_kind='user' AND issuer_ref IS NULL) OR (issuer_kind='open-sharing' AND issuer_ref IS NOT NULL));
ALTER TABLE aplicacoes.credentials ADD CONSTRAINT open_recipient_credential_scope
 CHECK(issuer_kind<>'open-sharing' OR subject_kind='service' AND scopes='[{"family":"dados","access":"read"}]'::jsonb AND autoscope_until IS NULL);
RESET ROLE;
