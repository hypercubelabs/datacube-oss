// Revalidate each file reference to the current subject without changing the content or inheriting the ACL from the action.
import { isValid,digest } from '@datacube/contracts-ts';
import type { TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { propertyMediaReadable } from '@datacube/volumes';
import type { ActionsContext, Runtime } from './runtime.ts';

export async function mediaReadable(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, value: unknown, context: ActionsContext): Promise<boolean> {
  const pending: unknown[] = [value], seen = new WeakSet<object>();
  const checked=new Map<string,boolean>();
  let visited = 0;
  while (pending.length) {
    const current = pending.pop();
    if (current === null || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    if (++visited > 100_000) return false;
    const node = current as Record<string, unknown>;
    if ((node.type === 'media' || node.type === 'attachment') && Object.hasOwn(node, 'value')) {
      if (!isValid('TypedValue', node)) return false;
      const key=digest(node);let allowed=checked.get(key);
      if(allowed===undefined){allowed=await propertyMediaReadable(session,identity,node as TypedValue,context,{...rt.policy,now:rt.now});checked.set(key,allowed);}
      if(!allowed)return false;
      continue;
    }
    for (const child of Object.values(current)) pending.push(child);
  }
  return true;
}

/** It also provides the immutable definition that gave rise to the preview, including constants used only in criteria. */
export async function proposalMediaReadable(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, row: { action_id: string; action_version_no: number; input: unknown; rules_input: unknown; effects: unknown; edits: unknown }, context: ActionsContext): Promise<boolean> {
  const definition = (await session.query<{spec: unknown}>('SELECT spec FROM acoes.actions WHERE tenant_id=$1 AND workspace_id=$2 AND action_id=$3 AND version_no=$4', [session.tenantId, identity.principal.workspaceId, row.action_id, row.action_version_no])).rows[0];
  return !!definition && mediaReadable(rt, session, identity, [definition.spec, row.input, row.rules_input, row.effects, row.edits], context);
}
