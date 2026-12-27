// ESTREITA port from the vault to the imported OpenSharing provider (DAT-248, CON-06): only secrets with id `sharing.*` (the token bearer of
// the profile file). Service secret: the common `put` refuses it, the admission of run does not deliver it and the sandbox never gets it. The opening
// asks for the explicit provider's workspace of origin, because the catalog created about it may be linked to another workspace.
import type { TenantSession } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { serviceUses } from './service.ts';
import type { AdminContext, Resolved, SecretsService } from './service.ts';

export const sharingProviderSecretPrefix = serviceUses['sharing-provider'];

export interface SharingProviderVault {
  readonly isOpen: boolean;
  /** Saves a revision of the provider's token. id needs to have the `sharing.` prefix (RangeError if it doesn't have it). */
  put(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
  /** Opens the token for a call to the provider (audited with use). Outside the prefix: denied. */
  open(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef, secretWorkspaceId: string, use: { providerId: string; purpose: string }): Promise<Resolved>;
  exists(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<boolean>;
  revoke(session: TenantSession, ctx: AdminContext, workspaceId: string, ref: SecretRef): Promise<boolean>;
}

const owned = (ref: SecretRef): boolean => typeof ref?.id === 'string' && ref.id.startsWith(sharingProviderSecretPrefix);

export function sharingProviderVault(service: SecretsService): SharingProviderVault {
  return {
    get isOpen() { return service.isOpen; },
    put(session, ctx, input) {
      if (typeof input?.id !== 'string' || !input.id.startsWith(sharingProviderSecretPrefix)) throw new RangeError('secret id out of the OpenSharing provider prefix');
      return service.putServiceSecret(session, ctx, input, 'sharing-provider');
    },
    open(session, actor, requestId, ref, secretWorkspaceId, use) { return service.openForSharingProvider(session, actor, requestId, ref, secretWorkspaceId, use); },
    async exists(session, workspaceId, ref) { return owned(ref) && service.exists(session, workspaceId, ref); },
    async revoke(session, ctx, workspaceId, ref) { return owned(ref) && service.revoke(session, ctx, workspaceId, ref); },
  };
}
