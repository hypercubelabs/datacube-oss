import {visualPrepIds} from '@datacube/pipelines';
import type {TenantSession} from '@datacube/db';
import type {WorkspaceEntry} from '@datacube/contracts-ts';

/** The catalog has already authorized entry; the recipe owner distinguishes VDP from ETL without reading its document. */
export async function withPipelineType(session: TenantSession, workspaceId: string, entry: WorkspaceEntry): Promise<WorkspaceEntry> {
  return (await withPipelineTypes(session, workspaceId, [entry]))[0]!;
}
export async function withPipelineTypes(session: TenantSession, workspaceId: string, entries: readonly WorkspaceEntry[]): Promise<WorkspaceEntry[]> {
  const visual = await visualPrepIds(session, workspaceId, entries.filter(entry => entry.kind === 'pipeline').map(entry => entry.ref.id));
  return entries.map(entry => entry.kind === 'pipeline' ? {...entry, pipelineKind: visual.has(entry.ref.id) ? 'visual_preparation' : 'etl'} : entry);
}
