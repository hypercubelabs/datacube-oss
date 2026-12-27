// Security tab of the object type (Viewer, Editor and Owner, as in Palantir Foundry), about the policy rules that already
// exist (fundacao.policies by platform/policy permission service). No parallel access list: Each role is a `object-type/<id>` rule.
import type { TenantSession } from '@datacube/db';
import type { PermissionTarget } from '@datacube/policy';
import { loadType } from './model.ts';
import { typeIdPattern, typeVersionLabel } from './ids.ts';

/** Properties that role covers: all of the current version and time series (the same as the creator of the type reads). */
export const typeRoleColumns = (definition: { properties: { column: { name: string } }[]; timeSeries?: { name: string }[] }): string[] =>
  [...new Set([...definition.properties.map(property => property.column.name), ...(definition.timeSeries ?? []).map(item => item.name)])];

/**
 * * Target of the permission service for `object-type`: the owner is the one who created v1 of the type (the same as the owner-read-type and owner-write-type rules) and the
 * columns are the properties of the current version. Nonexistent or excluded type responds null (404, without revealing that it existed).
 */
export async function objectTypePermissionTarget(session: TenantSession, workspaceId: string, typeId: string): Promise<PermissionTarget | null> {
  if (!typeIdPattern.test(typeId)) return null;
  const row = await loadType(session, workspaceId, typeId);
  if (!row) return null;
  const owner = (await session.query<{ created_by: string; subject_kind: 'human' | 'service' | null }>(
    `SELECT v.created_by, (SELECT m.subject_kind FROM fundacao.memberships m WHERE m.tenant_id = v.tenant_id AND m.workspace_id = v.workspace_id AND m.subject_id = v.created_by LIMIT 1) AS subject_kind
       FROM ontologia.object_type_versions v WHERE v.tenant_id = $1 AND v.workspace_id = $2 AND v.type_id = $3 AND v.version_no = 1`,
    [session.tenantId, workspaceId, typeId])).rows[0];
  return {
    id: typeId, workspaceId, ownerSubjectId: owner?.created_by ?? null, ownerKind: owner ? owner.subject_kind ?? 'human' : null,
    resourceKind: 'object-type', revision: typeVersionLabel(row.version_no),
    columns: typeRoleColumns(row.definition),
  };
}
