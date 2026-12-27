// ESTREITA safe port for the password of the role owner of each Datacube Database project (DAT-279, CMP-05): only secrets with id `lakebase.*`.
// The password never goes to run sandbox (reserved id: lookup/resolve deny) and is only opened by API, to connect to the project database
// (SQL Editor) or to deliver it to anyone who has Can manage in Connect.
import type { TenantSession } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { serviceUses } from './service.ts';
import type { AdminContext, Resolved, SecretsService } from './service.ts';

export const lakebaseSecretPrefix = serviceUses['lakebase-role'];

export interface LakebaseVault {
  readonly isOpen: boolean;
  put(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
  open(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<Resolved>;
  revoke(session: TenantSession, ctx: AdminContext, workspaceId: string, ref: SecretRef): Promise<boolean>;
}

const owned = (ref: SecretRef): boolean => typeof ref?.id === 'string' && ref.id.startsWith(lakebaseSecretPrefix);

export function lakebaseVault(service: SecretsService): LakebaseVault {
  return {
    get isOpen() { return service.isOpen; },
    put(session, ctx, input) {
      if (typeof input?.id !== 'string' || !input.id.startsWith(lakebaseSecretPrefix)) throw new RangeError('secret id outside Datacube Database prefix');
      return service.putServiceSecret(session, ctx, input, 'lakebase-role');
    },
    open(session, actor, requestId, ref) { return service.openForService(session, actor, requestId, ref, 'lakebase-role'); },
    async revoke(session, ctx, workspaceId, ref) { return owned(ref) && service.revoke(session, ctx, workspaceId, ref); },
  };
}
