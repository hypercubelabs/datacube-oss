// ESTREITA port of the vault for Git credentials per person (DAT-248, WSP-01, Settings › Linked accounts): only secrets with id `git.*`.
// The token never goes to run sandbox (reserved id: lookup/resolve deny) and is only opened by the API Git client for an operation of who is owner.
import type { TenantSession } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { serviceUses } from './service.ts';
import type { AdminContext, Resolved, SecretsService } from './service.ts';

export const gitSecretPrefix = serviceUses['git-credential'];

export interface GitVault {
  readonly isOpen: boolean;
  put(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
  open(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<Resolved>;
  revoke(session: TenantSession, ctx: AdminContext, workspaceId: string, ref: SecretRef): Promise<boolean>;
}

const owned = (ref: SecretRef): boolean => typeof ref?.id === 'string' && ref.id.startsWith(gitSecretPrefix);

export function gitVault(service: SecretsService): GitVault {
  return {
    get isOpen() { return service.isOpen; },
    put(session, ctx, input) {
      if (typeof input?.id !== 'string' || !input.id.startsWith(gitSecretPrefix)) throw new RangeError('secret id out of Git credential prefix');
      return service.putServiceSecret(session, ctx, input, 'git-credential');
    },
    open(session, actor, requestId, ref) { return service.openForService(session, actor, requestId, ref, 'git-credential'); },
    async revoke(session, ctx, workspaceId, ref) { return owned(ref) && service.revoke(session, ctx, workspaceId, ref); },
  };
}
