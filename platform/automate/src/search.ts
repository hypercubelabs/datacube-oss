// Automation in search index. Title by name; finder is who API lets read (owner, or those with read rule): port
// `searchAutomation` is the owner conference, called at search time (DAT-248 M7). Filed is off the index.
import type { TenantSession } from '@datacube/db';
import { indexRemoveMany, indexUpsert, indexUpsertMany } from '@datacube/search';
import type { IndexEntry } from '@datacube/search';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { ResolvedIdentity } from '@datacube/identity';

export interface AutomationIndexRow { workspace_id: string; automation_id: string; owner_subject_id: string; revision: number; created_at: Date; archived_at: Date | null; spec: { name: string; description?: string } }

export function automationIndexEntry(row: AutomationIndexRow): IndexEntry {
  const name = row.spec.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) || row.automation_id;
  return { workspaceId: row.workspace_id, kind: 'automation', id: row.automation_id, version: String(row.revision), title: name, snippet: (row.spec.description?.trim() || 'automation').slice(0, 300), ownerSubjectId: row.owner_subject_id, path: '/Automate', updatedAt: row.created_at, sourceRevision: row.revision };
}

/** It records the automation in the index, or the strip of it when it's filed. */
export async function indexAutomation(session: TenantSession, row: AutomationIndexRow): Promise<void> {
  if (row.archived_at) await indexRemoveMany(session, { workspaceId: row.workspace_id, kind: 'automation', ids: [row.automation_id] });
  else await indexUpsert(session, automationIndexEntry(row));
}

/** Explicit reconstruction (api/src/search-rebuild.ts): unfiled automations of workspace. */
export async function rebuildSearchIndex(session: TenantSession, workspaceId: string): Promise<number> {
  const rows = (await session.query<AutomationIndexRow>(
    'SELECT workspace_id,automation_id,owner_subject_id,revision,created_at,archived_at,spec FROM acoes.automate_automations WHERE tenant_id=$1 AND workspace_id=$2 AND archived_at IS NULL',
    [session.tenantId, workspaceId])).rows;
  return indexUpsertMany(session, rows.map(automationIndexEntry));
}

/** Owner public door for the search: the same GET reading rule (owner reads; others need a read rule) and only unfiled automation. */
export async function searchAutomation(session: TenantSession, identity: ResolvedIdentity, id: string, context: { requestId: string }, policy: DecideOptions) {
  const row = (await session.query<AutomationIndexRow & { owner_kind: string }>('SELECT * FROM acoes.automate_automations WHERE tenant_id=$1 AND workspace_id=$2 AND automation_id=$3 AND archived_at IS NULL', [session.tenantId, identity.principal.workspaceId, id])).rows[0];
  if (!row) return null;
  const owner = row.owner_subject_id === identity.principal.subjectId && row.owner_kind === identity.principal.subjectKind && !identity.delegate;
  if (!owner && !(await decideAndAudit(session, identity, { resource: { tenantId: session.tenantId, workspaceId: row.workspace_id, kind: 'automation', id, version: String(row.revision) }, operation: 'read', purpose: identity.principal.purpose }, context, policy)).decision.allow) return null;
  return { ownerSubjectId: row.owner_subject_id, name: row.spec.name };
}
