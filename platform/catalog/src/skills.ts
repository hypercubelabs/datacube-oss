// Skills no schema (DAT-248, R5F, contract approved in 11/11/2026): text folder (SKILL.md and support) stored in catalogo.schema.nome.
// Create asks CREATE VOLUME in schema; read asks USE CATALOG/USE SCHEMA and READ VOLUME in skill (owner, grant or admin of metastore); exchange
// content asks WRITE VOLUME along with READ VOLUME; comment, delete and grant request owner or MANAGE. The text never goes on track or receipt,
// and never grants permission: whoever reads the skill remains limited to what he can already. Rename the schema takes the skills; erasing the schema requires force.
import { createHash, randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { Skill, SkillFileContent, SkillFilesRequest, SkillPage, SkillRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit, publishPolicy } from '@datacube/policy';
import { isMetastoreAdmin } from './governed-tags.ts';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';
import { lockNamespace } from './namespace-lock.ts';
import { lockWorkspace } from './workspace.ts';
import { Denied, hidden } from './outcome.ts';
import type { CatalogContext, NamespaceDependent } from './runtime.ts';

type SchemaAccess = (s: TenantSession, i: ResolvedIdentity, catalog: string, schema: string, operation: string, ctx: CatalogContext) => Promise<{ ref: { workspaceId: string; id: string }; generation: string } | Denied>;
export interface SkillsOptions {
  catalog: { schemaAccess: SchemaAccess; registerNamespaceDependent(name: string, port: NamespaceDependent): void };
  policy: { versionKey: Uint8Array };
}
interface Row { skill_id: string; catalog_name: string; schema_name: string; namespace_generation: string; name: string; bundle_name: string; description: string; comment: string | null; owner_subject_id: string; created_by: string; revision: number; files_revision: number; created_at: Date; updated_at: Date }
interface FileRow { path: string; bytes: number; sha256: string; content?: string }

export const SKILL_LIMITS = { files: 50, bytes: 1024 * 1024 } as const;
const NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const CATALOG = /^[a-z0-9][a-z0-9_]{0,62}$/;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const invalid = (field: string, reason: 'invalid' | 'required' = 'invalid') => new Refusal(400, 'invalid_schema', [{ field, reason }]);

/** Read the YAML header of SKILL.md (name and description; accept quotes and block . or >). Refuse if one of the two is missing. */
export function parseSkillHeader(text: string): { name: string; description: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text.replace(/^﻿/, ''));
  if (!match) throw invalid('files');
  const lines = match[1]!.split(/\r?\n/), out: Record<string, string> = {};
  for (let n = 0; n < lines.length; n++) {
    const kv = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(lines[n]!);
    if (!kv) continue;
    let value = kv[2]!.trim();
    if (/^[|>][+-]?$/.test(value)) {
      const block: string[] = [];
      while (n + 1 < lines.length && /^\s+\S|^\s*$/.test(lines[n + 1]!)) block.push(lines[++n]!.trim());
      value = block.join(value.startsWith('|') ? '\n' : ' ').trim();
    } else if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    out[kv[1]!] = value;
  }
  const name = out.name?.trim(), description = out.description?.trim();
  if (!name || name.length > 128) throw invalid('files');
  if (!description || description.length > 1024) throw invalid('files');
  return { name, description };
}
function checkFiles(files: Array<{ path: string; content: string }>) {
  if (files.length < 1 || files.length > SKILL_LIMITS.files) throw invalid('files');
  const seen = new Set<string>();
  let total = 0;
  for (const f of files) {
    if (f.path.split('/').some(part => part === '' || part === '.' || part === '..') || seen.has(f.path)) throw invalid('files');
    seen.add(f.path);
    if (f.content.includes('\u0000')) throw invalid('files');
    total += Buffer.byteLength(f.content, 'utf8');
  }
  if (total > SKILL_LIMITS.bytes) throw invalid('files');
  const main = files.find(f => f.path === 'SKILL.md');
  if (!main) throw invalid('files');
  return parseSkillHeader(main.content);
}
const encodeCursor = (full: string) => Buffer.from(full, 'utf8').toString('base64url');
function decodeCursor(cursor: string | undefined): [string, string, string] | null {
  if (cursor === undefined) return null;
  const parts = /^[A-Za-z0-9_-]{1,2048}$/.test(cursor) ? Buffer.from(cursor, 'base64url').toString('utf8').split('\u0001') : [];
  if (parts.length !== 3 || !CATALOG.test(parts[0]!) || !CATALOG.test(parts[1]!) || !NAME.test(parts[2]!)) throw invalid('cursor');
  return parts as [string, string, string];
}
function expectedRevision(header: unknown): number {
  const match = typeof header === 'string' ? /^"([1-9][0-9]{0,9})"$/.exec(header) : null;
  if (!match) throw invalid('if-match', header === undefined ? 'required' : 'invalid');
  return Number(match[1]);
}

