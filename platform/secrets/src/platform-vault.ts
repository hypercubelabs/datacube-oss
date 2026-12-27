// ESTREITA safe port for platform configuration (DAT-179 T7): Secrets only with `platform.*` id (Tess model key, Decision API, e-mail password, OAuth apps client secret).
import type { TenantSession } from '@datacube/db';
import { withAccountScope } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { serviceUses } from './service.ts';
import type { AdminContext, Resolved, SecretsService } from './service.ts';

export const platformSecretPrefix = serviceUses['platform-config'];

export interface PlatformVault {
  readonly isOpen: boolean;
  put(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
  open(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<Resolved>;
  exists(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<boolean>;
  revoke(session: TenantSession, ctx: AdminContext, workspaceId: string, ref: SecretRef): Promise<boolean>;
}

const owned = (ref: SecretRef): boolean => typeof ref?.id === 'string' && ref.id.startsWith(platformSecretPrefix);

export function platformVault(service: SecretsService): PlatformVault {
  return {
    get isOpen() { return service.isOpen; },
    put(session, ctx, input) {
      if (typeof input?.id !== 'string' || !input.id.startsWith(platformSecretPrefix)) throw new RangeError('secret id out of the platform configuration prefix');
      // Platform safe: the secret is CONTA (guarded in workspace default), not the workspace of the identity it edits (DAT-248 3b).
      return withAccountScope(session, () => service.putServiceSecret(session, ctx, input, 'platform-config'));
    },
    open(session, actor, requestId, ref) { return withAccountScope(session, () => service.openForService(session, actor, requestId, ref, 'platform-config')); },
    async exists(session, workspaceId, ref) { return owned(ref) && withAccountScope(session, () => service.exists(session, workspaceId, ref)); },
    async revoke(session, ctx, workspaceId, ref) { return owned(ref) && withAccountScope(session, () => service.revoke(session, ctx, workspaceId, ref)); },
  };
}
