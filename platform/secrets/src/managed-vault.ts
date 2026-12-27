// ESTREITA safe port for OAuth of the managed intake connectors (DAT-248, slice 4): only secrets with id `managed.*` (app
// client secret, key signing state and package of tokens with refresh token). Service secret: the common `put` refuses it,
// the admission of run does not deliver and sandbox never receives it; the access token that runtime uses is recorded separately as a common secret of connection.
import type { TenantSession } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { serviceUses } from './service.ts';
import type { AdminContext, Resolved, SecretsService } from './service.ts';

export const managedSecretPrefix = serviceUses['managed-connector'];

export interface ManagedVault {
  readonly isOpen: boolean;
  /** Saves a revision. id needs to have the `managed.` prefix (RangeError if not). */
  put(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
  /** Opens the secret for a call to the provider (audited). Outside the prefix: denied. */
  open(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<Resolved>;
  exists(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<boolean>;
  revoke(session: TenantSession, ctx: AdminContext, workspaceId: string, ref: SecretRef): Promise<boolean>;
}

const owned = (ref: SecretRef): boolean => typeof ref?.id === 'string' && ref.id.startsWith(managedSecretPrefix);

export function managedVault(service: SecretsService): ManagedVault {
  return {
    get isOpen() { return service.isOpen; },
    put(session, ctx, input) {
      if (typeof input?.id !== 'string' || !input.id.startsWith(managedSecretPrefix)) throw new RangeError('secret id out of the managed connector prefix');
      return service.putServiceSecret(session, ctx, input, 'managed-connector');
    },
    open(session, actor, requestId, ref) { return service.openForService(session, actor, requestId, ref, 'managed-connector'); },
    async exists(session, workspaceId, ref) { return owned(ref) && service.exists(session, workspaceId, ref); },
    async revoke(session, ctx, workspaceId, ref) { return owned(ref) && service.revoke(session, ctx, workspaceId, ref); },
  };
}
