// ESTREITA safe port for model router (DAT-43): only what it needs, only for provider key secrets (id with prefix
// `provider.`). The router does not receive the entire instance of the vault, which also serves the execution service (trying capacity, run secret
// resolution, general revocation): with this door, nor a fault in the router opens, records, consultation or revoke secret of another use.
import type { TenantSession } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { serviceUses } from './service.ts';
import type { AdminContext, Resolved, SecretsService } from './service.ts';

export const providerSecretPrefix = serviceUses['model-provider'];

export interface ProviderVault {
  /** Does the vault have a key to the facility? */
  readonly isOpen: boolean;
  /** Saves a revision of the provider key. id needs to have the `provider.` prefix (RangeError if it does not have it). */
  put(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
  /** Opens the key for a call to the (audited) provider. Outside the prefix: denied. */
  openForService(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<Resolved>;
  /** Does the revision exist and not been revoked? Never decipher. Outside the prefix: false. */
  exists(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<boolean>;
  /** Repeat a key revision (change or withdraw from provider's credentials). Outside the prefix: false. */
  revoke(session: TenantSession, ctx: AdminContext, workspaceId: string, ref: SecretRef): Promise<boolean>;
}

const owned = (ref: SecretRef): boolean => typeof ref?.id === 'string' && ref.id.startsWith(providerSecretPrefix);

export function providerVault(service: SecretsService): ProviderVault {
  return {
    get isOpen() {
      return service.isOpen;
    },
    put(session, ctx, input) {
      if (typeof input?.id !== 'string' || !input.id.startsWith(providerSecretPrefix)) throw new RangeError('secret id out of provider key prefix');
      return service.putServiceSecret(session, ctx, input, 'model-provider');
    },
    openForService(session, actor, requestId, ref) {
      return service.openForService(session, actor, requestId, ref, 'model-provider');
    },
    async exists(session, workspaceId, ref) {
      return owned(ref) && service.exists(session, workspaceId, ref);
    },
    async revoke(session, ctx, workspaceId, ref) {
      return owned(ref) && service.revoke(session, ctx, workspaceId, ref);
    },
  };
}
