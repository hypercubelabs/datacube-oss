import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { AppDraftRequest, ApplicationVersion, ResourceRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { certificationOf } from '@datacube/catalog';
import { validateWorkshop } from './workshop-model.ts';

export const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
// unpublished_at (DSH-17): the publication has been removed; the draft and history stay, and no version is served until it is published again.
export interface AppRow { app_id: string; revision: number; draft: AppDraftRequest; published_version: number; unpublished_at?: Date | null;certification?:'certified'|'deprecated'|null }
export const columns = 'app_id, revision, draft, published_version, unpublished_at';
export const isPublished = (row: AppRow): boolean => row.published_version > 0 && !row.unpublished_at;
export const appRef = (s: TenantSession, ws: string, id: string, version: string): ResourceRef => ({ tenantId: s.tenantId, workspaceId: ws, kind: 'app', id, version });

export function validateDraft(body: unknown, tenant: string, workspace: string): AppDraftRequest {
  if (!isValid('AppDraftRequest', body)) throw invalid('body');
  const draft = body as AppDraftRequest;
  if (JSON.stringify(draft).includes('\\u0000')) throw invalid('body');
  if (draft.kind === 'analysis' && Buffer.byteLength(JSON.stringify(draft), 'utf8') > 65536) throw invalid('body');
  if (draft.kind === 'operational' && draft.widgets.length === 0) throw invalid('widgets');
  if (draft.kind === 'analysis') {
    if (draft.widgets.length || !draft.cards) throw invalid('cards');
    const ids = new Set<string>();
    for (const card of draft.cards) {
      if (ids.has(card.id)) throw invalid('cards');
      ids.add(card.id);
      if ('type' in card.query && (card.query.type.tenantId !== tenant || card.query.type.workspaceId !== workspace)) throw new Refusal(403, 'forbidden');
    }
  } else if (draft.cards !== undefined) throw invalid('cards');
  validateWorkshop(draft, tenant, workspace);
  const ids = new Set<string>();
  for (const widget of draft.widgets) {
    if (ids.has(widget.id)) throw invalid('widgets');
    ids.add(widget.id);
    if (widget.kind === 'agent_chat' || widget.kind === 'quiver_dashboard' || widget.kind === 'function') continue;
    const ref = widget.kind === 'saved_query_result' ? widget.query : widget.query.type;
    if (ref.tenantId !== tenant || ref.workspaceId !== workspace) throw new Refusal(403, 'forbidden');
    if (widget.kind === 'saved_query_result') {
      if (ref.kind !== 'query' || !/^[1-9][0-9]{0,8}$/.test(ref.version)) throw invalid('widgets.query');
    } else if (widget.kind === 'object_list' || widget.kind === 'freshness' || widget.kind === 'object_table') {
      if (ref.kind !== 'object-type' || !/^(current|v[1-9][0-9]{0,8})$/.test(ref.version) || widget.query.cursor !== null || widget.query.limit > 100) throw invalid('widgets.query');
    }
  }
  return draft;
}

export function versionView(s: TenantSession, ws: string, row: AppRow, version = 'draft'): ApplicationVersion {
  const release = isPublished(row) ? appRef(s, ws, row.app_id, `v${row.published_version}`) : null;
  return assertValid<ApplicationVersion>('ApplicationVersion', {
    application: { ref: appRef(s, ws, row.app_id, version), kind: row.draft.kind, title: row.draft.title,
      documentDigest: digest(row.draft), bindings: [...row.draft.widgets.flatMap(w => w.kind === 'saved_query_result' ? [w.query] : w.kind === 'action_button' || w.kind === 'form' ? [w.query.type, w.definition] : w.kind === 'agent_chat' ? [] : w.kind === 'quiver_dashboard' ? [w.analysis] : w.kind === 'function' ? [{ tenantId: s.tenantId, workspaceId: ws, kind: 'ontology-function', id: w.functionId, version: w.version }] : [w.query.type]), ...(row.draft.cards ?? []).flatMap(c => 'type' in c.query ? [c.query.type] : [])],
      release, state: version === 'draft' ? 'draft' : 'published', revision: row.revision,certification:row.certification??null }, widgets: row.draft.widgets,
    ...(row.draft.cards ? { cards: row.draft.cards } : {}),
    ...(row.draft.pages ? { pages: row.draft.pages } : {}),
    ...(row.draft.variables ? { variables: row.draft.variables } : {}),
  });
}

export async function load(s: TenantSession, ws: string, id: string, lock = false): Promise<AppRow | null> {
  const { rows } = await s.query<AppRow>(`SELECT ${columns} FROM aplicacoes.applications WHERE tenant_id=$1 AND workspace_id=$2 AND app_id=$3${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws, id]);
  return rows[0] ? {...rows[0],certification:await certificationOf(s,ws,'app',id)} : null;
}
export function requireRevision(actual: number, expected: number): void {
  if (!Number.isSafeInteger(expected) || expected < 1) throw invalid('if-match');
  if (actual !== expected) throw new Refusal(409, 'revision_conflict');
}
