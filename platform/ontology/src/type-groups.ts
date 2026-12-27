// Groups organize metadata of ontology; they are neither identity groups nor grant access to types.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, Denied, finishIdempotent, hidden } from '@datacube/catalog';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ObjectTypeGroup, ObjectTypeGroupList, ObjectTypeGroupRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { listOptions, listPage } from './pagination.ts';
import type { ListOptions } from './pagination.ts';
import { authorize, policyRef } from './runtime.ts';
import type { OntologyContext, Runtime } from './runtime.ts';

interface GroupRow { group_id: string; name: string; description: string }
const view = (session: TenantSession, workspaceId: string, row: GroupRow): ObjectTypeGroup => assertValid<ObjectTypeGroup>('ObjectTypeGroup', {
  ref: { tenantId: session.tenantId, workspaceId, kind: 'object-type-group', id: row.group_id, version: 'v1' }, name: row.name, description: row.description,
});

export async function assertTypeGroups(session: TenantSession, workspaceId: string, groups: string[]): Promise<void> {
  if (groups.length === 0) return;
  const found = await session.query('SELECT group_id FROM ontologia.object_type_groups WHERE tenant_id = $1 AND workspace_id = $2 AND group_id = ANY($3::text[])', [session.tenantId, workspaceId, groups]);
  if (found.rows.length !== groups.length) throw new Refusal(400, 'invalid_schema', [{ field: 'groups', reason: 'invalid' }]);
}

export async function createTypeGroup(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, request: unknown, key: string, context: OntologyContext): Promise<ObjectTypeGroup | Denied> {
  if (!isValid('ObjectTypeGroupRequest', request)) throw new Refusal(400, 'invalid_schema', [{ field: 'body', reason: 'invalid' }]);
  const body = request as ObjectTypeGroupRequest;
  if (!body.name.trim()) throw new Refusal(400, 'invalid_schema', [{ field: 'name', reason: 'invalid' }]);
  const { principal } = identity;
  const workspaceId = principal.workspaceId;
  const decision = await authorize(rt, session, identity, policyRef(session, workspaceId, 'object-type', 'groups'), 'create', context, () => new Denied(403, 'forbidden'));
  if (decision instanceof Denied) return decision;
  const payloadDigest = digest({ workspaceId, body });
  const started = await beginIdempotent<ObjectTypeGroup>(session, principal.subjectId, 'ontology.type-group.create', key, payloadDigest);
  if (started.replay) return started.replay;
  const id = randomUUID();
  await session.query('INSERT INTO ontologia.object_type_groups (tenant_id, workspace_id, group_id, name, description, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [session.tenantId, workspaceId, id, body.name, body.description ?? '', principal.subjectId]);
  await record(session, { principal, operation: 'ontology.type-group.create', resource: { kind: 'object-type-group', id, version: 'v1' }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), payload: {} });
  const result = view(session, workspaceId, { group_id: id, name: body.name, description: body.description ?? '' });
  await finishIdempotent(session, principal.subjectId, 'ontology.type-group.create', key, payloadDigest, result);
  return result;
}

/** Legible metadata for authenticated workspace members; types continue with their own policy. */
export async function listTypeGroups(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, options: ListOptions): Promise<ObjectTypeGroupList> {
  listOptions(options);
  const { workspaceId } = identity.principal;
  const rows = (await session.query<GroupRow>('SELECT group_id, name, description FROM ontologia.object_type_groups WHERE tenant_id = $1 AND workspace_id = $2 ORDER BY group_id', [session.tenantId, workspaceId])).rows;
  const page = listPage(rt, session, identity, options, { u: 'type-groups', m: digest(rows) });
  return assertValid<ObjectTypeGroupList>('ObjectTypeGroupList', { items: rows.slice(page.offset, page.offset + page.limit).map(row => view(session, workspaceId, row)), nextCursor: page.next(rows.length > page.offset + page.limit) });
}

export async function getTypeGroup(session: TenantSession, identity: ResolvedIdentity, id: string): Promise<ObjectTypeGroup | Denied> {
  const workspaceId = identity.principal.workspaceId;
  const row = (await session.query<GroupRow>('SELECT group_id, name, description FROM ontologia.object_type_groups WHERE tenant_id = $1 AND workspace_id = $2 AND group_id = $3', [session.tenantId, workspaceId, id])).rows[0];
  return row ? view(session, workspaceId, row) : hidden();
}
