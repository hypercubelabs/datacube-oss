// Reading pages of ontology: displacement represents only authorized items.
import { Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { signCursor, verifyCursor } from '@datacube/search';
import type { CursorBinding } from '@datacube/search';
import type { Runtime } from './runtime.ts';

export interface ListOptions { limit?: number; cursor?: string | null }
export interface ObjectListOptions extends ListOptions { type: string; q?: string }

export function listOptions(options: ListOptions): { limit: number; cursor: string | null } {
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
  const cursor = options.cursor ?? null;
  if (cursor !== null && (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 2048)) throw new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
  return { limit, cursor };
}

export function listPage(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, options: ListOptions, specific: CursorBinding) {
  const { limit, cursor } = listOptions(options);
  const now = rt.now().getTime();
  const binding = { ...specific, t: session.tenantId, w: identity.principal.workspaceId, s: identity.principal.subjectId, d: identity.delegate?.subjectId ?? null };
  const offset = cursor === null ? 0 : verifyCursor(rt.cursorKey, 'ontology-cursor', cursor, binding, now, { staleKeys: ['p', 'm'] });
  return {
    offset, limit,
    next: (hasMore: boolean): string | null => hasMore ? signCursor(rt.cursorKey, 'ontology-cursor', binding, offset + limit, now + rt.cursorTtlSeconds * 1000) : null,
  };
}
