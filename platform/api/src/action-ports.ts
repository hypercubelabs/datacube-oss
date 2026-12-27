// DAT-126. Actions ports for the owners Functions and Notifications. Actions service is born before others (security-env); ports are "lazy" and the Actions module connects
// them when the API goes up. No connection, rules by Function and effects respond 503, without trying to alternative path.
import { Refusal } from '@datacube/contracts-ts';
import { unwrap } from '@datacube/catalog';
import { bindFunctionConsumer, unbindFunctionConsumer } from '@datacube/functions';
import type { FunctionsService } from '@datacube/functions';
import type { NotificationsService } from '@datacube/notifications';
import type { ActionFunctionsPort, ActionNotificationsPort } from '@datacube/actions';

export interface ActionPortSources { functions: () => FunctionsService; notifications: () => NotificationsService }
export function lazyActionPorts() {
  let sources: ActionPortSources | undefined;
  const need = (): ActionPortSources => { if (!sources) throw new Refusal(503, 'dependency_unavailable'); return sources; };
  const functions: ActionFunctionsPort = {
    async inspect(s, who, id, version, ctx) {
      const found = await need().functions().inspect(s, who, id, version, ctx);
      return found ? { parameters: found.parameters, output: found.output, deprecated: found.deprecated } : null;
    },
    async start(s, who, id, version, args, key, ctx) {
      const svc = need().functions();
      const fn = unwrap(await svc.get(s, who, id, ctx));
      const started = unwrap(await svc.execute(s, who, id, { mode: 'call', version, arguments: args }, fn.revision, key, ctx));
      return started.id;
    },
    result: (s, who, executionId, ctx) => need().functions().callResult(s, who, executionId, ctx),
    bind: (s, workspaceId, functionId, b) => bindFunctionConsumer(s, workspaceId, functionId, { kind: 'action', id: b.id, name: b.name, version: b.version, resourceKind: 'action' }),
    unbind: (s, workspaceId, functionId, consumerId) => unbindFunctionConsumer(s, workspaceId, functionId, 'action', consumerId),
  };
  const notifications: ActionNotificationsPort = {
    destinationType: (s, who, id, ctx) => need().notifications().destinationType(s, who, id, ctx),
    enqueue: (s, who, destinationId, invocationId, key, ctx) => need().notifications().enqueueAction(s, who, { destinationId, invocationId }, key, ctx),
    status: (s, workspaceId, ids) => need().notifications().deliveryStatus(s, workspaceId, ids) as ReturnType<ActionNotificationsPort['status']>,
  };
  return { functions, notifications, attach(next: ActionPortSources) { sources = next; } };
}
export type ActionPorts = ReturnType<typeof lazyActionPorts>;
