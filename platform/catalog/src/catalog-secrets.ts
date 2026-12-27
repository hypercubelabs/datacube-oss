// Catalog Secrets (DAT-248, CAT-02): object of a schema (catalogo.schema.nome), with owner and permission. The value goes to the Datacube
// (fundacao.secrets) safe and only the reference returns; the text never comes in response, idempotence, log or audit. Create asks written in schema;
// read asks for reading of schema and secret (owner or admin of metastore). Rename schema takes the secrets; delete schema requires force and revoke.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { CatalogSecret, CatalogSecretPage, CatalogSecretRequest, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit, publishPolicy } from '@datacube/policy';
import type { CredentialVault } from './external-data.ts';
import { isMetastoreAdmin } from './governed-tags.ts';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';
import { lockNamespace } from './namespace-lock.ts';
import { lockWorkspace } from './workspace.ts';
import { Denied, hidden } from './outcome.ts';
import type { CatalogContext, NamespaceDependent } from './runtime.ts';

type SchemaAccess = (s: TenantSession, i: ResolvedIdentity, catalog: string, schema: string, operation: string, ctx: CatalogContext) => Promise<{ ref: { workspaceId: string; id: string }; generation: string } | Denied>;
export interface CatalogSecretsOptions {
  catalog: { schemaAccess: SchemaAccess; registerNamespaceDependent(name: string, port: NamespaceDependent): void };
  policy: { versionKey: Uint8Array };
  vault?: CredentialVault | undefined;
}
interface Row { secret_id: string; catalog_name: string; schema_name: string; namespace_generation: string; name: string; secret_ref: SecretRef; comment: string | null; owner_subject_id: string; created_by: string; revision: number; created_at: Date; updated_at: Date }

export const catalogSecretId = (id: string) => `catalog-secret-${id}`;
const NAME = /^[a-z0-9][a-z0-9_]{0,62}$/;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const view = (s: TenantSession, w: string, r: Row): CatalogSecret => assertValid<CatalogSecret>('CatalogSecret', {
  ref: { tenantId: s.tenantId, workspaceId: w, kind: 'catalog-secret', id: r.secret_id, version: String(r.revision) }, catalog: r.catalog_name, schema: r.schema_name, name: r.name,
  fullName: `${r.catalog_name}.${r.schema_name}.${r.name}`, value: r.secret_ref, comment: r.comment, ownerSubjectId: r.owner_subject_id, createdBy: r.created_by,
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision,
});
const encodeCursor = (name: string) => Buffer.from(name, 'utf8').toString('base64url');
function decodeCursor(cursor: string | undefined) {
  if (cursor === undefined) return null;
  const name = /^[A-Za-z0-9_-]{1,2048}$/.test(cursor) ? Buffer.from(cursor, 'base64url').toString('utf8') : '';
  if (!NAME.test(name)) throw new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
  return name;
}
function expectedRevision(header: unknown): number {
  const match = typeof header === 'string' ? /^"([1-9][0-9]{0,9})"$/.exec(header) : null;
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: header === undefined ? 'required' : 'invalid' }]);
  return Number(match[1]);
}

