export { createIdentityService } from './service.ts';
export { searchWorkspacePrincipals, workspacePrincipalExists,workspacePrincipalEmail,workspaceAdminIdentity } from './principals.ts';
export type { IdentityService, IdentityServiceOptions, Requirement, ResolvedIdentity, ResolveOptions } from './service.ts';
export { bindBrowserSession, browserSessionOf } from './session-workspace.ts';
export type { BrowserSessionContext, SessionWorkspaceDropped } from './session-workspace.ts';
export { resolveConfig, assertJwksUri, defaultAlgorithms, IdentityConfigError } from './config.ts';
export type { IdentityConfig, ResolvedIdentityConfig, SigningAlgorithm } from './config.ts';
export { AccessDenied, BootstrapRefused, IdentityUnavailable, TokenRejected } from './errors.ts';
export type { ForbiddenReason, TokenRejection } from './errors.ts';
export { JwksCache, httpJwksFetcher, algorithmOf } from './jwks.ts';
export type { JwksDocument, JwksFetcher } from './jwks.ts';
export { createTokenVerifier } from './token.ts';
export { recipientJwtOf, recipientAudienceOf, verifyRecipientOidcToken, recipientAudiencePrefix } from './open-recipient-oidc.ts';
export type { RecipientOidcPolicy, RecipientOidcVerification } from './open-recipient-oidc.ts';
export type { TokenVerifier, VerifiedToken } from './token.ts';
export { findMemberships, lockActiveServiceMembership, grantMembership, revokeMembership, ensureMembershipGroups } from './memberships.ts';
export type { AdminContext, GrantInput, Membership } from './memberships.ts';
export { isRevoked, purgeExpiredRevocations, referenceHash, refsOf, revocationRetentionMarginSeconds, revoke } from './revocation.ts';
export type { RevocationKind, RevocationReason, RevocationRef, RevokeInput } from './revocation.ts';
export { bootstrapMaxTtlSeconds, bootstrapMinTtlSeconds, issueBootstrapToken, parseBootstrapToken, redeemBootstrapToken } from './bootstrap.ts';
export type { IssueBootstrapInput, IssuedBootstrapToken, RedeemInput } from './bootstrap.ts';

export { createIdentityManagement, identityWorkspace, identityWorkspaceLock, identityEtag } from './management.ts';
export type { IdentityManagementOptions } from './management.ts';

export { apiPrincipalExists as workspaceActorExists } from './api-principals.ts';
export { defaultWorkspaceId, ensureDefaultWorkspace, getWorkspace, listMemberWorkspaces, listWorkspaces } from './workspaces.ts';
export type { WorkspaceRecord } from './workspaces.ts';

export { servicePrincipalPermissionTarget } from './api-principals.ts';
export { provisionServicePrincipal } from './api-principals.ts';
