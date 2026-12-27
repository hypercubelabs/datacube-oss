// DAT-248 ("Choose location" of the Action editor, such as projeto/pasta of a feature in Palantir Foundry). The Action place in Workspace is stored
// in one font, the Workspace tree (fundacao.assets, owner Foundation): Action becomes a `action` item with the same id, inside the chosen folder.
// Here only the decision of the owner: reading the site requires reading the Action; changing requires the same `create` that publishes a new version, per person in its own session.
import { Denied, hidden } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { NO_POLICY } from '@datacube/audit';
import { actionState } from './action-lifecycle-state.ts';
import { loadAction } from './definitions.ts';
import { audit, authorize, isHumanSession } from './runtime.ts';
import type { ActionsContext, Runtime } from './runtime.ts';

export async function actionLocationAccess(rt: Runtime, s: TenantSession, i: ResolvedIdentity, actionId: string, change: boolean, ctx: ActionsContext): Promise<{ name: string } | Denied> {
  const ws = i.principal.workspaceId;
  const row = await loadAction(s, ws, actionId);
  if (!row || (await actionState(s, ws, actionId)).archived_at) return hidden();
  const read = await authorize(rt, s, i, actionId, 'read', ctx);
  if (read instanceof Denied) return read;
  // The name of the item in the folder is the display name; bar and control characters do not fit a Workspace name.
  const name = (('displayName' in row.spec && row.spec.displayName) || actionId).replace(/[/\\\u0000-\u001f]/gu, '-').trim().slice(0, 256) || actionId;
  if (!change) return { name };
  if (!isHumanSession(i)) {
    await audit(s, i, ctx, { operation: 'actions.definition.location', resource: { kind: 'action', id: actionId }, decision: 'denied', policyVersion: NO_POLICY, payload: { reason: i.delegate !== null ? 'delegated' : 'not_human' } });
    return new Denied(403, 'forbidden', [{ field: 'subject', reason: 'denied' }]);
  }
  const decision = await authorize(rt, s, i, actionId, 'create', ctx, () => new Denied(403, 'forbidden'));
  if (decision instanceof Denied) return decision;
  await audit(s, i, ctx, { operation: 'actions.definition.location', resource: { kind: 'action', id: actionId, version: `v${row.version_no}` }, decision: 'allowed', policyVersion: decision.policyVersion, payload: {} });
  return { name };
}