export function createCatalogSecretsService(options: CatalogSecretsOptions) {
  const ws = (i: ResolvedIdentity) => i.principal.workspaceId;
  async function audit(s: TenantSession, i: ResolvedIdentity, operation: string, id: string, ctx: CatalogContext, payload: Record<string, unknown>) {
    await record(s, { principal: i.principal, operation, resource: { kind: 'catalog-secret', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws(i), options.policy.versionKey), requestId: ctx.requestId, payload });
  }
  async function allowed(s: TenantSession, i: ResolvedIdentity, id: string, operation: 'read' | 'manage', ctx: CatalogContext) {
    if (await isMetastoreAdmin(s, i)) return true;
    return (await decideAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws(i), kind: 'catalog-secret', id, version: '1' }, operation, purpose: i.principal.purpose }, ctx, options.policy)).decision.allow;
  }
  /** The schema of the secret, read now: disappear if the person does not read the schema or if the schema of the same name is another (different generation). */
  async function schemaOf(s: TenantSession, i: ResolvedIdentity, catalog: string, schema: string, operation: string, ctx: CatalogContext, generation?: string) {
    const value = await options.catalog.schemaAccess(s, i, catalog, schema, operation, ctx);
    if (value instanceof Denied || value.ref.workspaceId !== ws(i) || (generation !== undefined && value.generation !== generation)) return null;
    return value;
  }
  async function row(s: TenantSession, i: ResolvedIdentity, id: string, lock = false) {
    if (!ID.test(id)) return null;
    return (await s.query<Row>(`SELECT * FROM dados.catalog_secrets WHERE tenant_id=$1 AND workspace_id=$2 AND secret_id=$3 AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, ws(i), id])).rows[0] ?? null;
  }
  async function readable(s: TenantSession, i: ResolvedIdentity, r: Row | null, ctx: CatalogContext) {
    return !!r && !!(await schemaOf(s, i, r.catalog_name, r.schema_name, 'read', ctx, r.namespace_generation)) && await allowed(s, i, r.secret_id, 'read', ctx);
  }
  async function revokeAll(s: TenantSession, i: ResolvedIdentity, rows: Row[], ctx: CatalogContext & { namespacePolicyVersion?: string }) {
    for (const r of rows) {
      await s.query('UPDATE dados.catalog_secrets SET deleted_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND secret_id=$3', [s.tenantId, ws(i), r.secret_id]);
      if (options.vault) await options.vault.revoke(s, { actor: i.principal, requestId: ctx.requestId }, ws(i), r.secret_ref);
    }
  }

  options.catalog.registerNamespaceDependent('catalog-secrets', {
    async afterRename(s, i, scope, _next, ctx) {
      const w = ctx.catalogScope?.storageWorkspaceId ?? i.principal.workspaceId;
      // The generation of schema links the secret to the renamed schema (and not to another who will have the old name).
      await s.query(`UPDATE dados.catalog_secrets m SET catalog_name=d.catalog_name,schema_name=d.schema_name,revision=m.revision+1,updated_at=clock_timestamp()
        FROM dados.schemas d WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.deleted_at IS NULL AND d.tenant_id=m.tenant_id AND d.workspace_id=m.workspace_id AND d.namespace_generation::text=m.namespace_generation
          AND (m.catalog_name<>d.catalog_name OR m.schema_name<>d.schema_name) AND m.catalog_name=$3 AND ($4::text IS NULL OR m.schema_name=$4)`, [s.tenantId, w, scope.catalog, scope.schema ?? null]);
      // Renamed catalog: schemas maintain generation, so the same link solves; nothing else to do.
    },
    async beforeDelete(s, i, scope, force, ctx) {
      const w = ctx.catalogScope?.storageWorkspaceId ?? i.principal.workspaceId;
      const rows = (await s.query<Row>('SELECT * FROM dados.catalog_secrets WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND ($4::text IS NULL OR schema_name=$4) AND deleted_at IS NULL ORDER BY secret_id FOR UPDATE', [s.tenantId, w, scope.catalog, scope.schema ?? null])).rows;
      if (rows.length && !force) throw new Refusal(409, 'revision_conflict', [{ field: 'force', reason: 'required' }]);
      for (const r of rows) {
        await s.query('UPDATE dados.catalog_secrets SET deleted_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND secret_id=$3', [s.tenantId, w, r.secret_id]);
        if (options.vault) await options.vault.revoke(s, { actor: i.principal, requestId: ctx.requestId }, w, r.secret_ref);
        await record(s, { principal: i.principal, operation: 'catalog-secret.namespace_retire', resource: { kind: 'catalog-secret', id: r.secret_id }, decision: 'allowed', policyVersion: ctx.namespacePolicyVersion, requestId: ctx.requestId, payload: { scope } });
      }
    },
  });

  return {
    async list(s: TenantSession, i: ResolvedIdentity, query: { catalog?: string; schema?: string; limit?: number; cursor?: string }, ctx: CatalogContext): Promise<CatalogSecretPage> {
      const limit = query.limit ?? 100;
      if (!NAME.test(query.catalog ?? '') || !NAME.test(query.schema ?? '') || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new Refusal(400, 'invalid_schema', [{ field: 'schema', reason: 'invalid' }]);
      const schema = await schemaOf(s, i, query.catalog!, query.schema!, 'read', ctx), after = decodeCursor(query.cursor);
      if (!schema) return { items: [], nextCursor: null };
      const rows = (await s.query<Row>(`SELECT * FROM dados.catalog_secrets WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND namespace_generation=$5 AND deleted_at IS NULL${after === null ? '' : ' AND name>$6'} ORDER BY name LIMIT 10001`, after === null ? [s.tenantId, ws(i), query.catalog, query.schema, schema.generation] : [s.tenantId, ws(i), query.catalog, query.schema, schema.generation, after])).rows;
      const items: CatalogSecret[] = [];
      let more = false;
      for (const r of rows) {
        if (!(await allowed(s, i, r.secret_id, 'read', ctx))) continue;
        if (items.length === limit) { more = true; break; }
        items.push(view(s, ws(i), r));
      }
      return assertValid<CatalogSecretPage>('CatalogSecretPage', { items, nextCursor: more ? encodeCursor(items.at(-1)!.name) : null });
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: CatalogContext): Promise<CatalogSecret | Denied> {
      const r = await row(s, i, id);
      return r && await readable(s, i, r, ctx) ? view(s, ws(i), r) : hidden();
    },
    async create(s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: CatalogContext): Promise<CatalogSecret | Denied> {
      assertIdempotencyKey(key);
      if (!isValid('CatalogSecretRequest', body)) throw new Refusal(400, 'invalid_schema');
      const input = body as CatalogSecretRequest, w = ws(i);
      if (!options.vault?.isOpen) throw new Refusal(503, 'dependency_unavailable');
      await lockNamespace(s, w); await lockWorkspace(s, w);
      // Those who do not read schema receive 404; those who read but do not write, 403.
      const read = await schemaOf(s, i, input.catalog, input.schema, 'read', ctx);
      if (!read) return hidden();
      const write = await schemaOf(s, i, input.catalog, input.schema, 'write', ctx, read.generation);
      if (!write) return new Denied(403, 'forbidden');
      const d = digest({ workspaceId: w, body: { ...input, value: digest(input.value) } }), op = 'catalog-secret.create', started = await beginIdempotent<CatalogSecret>(s, i.principal.subjectId, op, key, d);
      if (started.replay) { const again = await row(s, i, started.replay.ref.id); return again ? view(s, w, again) : hidden(); }
      if ((await s.query('SELECT 1 FROM dados.catalog_secrets WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND name=$5 AND deleted_at IS NULL', [s.tenantId, w, input.catalog, input.schema, input.name])).rowCount)
        throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]);
      const id = randomUUID(), ref = await options.vault.put(s, { actor: i.principal, requestId: ctx.requestId }, { workspaceId: w, id: catalogSecretId(id), revision: '1', value: input.value });
      await s.query(`INSERT INTO dados.catalog_secrets(tenant_id,workspace_id,secret_id,catalog_name,schema_name,namespace_generation,name,secret_ref,comment,owner_subject_id,owner_kind,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$10)`, [s.tenantId, w, id, input.catalog, input.schema, read.generation, input.name, JSON.stringify(ref), input.comment ?? null, i.principal.subjectId, i.principal.subjectKind]);
      await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `owner-catalog-secret-${id}`, workspaceId: w, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'catalog-secret', id }, operations: ['manage', 'read'] });
      await audit(s, i, op, id, ctx, { catalog: input.catalog, schema: input.schema, name: input.name });
      const result = view(s, w, (await row(s, i, id))!);
      await finishIdempotent(s, i.principal.subjectId, op, key, d, result);
      return result;
    },
    async remove(s: TenantSession, i: ResolvedIdentity, id: string, ifMatch: unknown, key: string, ctx: CatalogContext): Promise<null | Denied> {
      assertIdempotencyKey(key);
      const expected = expectedRevision(ifMatch), op = 'catalog-secret.delete', d = digest({ workspaceId: ws(i), id, expected });
      if ((await beginIdempotent(s, i.principal.subjectId, op, key, d)).replay) return null;
      await lockNamespace(s, ws(i));
      const r = await row(s, i, id, true);
      if (!r || !(await readable(s, i, r, ctx))) return hidden();
      if (!(await allowed(s, i, r.secret_id, 'manage', ctx))) return new Denied(403, 'forbidden');
      if (r.revision !== expected) throw new Refusal(409, 'revision_conflict');
      await revokeAll(s, i, [r], ctx);
      await audit(s, i, op, r.secret_id, ctx, { name: `${r.catalog_name}.${r.schema_name}.${r.name}` });
      await finishIdempotent(s, i.principal.subjectId, op, key, d, { deleted: true });
      return null;
    },
  };
}
export type CatalogSecretsService = ReturnType<typeof createCatalogSecretsService>;
