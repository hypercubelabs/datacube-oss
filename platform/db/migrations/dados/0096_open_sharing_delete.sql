-- DAT-248 (CAT-07): delete share and delete recipient (Catalog Explorer › Shares/Recipients › Delete).
-- The exclusion is effective removal: derivative policies are expired before (as in suspension) and share lines
-- (items, assignments, concessions, catalog links, notebooks, volumes, models) or the recipient (activations,
-- OIDC policy, assignments, concessions, bonds) come out in the same transaction, in order of foreign keys.
-- No leftover readable line: all reading (local, protocol, signed capacity) revaliates the share and live recipient
-- and starts to answer "does not exist". The trail is in fundacao.audit; the already revoked Open credentials remain in
-- Applications such as historical record (revoked_at), no live link. Static SQL, without EXECUTE or SELECT INTO.
SET LOCAL ROLE dados_owner;
GRANT DELETE ON dados.open_shares,dados.open_share_assets,dados.open_share_assignments,dados.open_share_grants,dados.open_share_catalog_bindings,
 dados.open_share_notebooks,dados.open_share_volumes,dados.open_share_models,
 dados.open_share_recipients,dados.open_share_recipient_activations,dados.open_share_recipient_oidc TO datacube_app;
RESET ROLE;
