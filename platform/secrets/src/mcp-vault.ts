// ESTREITA port from the vault to Tess MCP (DAT-206) servers: only secrets with id `mcp.*`. The MCP client does not receive the entire instance of the vault.
import type { TenantSession } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { serviceUses } from './service.ts';
import type { AdminContext, Resolved, SecretsService } from './service.ts';

export const mcpSecretPrefix = serviceUses['mcp-server'];

export interface McpVault {
  readonly isOpen: boolean;
  /** Saves a revision of servidor/pessoa secret. id needs to have the `mcp.` prefix (RangeError if it does not have it). */
  put(session: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
  /** Opens the secret for a call to the server (audited). Outside the prefix: denied. */
  open(session: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<Resolved>;
  exists(session: TenantSession, workspaceId: string, ref: SecretRef): Promise<boolean>;
  revoke(session: TenantSession, ctx: AdminContext, workspaceId: string, ref: SecretRef): Promise<boolean>;
}

const owned = (ref: SecretRef): boolean => typeof ref?.id === 'string' && ref.id.startsWith(mcpSecretPrefix);

export function mcpVault(service: SecretsService): McpVault {
  return {
    get isOpen() { return service.isOpen; },
    put(session, ctx, input) {
      if (typeof input?.id !== 'string' || !input.id.startsWith(mcpSecretPrefix)) throw new RangeError('secret id out of MCP server prefix');
      return service.putServiceSecret(session, ctx, input, 'mcp-server');
    },
    open(session, actor, requestId, ref) { return service.openForService(session, actor, requestId, ref, 'mcp-server'); },
    async exists(session, workspaceId, ref) { return owned(ref) && service.exists(session, workspaceId, ref); },
    async revoke(session, ctx, workspaceId, ref) { return owned(ref) && service.revoke(session, ctx, workspaceId, ref); },
  };
}
