// ESTREITA safe port for Tess (DAT-207) work connectors: only secrets with id `connection.*`. The connector client does not receive the entire instance of the vault.
import type { TenantSession } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { serviceUses } from './service.ts';
import type { AdminContext, Resolved, SecretsService } from './service.ts';

export const connectionSecretPrefix = serviceUses['work-connection'];

export interface ConnectionVault {
  readonly isOpen: boolean;
  /** Saves a review of the OAuth or person's secret. id needs to have the `connection.` prefix (RangeError if it doesn't have it). */
  put(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
  /** Opens the secret for a call to the server (audited). Outside the prefix: denied. */
  open(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<Resolved>;
  exists(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<boolean>;
  revoke(session: TenantSession, ctx: AdminContext, workspaceId: string, ref: SecretRef): Promise<boolean>;
}

const owned = (ref: SecretRef): boolean => typeof ref?.id === 'string' && ref.id.startsWith(connectionSecretPrefix);

export function connectionVault(service: SecretsService): ConnectionVault {
  return {
    get isOpen() { return service.isOpen; },
    put(session, ctx, input) {
      if (typeof input?.id !== 'string' || !input.id.startsWith(connectionSecretPrefix)) throw new RangeError('secret id out of work connection prefix');
      return service.putServiceSecret(session, ctx, input, 'work-connection');
    },
    open(session, actor, requestId, ref) { return service.openForService(session, actor, requestId, ref, 'work-connection'); },
    async exists(session, workspaceId, ref) { return owned(ref) && service.exists(session, workspaceId, ref); },
    async revoke(session, ctx, workspaceId, ref) { return owned(ref) && service.revoke(session, ctx, workspaceId, ref); },
  };
}
