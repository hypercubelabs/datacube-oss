import type { TenantSession } from '@datacube/db';
import type { Principal, SecretRef } from '@datacube/contracts-ts';
import { Refusal } from '@datacube/contracts-ts';
import type { AdminContext, SecretsService } from '@datacube/secrets';
import { validNotificationConfig } from './transport.ts';
import type { NotificationConfig } from './transport.ts';

export const notificationSecretPrefix = 'notification.';
export function notificationVault(secrets: SecretsService) {
  return {
    get isOpen() { return secrets.isOpen; },
    async put(s: TenantSession, ctx: AdminContext, input: { workspaceId: string; id: string; revision: string; config: NotificationConfig }): Promise<SecretRef> {
      if (!ctx.actor.groups.includes('admin') || ctx.actor.tenantId !== s.tenantId || ctx.actor.workspaceId !== input.workspaceId) throw new Refusal(404, 'not_found');
      if (!input.id.startsWith(notificationSecretPrefix) || !validNotificationConfig(input.config)) throw new Refusal(400, 'invalid_schema');
      if (!secrets.isOpen) throw new Refusal(503, 'dependency_unavailable');
      return secrets.putServiceSecret(s, ctx, { workspaceId: input.workspaceId, id: input.id, revision: input.revision, value: JSON.stringify(input.config) }, 'notification-destination');
    },
    async open(s: TenantSession, actor: Principal, requestId: string, ref: SecretRef): Promise<NotificationConfig> {
      if (actor.tenantId !== s.tenantId || !ref.id.startsWith(notificationSecretPrefix)) throw new Refusal(404, 'not_found');
      const resolved = await secrets.openForService(s, actor, requestId, ref, 'notification-destination');
      if (!resolved.granted) throw new Refusal(503, 'dependency_unavailable');
      try { const config: unknown = JSON.parse(resolved.value.toString('utf8')); if (!validNotificationConfig(config)) throw new Error(); return config; }
      catch { throw new Refusal(503, 'dependency_unavailable'); }
      finally { resolved.value.fill(0); }
    },
  };
}
export type NotificationVault = ReturnType<typeof notificationVault>;