/** Owner port for permission composition (GET/PUT /v1/permissions/skill/{id}). */
export async function skillPermissionTarget(s: TenantSession, ws: string, id: string) {
  if (!ID.test(id)) return null;
  const r = (await s.query<Row & { owner_kind: 'human' | 'service' | 'group' }>('SELECT * FROM dados.skills WHERE tenant_id=$1 AND workspace_id=$2 AND skill_id=$3 AND deleted_at IS NULL', [s.tenantId, ws, id])).rows[0];
  return r ? { ownerSubjectId: r.owner_subject_id, ownerKind: r.owner_kind, resourceKind: 'skill', revision: String(r.revision), columns: [] as string[] } : null;
}

export function createSkillsService(options: SkillsOptions) {
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  async function audit(s: TenantSession, i: ResolvedIdentity, operation: string, id: string, ctx: CatalogContext, payload: Record<string, unknown>) {
    await record(s, { principal: i.principal, operation, resource: { kind: 'skill', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws(i), options.policy.versionKey), requestId: ctx.requestId, payload });
  }
  async function allowed(s: TenantSession, i: ResolvedIdentity, id: string, operation: 'read' | 'write' | 'delete' | 'grant', ctx: CatalogContext) {
    if (await isMetastoreAdmin(s, i)) return true;
    const { decision } = await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws(i), kind: 'skill', id, version: '1' }, operation, purpose: i.principal.purpose }, ctx, options.policy);
    return decision.allow && decision.rowFilterDigest === null;
  }
  /** The schema of the skill, read now: missing if the person does not read the schema or if the schema of the same name is another (different generation). */
  async function schemaOf(s: TenantSession, i: ResolvedIdentity, catalog: string, schema: string, operation: string, ctx: CatalogContext, generation?: string) {
    const value = await options.catalog.schemaAccess(s, i, catalog, schema, operation, ctx);
    if (value instanceof Denied || value.ref.workspaceId !== ws(i) || (generation !== undefined && value.generation !== generation)) return null;
    return value;
  }
  async function row(s: TenantSession, i: ResolvedIdentity, id: string, lock = false) {
    if (!ID.test(id)) return null;
    return (await s.query<Row>(`SELECT * FROM dados.skills WHERE tenant_id=$1 AND workspace_id=$2 AND skill_id=$3 AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws(i), id])).rows[0] ?? null;
  }
  async function readable(s: TenantSession, i: ResolvedIdentity, r: Row | null, ctx: CatalogContext) {
    return !!r && !!(await schemaOf(s, i, r.catalog_name, r.schema_name, 'read', ctx, r.namespace_generation)) && await allowed(s, i, r.skill_id, 'read', ctx);
  }
  const filesOf = async (s: TenantSession, i: ResolvedIdentity, r: Row) => (await s.query<FileRow>('SELECT path,bytes,sha256 FROM dados.skill_files WHERE tenant_id=$1 AND workspace_id=$2 AND skill_id=$3 AND revision=$4 ORDER BY path COLLATE "C"', [s.tenantId, ws(i), r.skill_id, r.files_revision])).rows;
  async function view(s: TenantSession, i: ResolvedIdentity, r: Row, ctx: CatalogContext): Promise<Skill> {
    const canWrite = await allowed(s, i, r.skill_id, 'write', ctx), canManage = await allowed(s, i, r.skill_id, 'grant', ctx) && await allowed(s, i, r.skill_id, 'delete', ctx);
    return assertValid<Skill>('Skill', {
      ref: { tenantId: s.tenantId, workspaceId: ws(i), kind: 'skill', id: r.skill_id, version: String(r.revision) }, catalog: r.catalog_name, schema: r.schema_name, name: r.name,
      fullName: `${r.catalog_name}.${r.schema_name}.${r.name}`, bundleName: r.bundle_name, description: r.description, comment: r.comment, ownerSubjectId: r.owner_subject_id, createdBy: r.created_by,
      createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision, files: (await filesOf(s, i, r)).map(f => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 })), canWrite, canManage,
    });
  }
  async function writeFiles(s: TenantSession, i: ResolvedIdentity, id: string, revision: number, files: Array<{ path: string; content: string }>) {
    for (const f of files) await s.query('INSERT INTO dados.skill_files(tenant_id,workspace_id,skill_id,revision,path,content,bytes,sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [s.tenantId, ws(i), id, revision, f.path, f.content, Buffer.byteLength(f.content, 'utf8'), sha(f.content)]);
  }
  async function retire(s: TenantSession, w: string, ids: string[]) {
    if (!ids.length) return;
    await s.query('DELETE FROM dados.skill_files WHERE tenant_id=$1 AND workspace_id=$2 AND skill_id=ANY($3::text[])', [s.tenantId, w, ids]);
    await s.query('UPDATE dados.skills SET deleted_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND skill_id=ANY($3::text[])', [s.tenantId, w, ids]);
  }

  options.catalog.registerNamespaceDependent('skills', {
    async afterRename(s, i, scope, _next, ctx) {
      const w = ctx.catalogScope?.storageWorkspaceId ?? i.principal.workspaceId;
      await s.query(`UPDATE dados.skills m SET catalog_name=d.catalog_name,schema_name=d.schema_name,revision=m.revision+1,updated_at=clock_timestamp()
        FROM dados.schemas d WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.deleted_at IS NULL AND d.tenant_id=m.tenant_id AND d.workspace_id=m.workspace_id AND d.namespace_generation::text=m.namespace_generation
          AND (m.catalog_name<>d.catalog_name OR m.schema_name<>d.schema_name) AND m.catalog_name=$3 AND ($4::text IS NULL OR m.schema_name=$4)`, [s.tenantId, w, scope.catalog, scope.schema ?? null]);
    },
    async beforeDelete(s, i, scope, force, ctx) {
      const w = ctx.catalogScope?.storageWorkspaceId ?? i.principal.workspaceId;
      const rows = (await s.query<Row>('SELECT * FROM dados.skills WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) AND deleted_at IS NULL ORDER BY skill_id FOR UPDATE', [s.tenantId, w, scope.catalog, scope.schema ?? null])).rows;
      if (rows.length && !force) throw new Refusal(409, 'revision_conflict', [{ field: 'force', reason: 'required' }]);
      await retire(s, w, rows.map(r => r.skill_id));
      for (const r of rows) await record(s, { principal: i.principal, operation: 'skill.namespace_retire', resource: { kind: 'skill', id: r.skill_id }, decision: 'allowed', policyVersion: ctx.namespacePolicyVersion, requestId: ctx.requestId, payload: { scope } });
    },
  });

  return {
    async list(s: TenantSession, i: ResolvedIdentity, query: { catalog?: string; schema?: string; q?: string; owner?: string; limit?: number; cursor?: string }, ctx: CatalogContext): Promise<SkillPage> {
      const limit = query.limit ?? 100;
      if ((query.catalog !== undefined && !CATALOG.test(query.catalog)) || (query.schema !== undefined && (query.catalog === undefined || !CATALOG.test(query.schema))) || !Number.isInteger(limit) || limit < 1 || limit > 200 || (query.owner !== undefined && query.owner !== 'me')) throw invalid('query');
      const after = decodeCursor(query.cursor), q = query.q?.trim().toLowerCase() ?? null;
      const rows = (await s.query<Row>(`SELECT * FROM dados.skills WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND ($3::text IS NULL OR catalog_name=$3) AND ($4::text IS NULL OR schema_name=$4)
        AND ($5::text IS NULL OR owner_subject_id=$5) AND ($6::text IS NULL OR strpos(lower(name||' '||description),$6)>0)
        AND ($7::text IS NULL OR (catalog_name,schema_name,name)>($7,$8,$9)) ORDER BY catalog_name,schema_name,name LIMIT 5001`,
      [s.tenantId, ws(i), query.catalog ?? null, query.schema ?? null, query.owner === 'me' ? i.principal.subjectId : null, q, after?.[0] ?? null, after?.[1] ?? null, after?.[2] ?? null])).rows;
      const schemaOk = new Map<string, boolean>(), items: Skill[] = [];
      let more = false;
      for (const r of rows) {
        const key = `${r.catalog_name}.${r.schema_name}.${r.namespace_generation}`;
        if (!schemaOk.has(key)) schemaOk.set(key, !!(await schemaOf(s, i, r.catalog_name, r.schema_name, 'read', ctx, r.namespace_generation)));
        if (!schemaOk.get(key) || !(await allowed(s, i, r.skill_id, 'read', ctx))) continue;
        if (items.length === limit) { more = true; break; }
        items.push(await view(s, i, r, ctx));
      }
      const last = items.at(-1);
      return assertValid<SkillPage>('SkillPage', { items, nextCursor: more && last ? encodeCursor([last.catalog, last.schema, last.name].join('\u0001')) : null });
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: CatalogContext): Promise<Skill | Denied> {
      const r = await row(s, i, id);
      return r && await readable(s, i, r, ctx) ? view(s, i, r, ctx) : hidden();
    },
    async readFile(s: TenantSession, i: ResolvedIdentity, id: string, path: string, ctx: CatalogContext): Promise<SkillFileContent | Denied> {
      const r = await row(s, i, id);
      if (!r || !(await readable(s, i, r, ctx))) return hidden();
      const f = (await s.query<FileRow>('SELECT path,content,bytes,sha256 FROM dados.skill_files WHERE tenant_id=$1 AND workspace_id=$2 AND skill_id=$3 AND revision=$4 AND path=$5', [s.tenantId, ws(i), id, r.files_revision, path])).rows[0];
      if (!f) return hidden();
      await audit(s, i, 'skill.read_file', id, ctx, { path, revision: r.revision });
      return assertValid<SkillFileContent>('SkillFileContent', { path: f.path, content: f.content!, bytes: f.bytes, sha256: f.sha256 });
    },
    async create(s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: CatalogContext): Promise<Skill | Denied> {
      assertIdempotencyKey(key);
      if (!isValid('SkillRequest', body)) throw new Refusal(400, 'invalid_schema');
      const input = body as SkillRequest, w = ws(i), header = checkFiles(input.files);
      await lockNamespace(s, w); await lockWorkspace(s, w);
      // Those who do not read schema receive 404; those who read but cannot create volume in it, 403.
      const read = await schemaOf(s, i, input.catalog, input.schema, 'read', ctx);
      if (!read) return hidden();
      if (!(await schemaOf(s, i, input.catalog, input.schema, 'create_volume', ctx, read.generation))) return new Denied(403, 'forbidden');
      const d = digest({ workspaceId: w, body }), op = 'skill.create', started = await beginIdempotent<Skill>(s, i.principal.subjectId, op, key, d);
      if (started.replay) { const again = await row(s, i, started.replay.ref.id); return again ? view(s, i, again, ctx) : hidden(); }
      if ((await s.query('SELECT 1 FROM dados.skills WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND name=$5 AND deleted_at IS NULL', [s.tenantId, w, input.catalog, input.schema, input.name])).rowCount)
        throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]);
      const id = randomUUID();
      await s.query(`INSERT INTO dados.skills(tenant_id,workspace_id,skill_id,catalog_name,schema_name,namespace_generation,name,bundle_name,description,comment,owner_subject_id,owner_kind,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$11)`, [s.tenantId, w, id, input.catalog, input.schema, read.generation, input.name, header.name, header.description, input.comment ?? null, i.principal.subjectId, i.principal.subjectKind]);
      await writeFiles(s, i, id, 1, input.files);
      await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `owner-skill-${id}`, workspaceId: w, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'skill', id }, operations: ['read', 'write', 'delete', 'grant'] });
      await audit(s, i, op, id, ctx, { catalog: input.catalog, schema: input.schema, name: input.name, files: input.files.length });
      const result = await view(s, i, (await row(s, i, id))!, ctx);
      await finishIdempotent(s, i.principal.subjectId, op, key, d, result);
      return result;
    },
    async replaceFiles(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, ifMatch: unknown, key: string, ctx: CatalogContext): Promise<Skill | Denied> {
      assertIdempotencyKey(key);
      if (!isValid('SkillFilesRequest', body)) throw new Refusal(400, 'invalid_schema');
      const input = body as SkillFilesRequest, header = checkFiles(input.files), expected = expectedRevision(ifMatch), op = 'skill.replace_files', d = digest({ workspaceId: ws(i), id, expected, body });
      const started = await beginIdempotent<Skill>(s, i.principal.subjectId, op, key, d);
      if (started.replay) { const again = await row(s, i, id); return again && await readable(s, i, again, ctx) ? view(s, i, again, ctx) : hidden(); }
      await lockNamespace(s, ws(i));
      const r = await row(s, i, id, true);
      if (!r || !(await readable(s, i, r, ctx))) return hidden();
      if (!(await allowed(s, i, id, 'write', ctx))) return new Denied(403, 'forbidden');
      if (r.revision !== expected) throw new Refusal(409, 'revision_conflict');
      const next = r.revision + 1, nextFiles = r.files_revision + 1;
      await s.query('UPDATE dados.skills SET bundle_name=$4,description=$5,revision=$6,files_revision=$7,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND skill_id=$3', [s.tenantId, ws(i), id, header.name, header.description, next, nextFiles]);
      await writeFiles(s, i, id, nextFiles, input.files);
      await s.query('DELETE FROM dados.skill_files WHERE tenant_id=$1 AND workspace_id=$2 AND skill_id=$3 AND revision<$4', [s.tenantId, ws(i), id, nextFiles]);
      await audit(s, i, op, id, ctx, { name: `${r.catalog_name}.${r.schema_name}.${r.name}`, revision: next, files: input.files.length });
      const result = await view(s, i, (await row(s, i, id))!, ctx);
      await finishIdempotent(s, i.principal.subjectId, op, key, d, result);
      return result;
    },
    async setComment(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, ifMatch: unknown, key: string, ctx: CatalogContext): Promise<Skill | Denied> {
      assertIdempotencyKey(key);
      if (!isValid('SkillCommentRequest', body)) throw new Refusal(400, 'invalid_schema');
      const comment = (body as { comment: string | null }).comment, expected = expectedRevision(ifMatch), op = 'skill.comment', d = digest({ workspaceId: ws(i), id, expected, comment });
      const started = await beginIdempotent<Skill>(s, i.principal.subjectId, op, key, d);
      if (started.replay) { const again = await row(s, i, id); return again && await readable(s, i, again, ctx) ? view(s, i, again, ctx) : hidden(); }
      await lockNamespace(s, ws(i));
      const r = await row(s, i, id, true);
      if (!r || !(await readable(s, i, r, ctx))) return hidden();
      if (!(await allowed(s, i, id, 'grant', ctx)) || !(await allowed(s, i, id, 'delete', ctx))) return new Denied(403, 'forbidden');
      if (r.revision !== expected) throw new Refusal(409, 'revision_conflict');
      await s.query('UPDATE dados.skills SET comment=$4,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND skill_id=$3', [s.tenantId, ws(i), id, comment]);
      await audit(s, i, op, id, ctx, { name: `${r.catalog_name}.${r.schema_name}.${r.name}` });
      const result = await view(s, i, (await row(s, i, id))!, ctx);
      await finishIdempotent(s, i.principal.subjectId, op, key, d, result);
      return result;
    },
    async remove(s: TenantSession, i: ResolvedIdentity, id: string, ifMatch: unknown, key: string, ctx: CatalogContext): Promise<null | Denied> {
      assertIdempotencyKey(key);
      const expected = expectedRevision(ifMatch), op = 'skill.delete', d = digest({ workspaceId: ws(i), id, expected });
      if ((await beginIdempotent(s, i.principal.subjectId, op, key, d)).replay) return null;
      await lockNamespace(s, ws(i));
      const r = await row(s, i, id, true);
      if (!r || !(await readable(s, i, r, ctx))) return hidden();
      if (!(await allowed(s, i, id, 'delete', ctx))) return new Denied(403, 'forbidden');
      if (r.revision !== expected) throw new Refusal(409, 'revision_conflict');
      await retire(s, ws(i), [id]);
      await audit(s, i, op, id, ctx, { name: `${r.catalog_name}.${r.schema_name}.${r.name}` });
      await finishIdempotent(s, i.principal.subjectId, op, key, d, { deleted: true });
      return null;
    },
  };
}
export type SkillsService = ReturnType<typeof createSkillsService>;
