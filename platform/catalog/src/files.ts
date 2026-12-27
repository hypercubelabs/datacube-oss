import { extname } from 'node:path';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { digest, assertValid, isValid, Refusal } from '@datacube/contracts-ts';
import type { FileCreateRequest, FileSaveRequest, WorkspaceAsset, WorkspaceFile, WorkspaceFileVersion, WorkspaceFileVersionPage, WorkspaceFileVersionSummary } from '@datacube/contracts-ts';
import type { CatalogService } from './index.ts';
import { Denied, hidden, unwrap } from './outcome.ts';
import { beginIdempotent, finishIdempotent } from './idempotency.ts';
import { lockWorkspace } from './workspace.ts';

export const fileLanguage = (name: string): string => ({ '.py': 'python', '.sql': 'sql', '.scala': 'scala', '.r': 'r', '.md': 'markdown', '.rmd': 'markdown', '.html': 'html', '.json': 'json', '.js': 'javascript', '.ts': 'typescript' }[extname(name).toLowerCase()] ?? 'text');
const checkText = (text: string) => { if (text.includes('\0') || Buffer.byteLength(text) > 1048576) throw new Refusal(400, 'invalid_schema', [{ field: 'content', reason: 'invalid' }]); };
type Context = { requestId: string };
type VersionRow = { revision: number; created_at: Date; created_by: string };
const summary = (row: VersionRow): WorkspaceFileVersionSummary => ({
  revision: row.revision, createdAt: row.created_at.toISOString(), createdBy: row.created_by,
});
export function createFilesService(catalog: CatalogService) {
  const args = (s: TenantSession, i: ResolvedIdentity, id: string) => [s.tenantId, i.principal.workspaceId, id];
  const document = (asset: WorkspaceAsset, content: string) => assertValid<WorkspaceFile>('WorkspaceFile', { ref: asset.ref, asset, name: asset.name, content, language: fileLanguage(asset.name), sizeBytes: Buffer.byteLength(content), revision: asset.revision });
  // History and comments require the same authorized and audited reading of the current file at each request.
  async function readable(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) {
    const asset = await catalog.getAsset(s, i, id, ctx);
    return asset instanceof Denied || asset.kind !== 'file' ? hidden() : asset;
  }
  // POST /v1/assets also admits file metadata without any text writing.
  async function hasContent(s: TenantSession, i: ResolvedIdentity, asset: WorkspaceAsset) {
    const found = await s.query(`SELECT 1 FROM fundacao.file_versions
      WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND revision <= $4 LIMIT 1`,
      [...args(s, i, asset.ref.id), asset.revision]);
    return Boolean(found.rowCount);
  }
  async function get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context): Promise<WorkspaceFile | Denied> {
    const asset = await readable(s, i, id, ctx);
    if (asset instanceof Denied) return asset;
    const row = (await s.query<{ content: string }>('SELECT content FROM fundacao.file_versions WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND revision <= $4 ORDER BY revision DESC LIMIT 1', [...args(s, i, id), asset.revision])).rows[0];
    return row ? document(asset, row.content) : hidden();
  }
  const insert = (s: TenantSession, i: ResolvedIdentity, asset: WorkspaceAsset, content: string) => s.query('INSERT INTO fundacao.file_versions(tenant_id,workspace_id,asset_id,revision,content,created_by) VALUES($1,$2,$3,$4,$5,$6)', [...args(s, i, asset.ref.id), asset.revision, content, i.principal.subjectId]);
  return {
    get,
    async commentRevision(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context, lock = false): Promise<number | Denied> {
      // The creation of the conversation confers the review under the same lock of saving, moving or renaming.
      if (lock) await lockWorkspace(s, i.principal.workspaceId);
      const asset = await readable(s, i, id, ctx);
      if (asset instanceof Denied) return asset;
      return await hasContent(s, i, asset) ? asset.revision : hidden();
    },
    async versions(s: TenantSession, i: ResolvedIdentity, id: string, before: number | undefined, limit: number, ctx: Context): Promise<WorkspaceFileVersionPage | Denied> {
      const asset = await readable(s, i, id, ctx);
      if (asset instanceof Denied) return asset;
      // Metadata changes can skip revisions. The next page follows the last saved displayed.
      const through = before === undefined ? asset.revision : Math.min(asset.revision, before - 1);
      const { rows } = await s.query<VersionRow>(`SELECT revision, created_at, created_by FROM fundacao.file_versions
        WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND revision <= $4
        ORDER BY revision DESC LIMIT $5`, [...args(s, i, id), through, limit + 1]);
      if (!rows.length && (through === asset.revision || !(await hasContent(s, i, asset)))) return hidden();
      const items = rows.slice(0, limit).map(summary);
      return assertValid<WorkspaceFileVersionPage>('WorkspaceFileVersionPage', {
        items, nextBefore: rows.length > limit ? items[limit - 1]!.revision : null,
      });
    },
    async version(s: TenantSession, i: ResolvedIdentity, id: string, revision: number, ctx: Context): Promise<WorkspaceFileVersion | Denied> {
      const asset = await readable(s, i, id, ctx);
      if (asset instanceof Denied || revision > asset.revision) return hidden();
      const { rows: [row] } = await s.query<VersionRow & { content: string }>(`SELECT revision, created_at, created_by, content
        FROM fundacao.file_versions WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 AND revision=$4`,
        [...args(s, i, id), revision]);
      return row ? assertValid<WorkspaceFileVersion>('WorkspaceFileVersion', { ...summary(row), content: row.content }) : hidden();
    },
    async create(s: TenantSession, i: ResolvedIdentity, input: unknown, key: string, ctx: Context): Promise<WorkspaceFile | Denied> {
      if (!isValid('FileCreateRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as FileCreateRequest, content = body.content ?? ''; checkText(content);
      const hash=digest({ws:i.principal.workspaceId,body}),operation='files.create';
      const receipt=await beginIdempotent<WorkspaceFile>(s,i.principal.subjectId,operation,key,hash);
      if(receipt.replay)return get(s,i,receipt.replay.ref.id,ctx);
      const asset = await catalog.createAsset(s, i, { name: body.name, kind: 'file', classification: 'internal', parent: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'folder', id: body.parentId, version: 'current' } }, key, ctx);
      if (asset instanceof Denied) return asset;
      // createAsset provides the receipt; does not duplicate the version when repeating the request.
      if (!(await s.query('SELECT 1 FROM fundacao.file_versions WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3', args(s, i, asset.ref.id))).rowCount) await insert(s, i, asset, content);
      const result=unwrap(await get(s,i,asset.ref.id,ctx));
      await finishIdempotent(s,i.principal.subjectId,operation,key,hash,result);
      return result;
    },
    async save(s: TenantSession, i: ResolvedIdentity, id: string, input: unknown, expected: number, ctx: Context): Promise<WorkspaceFile | Denied> {
      if (!isValid('FileSaveRequest', input)) throw new Refusal(400, 'invalid_schema');
      const body = input as FileSaveRequest; checkText(body.content);
      await lockWorkspace(s, i.principal.workspaceId);
      const current = await get(s, i, id, ctx); if (current instanceof Denied) return current;
      if (current.revision !== expected) throw new Refusal(412, 'revision_conflict');
      const asset = unwrap(await catalog.updateAsset(s, i, id, { name: current.name }, expected, ctx));
      await insert(s, i, asset, body.content);
      return document(asset, body.content);
    },
  };
}
