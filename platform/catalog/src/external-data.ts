// Catalog credentials and external locations (DAT-248: CAT-01, CAT-03, CAT-09). Metastore objects stored on the server, with owner and permission:
// create credentials is from the metastore admin; create external location is from admin or from who can use the credentials. The secret key of an
// access key credentials goes to the Datacube (fundacao.secrets) safe and only the reference returns; the text never comes into response, idempotence, log or audit.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { ExternalLineage, ExternalLineagePage, ExternalLineageRequest, ExternalLocation, ExternalLocationPage, ExternalLocationRequest, ExternalMetadata, ExternalMetadataPage, ExternalMetadataRequest, PolicyDecision, Principal, SecretRef, StorageCredential, StorageCredentialPage, StorageCredentialRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit, decideCatalogAndAudit, publishPolicy } from '@datacube/policy';
import { isMetastoreAdmin } from './governed-tags.ts';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from './idempotency.ts';
import { Denied, hidden } from './outcome.ts';
import { externalLocationInUse } from './external-paths.ts';
import { datasetOfTable, tableOfDataset } from './tables.ts';

/** Safe deposit box that keeps the secret key. It is the installation SecretsService; closed (no key) refuses with 503. */
export interface CredentialVault {
  readonly isOpen: boolean;
  put(session: TenantSession, ctx: { actor: Principal; requestId: string }, input: { workspaceId: string; id: string; revision: string; value: string }): Promise<SecretRef>;
  revoke(session: TenantSession, ctx: { actor: Principal; requestId: string }, workspaceId: string, ref: SecretRef): Promise<boolean>;
}
export interface ExternalDataOptions { policy: { versionKey: Uint8Array }; vault?: CredentialVault | undefined; now?: () => Date }
type Ctx = { requestId: string };
type Page = { limit?: number; cursor?: string };
interface CredentialRow { credential_id: string; name: string; purpose: 'storage' | 'service'; credential_type: 'aws_iam_role' | 'access_key'; role_arn: string | null; access_key_id: string | null; secret_ref: SecretRef | null; endpoint: string | null; region: string | null; path_style: boolean; comment: string | null; read_only: boolean; owner_subject_id: string; created_by: string; revision: number; created_at: Date; updated_at: Date; used_by?: number }
interface MetadataRow { metadata_id: string; name: string; system_type: ExternalMetadata['systemType']; entity_type: string; url: string | null; description: string | null; columns: string[]; owner_subject_id: string; created_by: string; revision: number; created_at: Date; updated_at: Date }
interface LineageRow { lineage_id: string; metadata_id: string; metadata_name: string; direction: 'upstream' | 'downstream'; target_kind: 'table' | 'external_metadata'; target_id: string; column_mappings: { source: string; target: string }[]; properties: Record<string, string>; created_by: string; created_at: Date }
/** External lineage connection already authorized to the reader, in the form that the lineage graph draws (GET /v1/lineage-graph). */
export interface ExternalLineageLink {
  metadata: { id: string; name: string; systemType: string; updatedAt: Date };
  direction: 'upstream' | 'downstream';
  target: { kind: 'table'; datasetId: string } | { kind: 'external_metadata'; id: string; name: string; systemType: string; updatedAt: Date };
}
interface LocationRow { location_id: string; name: string; url: string; credential_id: string; credential_name: string; comment: string | null; read_only: boolean; owner_subject_id: string; created_by: string; revision: number; created_at: Date; updated_at: Date }

export const storageCredentialSecretId = (credentialId: string) => `storage-credential-${credentialId}`;
const NAME = /^[a-z0-9][a-z0-9_]{0,62}$/;
const ref = (s: TenantSession, w: string, kind: string, id: string, revision: number) => ({ tenantId: s.tenantId, workspaceId: w, kind, id, version: String(revision) });
const credentialView = (s: TenantSession, w: string, r: CredentialRow): StorageCredential => assertValid<StorageCredential>('StorageCredential', {
  ref: ref(s, w, 'storage-credential', r.credential_id, r.revision), name: r.name, purpose: r.purpose, type: r.credential_type, roleArn: r.role_arn, accessKeyId: r.access_key_id,
  secretAccessKey: r.secret_ref, endpoint: r.endpoint, region: r.region, pathStyle: r.path_style, comment: r.comment, readOnly: r.read_only, ownerSubjectId: r.owner_subject_id, createdBy: r.created_by,
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision, usedBy: Number(r.used_by ?? 0),
});
const locationView = (s: TenantSession, w: string, r: LocationRow): ExternalLocation => assertValid<ExternalLocation>('ExternalLocation', {
  ref: ref(s, w, 'external-location', r.location_id, r.revision), name: r.name, url: r.url, credential: r.credential_name, comment: r.comment, readOnly: r.read_only,
  ownerSubjectId: r.owner_subject_id, createdBy: r.created_by, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision,
});
const metadataView = (s: TenantSession, w: string, r: MetadataRow): ExternalMetadata => assertValid<ExternalMetadata>('ExternalMetadata', {
  ref: ref(s, w, 'external-metadata', r.metadata_id, r.revision), name: r.name, systemType: r.system_type, entityType: r.entity_type, url: r.url, description: r.description,
  columns: r.columns, ownerSubjectId: r.owner_subject_id, createdBy: r.created_by, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), revision: r.revision,
});
const METADATA = 'SELECT m.* FROM dados.external_metadata m WHERE m.tenant_id=$1 AND m.workspace_id=$2 AND m.deleted_at IS NULL';
// Live links whose External methadata (and if the target is another External methadata, the target) still exists.
const LINEAGE = `SELECT l.lineage_id, l.metadata_id, m.name AS metadata_name, l.direction, l.target_kind, l.target_id, l.column_mappings, l.properties, l.created_by, l.created_at
  FROM dados.external_lineage l JOIN dados.external_metadata m ON m.tenant_id=l.tenant_id AND m.workspace_id=l.workspace_id AND m.metadata_id=l.metadata_id AND m.deleted_at IS NULL
  WHERE l.tenant_id=$1 AND l.workspace_id=$2 AND l.deleted_at IS NULL
    AND (l.target_kind<>'external_metadata' OR EXISTS(SELECT 1 FROM dados.external_metadata t WHERE t.tenant_id=l.tenant_id AND t.workspace_id=l.workspace_id AND t.metadata_id=l.target_id AND t.deleted_at IS NULL))`;
const MAX_LINEAGE = 1000;
const fullTableName = (n: { catalog: string; schema: string; table: string }) => `${n.catalog}.${n.schema}.${n.table}`;
const CREDENTIALS = `SELECT c.*, (SELECT count(*) FROM dados.external_locations l WHERE l.tenant_id=c.tenant_id AND l.workspace_id=c.workspace_id AND l.credential_id=c.credential_id AND l.deleted_at IS NULL)::int AS used_by
  FROM dados.storage_credentials c WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND c.deleted_at IS NULL`;
const LOCATIONS = `SELECT l.*, c.name AS credential_name FROM dados.external_locations l
  JOIN dados.storage_credentials c ON c.tenant_id=l.tenant_id AND c.workspace_id=l.workspace_id AND c.credential_id=l.credential_id
  WHERE l.tenant_id=$1 AND l.workspace_id=$2 AND l.deleted_at IS NULL`;
/** Refusal of body validation: points the field (details[].field) to the mark screen, without echoing the sent value. */
const NAME_RULE = /^[a-z0-9][a-z0-9_]{0,62}$/, ROLE_ARN_RULE = /^arn:aws:iam::[0-9]{12}:role\/[A-Za-z0-9+=,.@_/-]{1,512}$/, KEY_ID_RULE = /^[A-Za-z0-9/+=_.-]{3,128}$/;
const S3_ENDPOINT_RULE = /^https?:\/\/[a-z0-9][a-z0-9.-]{0,252}(:[0-9]{1,5})?\/?$/, S3_REGION_RULE = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const S3_URL_RULE = /^s3:\/\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](\/[^\s]{0,1000})?$/;
const fieldRefusal = (field: string, reason: 'required' | 'invalid' | 'conflict', message: string) => new Refusal(400, 'invalid_schema', [{ field, reason }], { message });
function bodyRefusal(kind: 'credential' | 'location', body: unknown): Refusal {
  const b = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const text = (v: unknown) => typeof v === 'string';
  if (!text(b.name) || !NAME_RULE.test(b.name as string)) return fieldRefusal('name', b.name === undefined ? 'required' : 'invalid', 'Use lowercase letters, digits and underscores, starting with a letter or digit (up to 63 characters).');
  if (kind === 'location') {
    if (!text(b.url) || !S3_URL_RULE.test(b.url as string)) return fieldRefusal('url', b.url === undefined ? 'required' : 'invalid', 'Use an s3:// URL, such as s3://bucket/path.');
    if (!text(b.credential) || !NAME_RULE.test(b.credential as string)) return fieldRefusal('credential', b.credential === undefined ? 'required' : 'invalid', 'Choose a storage credential.');
  } else {
    const type = b.type;
    if (b.purpose !== 'storage' && b.purpose !== 'service') return fieldRefusal('purpose', b.purpose === undefined ? 'required' : 'invalid', 'Choose storage or service.');
    if (type !== 'aws_iam_role' && type !== 'access_key') return fieldRefusal('type', type === undefined ? 'required' : 'invalid', 'Choose an IAM role or an access key.');
    if (type === 'aws_iam_role') {
      if (b.roleArn === undefined) return fieldRefusal('roleArn', 'required', 'Enter the IAM role ARN.');
      if (b.accessKeyId !== undefined) return fieldRefusal('accessKeyId', 'conflict', 'An IAM role does not use an access key.');
      if (b.secretAccessKey !== undefined) return fieldRefusal('secretAccessKey', 'conflict', 'An IAM role does not use an access key.');
    } else {
      if (b.roleArn !== undefined) return fieldRefusal('roleArn', 'conflict', 'An access key does not use an IAM role.');
      if (b.accessKeyId === undefined) return fieldRefusal('accessKeyId', 'required', 'Enter the access key ID.');
      if (b.secretAccessKey === undefined) return fieldRefusal('secretAccessKey', 'required', 'Enter the secret access key.');
    }
    if (b.roleArn !== undefined && (!text(b.roleArn) || !ROLE_ARN_RULE.test(b.roleArn as string))) return fieldRefusal('roleArn', 'invalid', 'Use an ARN such as arn:aws:iam::123456789012:role/name.');
    if (b.accessKeyId !== undefined && (!text(b.accessKeyId) || !KEY_ID_RULE.test(b.accessKeyId as string))) return fieldRefusal('accessKeyId', 'invalid', 'The access key ID has an invalid format.');
    if (b.secretAccessKey !== undefined && (!text(b.secretAccessKey) || (b.secretAccessKey as string).length < 1 || (b.secretAccessKey as string).length > 4096)) return fieldRefusal('secretAccessKey', 'invalid', 'The secret access key has an invalid format.');
    if (type === 'aws_iam_role') for (const f of ['endpoint', 'region', 'pathStyle']) if (b[f] !== undefined) return fieldRefusal(f, 'conflict', 'Endpoint, region and path style apply only to access keys.');
    if ((b.endpoint === undefined) !== (b.region === undefined)) return fieldRefusal(b.endpoint === undefined ? 'endpoint' : 'region', 'required', 'Endpoint and region go together.');
    if (b.endpoint !== undefined && (!text(b.endpoint) || (b.endpoint as string).length > 300 || !S3_ENDPOINT_RULE.test(b.endpoint as string))) return fieldRefusal('endpoint', 'invalid', 'Use an http(s) address without path.');
    if (b.region !== undefined && (!text(b.region) || !S3_REGION_RULE.test(b.region as string))) return fieldRefusal('region', 'invalid', 'The region has an invalid format.');
    if (b.pathStyle !== undefined && typeof b.pathStyle !== 'boolean') return fieldRefusal('pathStyle', 'invalid', 'Use true or false.');
  }
  if (b.readOnly !== undefined && typeof b.readOnly !== 'boolean') return fieldRefusal('readOnly', 'invalid', 'Use true or false.');
  if (b.comment !== undefined && b.comment !== null && (!text(b.comment) || (b.comment as string).length < 1 || (b.comment as string).length > 1024)) return fieldRefusal('comment', 'invalid', 'Use up to 1024 characters.');
  // Unknown key or error that no above rule maps: fixed field, never the name sent by the client.
  return fieldRefusal('body', 'invalid', 'The request body is not valid.');
}
/** List cursor: last name delivered, opaque to screen. */
const encodeCursor = (name: string) => Buffer.from(name, 'utf8').toString('base64url');
function decodeCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const name = /^[A-Za-z0-9_-]{1,2048}$/.test(cursor) ? Buffer.from(cursor, 'base64url').toString('utf8') : '';
  if (!NAME.test(name)) throw new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
  return name;
}
function pageLimit(limit: number | undefined) {
  const value = limit ?? 100;
  if (!Number.isInteger(value) || value < 1 || value > 200) throw new Refusal(400, 'invalid_schema', [{ field: 'limit', reason: 'invalid' }]);
  return value;
}
function expectedRevision(header: unknown): number {
  const match = typeof header === 'string' ? /^"([1-9][0-9]{0,9})"$/.exec(header) : null;
  if (!match) throw new Refusal(400, 'invalid_schema', [{ field: 'if-match', reason: header === undefined ? 'required' : 'invalid' }]);
  return Number(match[1]);
}
type Kind = 'storage-credential' | 'external-location' | 'external-metadata';
const uniqueViolation = (error: unknown) => (error as { code?: string })?.code === '23505';

/** DAT-264 (CAT-26): What the S3 function needs for the files of an external volume: live location, living credentials (with revision) and its server. */
export interface ExternalVolumeStorage { locationId: string; locationUrl: string; readOnly: boolean; credentialId: string; credentialRevision: number; accessKeyId: string | null; secretRef: SecretRef | null; endpoint: string | null; region: string | null; pathStyle: boolean }
export async function externalVolumeStorage(s: TenantSession, workspaceId: string, locationId: string): Promise<ExternalVolumeStorage | null> {
  const r = (await s.query<{ location_id: string; url: string; location_read_only: boolean; credential_id: string; revision: number; access_key_id: string | null; secret_ref: SecretRef | null; endpoint: string | null; region: string | null; path_style: boolean }>(
    `SELECT l.location_id, l.url, (l.read_only OR c.read_only) AS location_read_only, c.credential_id, c.revision, c.access_key_id, c.secret_ref, c.endpoint, c.region, c.path_style FROM dados.external_locations l
     JOIN dados.storage_credentials c ON c.tenant_id=l.tenant_id AND c.workspace_id=l.workspace_id AND c.credential_id=l.credential_id AND c.deleted_at IS NULL
     WHERE l.tenant_id=$1 AND l.workspace_id=$2 AND l.location_id=$3 AND l.deleted_at IS NULL`, [s.tenantId, workspaceId, locationId])).rows[0];
  return r ? { locationId: r.location_id, locationUrl: r.url, readOnly: r.location_read_only, credentialId: r.credential_id, credentialRevision: r.revision, accessKeyId: r.access_key_id, secretRef: r.secret_ref, endpoint: r.endpoint, region: r.region, pathStyle: r.path_style } : null;
}

export function createExternalDataService(options: ExternalDataOptions) {
  const now = options.now ?? (() => new Date());
  const lock = (s: TenantSession, w: string) => s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`external-data\n${s.tenantId}\n${w}`]);
  async function allowed(s: TenantSession, i: ResolvedIdentity, kind: Kind, id: string, operation: 'read' | 'manage' | 'use', ctx: Ctx) {
    if (await isMetastoreAdmin(s, i)) return true;
    const { decision } = await decideAndAudit(s, i, { resource: ref(s, i.principal.workspaceId, kind, id, 1), operation, purpose: i.principal.purpose }, ctx, options.policy);
    return decision.allow;
  }
  async function audit(s: TenantSession, i: ResolvedIdentity, operation: string, kind: string, id: string, ctx: Ctx, payload: Record<string, unknown>) {
    await record(s, { principal: i.principal, operation, resource: { kind, id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, options.policy.versionKey), requestId: ctx.requestId, payload });
  }
  async function credentialRow(s: TenantSession, w: string, name: string, forUpdate = false) {
    return (await s.query<CredentialRow>(`${CREDENTIALS} AND c.name=$3${forUpdate ? ' FOR UPDATE OF c' : ''}`, [s.tenantId, w, name])).rows[0] ?? null;
  }
  async function locationRow(s: TenantSession, w: string, name: string, forUpdate = false) {
    return (await s.query<LocationRow>(`${LOCATIONS} AND l.name=$3${forUpdate ? ' FOR UPDATE OF l' : ''}`, [s.tenantId, w, name])).rows[0] ?? null;
  }
  async function ownerPolicy(s: TenantSession, i: ResolvedIdentity, kind: Kind, id: string, ctx: Ctx) {
    await publishPolicy(s, { actor: i.principal, requestId: ctx.requestId }, { policyId: `owner-${kind}-${id}`, workspaceId: i.principal.workspaceId, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind, id }, operations: kind === 'external-metadata' ? ['manage', 'read'] : ['manage', 'read', 'use'] });
  }
  async function metadataRow(s: TenantSession, w: string, name: string, forUpdate = false) {
    return (await s.query<MetadataRow>(`${METADATA} AND m.name=$3${forUpdate ? ' FOR UPDATE OF m' : ''}`, [s.tenantId, w, name])).rows[0] ?? null;
  }
  async function datasetDecision(s: TenantSession, i: ResolvedIdentity, datasetId: string, operation: 'read' | 'write', ctx: Ctx): Promise<PolicyDecision | null> {
    const { decision } = await decideCatalogAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'dataset', id: datasetId, version: 'current' }, operation, purpose: i.principal.purpose }, ctx, options.policy);
    return decision.allow ? decision : null;
  }
  async function metadataById(s: TenantSession, w: string, id: string) {
    return (await s.query<MetadataRow>(`${METADATA} AND m.metadata_id=$3`, [s.tenantId, w, id])).rows[0] ?? null;
  }
  /** The connection as the person sees it: target that she does not read (or that is missing) returns null, and the connection stays out without counting. */
  async function lineageView(s: TenantSession, i: ResolvedIdentity, row: LineageRow, ctx: Ctx, readable: Map<string, boolean>): Promise<ExternalLineage | null> {
    const w = i.principal.workspaceId;
    let target: ExternalLineage['target'];
    if (row.target_kind === 'table') {
      const name = await tableOfDataset(s, w, row.target_id);
      if (!name || !(await datasetDecision(s, i, row.target_id, 'read', ctx))) return null;
      target = { kind: 'table', name: fullTableName(name) };
    } else {
      const other = await metadataById(s, w, row.target_id);
      if (!other) return null;
      if (!readable.has(other.metadata_id)) readable.set(other.metadata_id, await allowed(s, i, 'external-metadata', other.metadata_id, 'read', ctx));
      if (!readable.get(other.metadata_id)) return null;
      target = { kind: 'external_metadata', name: other.name };
    }
    return assertValid<ExternalLineage>('ExternalLineage', { id: row.lineage_id, externalMetadata: row.metadata_name, direction: row.direction, target, columnMappings: row.column_mappings, properties: row.properties, createdBy: row.created_by, createdAt: row.created_at.toISOString() });
  }
  async function visiblePage<R extends { name: string }, V>(s: TenantSession, i: ResolvedIdentity, sql: string, order: string, kind: Kind, idOf: (r: R) => string, view: (r: R) => V, query: Page, ctx: Ctx) {
    const w = i.principal.workspaceId, limit = pageLimit(query.limit), after = decodeCursor(query.cursor), admin = await isMetastoreAdmin(s, i);
    const rows = (await s.query<R>(`${sql}${after === null ? '' : ` AND ${order}.name>$3`} ORDER BY ${order}.name LIMIT 10001`, after === null ? [s.tenantId, w] : [s.tenantId, w, after])).rows;
    if (rows.length > 10000) throw new Refusal(422, 'quota_exceeded');
    const items: V[] = [];
    let last: string | null = null, more = false;
    for (const row of rows) {
      if (!admin && !(await allowed(s, i, kind, idOf(row), 'read', ctx))) continue;
      if (items.length === limit) { more = true; break; }
      items.push(view(row)); last = row.name;
    }
    return { items, nextCursor: more && last ? encodeCursor(last) : null };
  }

  return {
    async listCredentials(s: TenantSession, i: ResolvedIdentity, query: Page, ctx: Ctx): Promise<StorageCredentialPage> {
      return assertValid<StorageCredentialPage>('StorageCredentialPage', await visiblePage<CredentialRow, StorageCredential>(s, i, CREDENTIALS, 'c', 'storage-credential', r => r.credential_id, r => credentialView(s, i.principal.workspaceId, r), query, ctx));
    },
    async getCredential(s: TenantSession, i: ResolvedIdentity, name: string, ctx: Ctx): Promise<StorageCredential | Denied> {
      const row = NAME.test(name) ? await credentialRow(s, i.principal.workspaceId, name) : null;
      if (!row || !(await allowed(s, i, 'storage-credential', row.credential_id, 'read', ctx))) return hidden();
      return credentialView(s, i.principal.workspaceId, row);
    },
    async createCredential(s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: Ctx): Promise<StorageCredential | Denied> {
      assertIdempotencyKey(key);
      if (!isValid('StorageCredentialRequest', body)) throw bodyRefusal('credential', body);
      const input = body as StorageCredentialRequest, w = i.principal.workspaceId;
      if (!(await isMetastoreAdmin(s, i))) return new Denied(403, 'forbidden');
      const plaintext = input.type === 'access_key' ? input.secretAccessKey! : null;
      if (plaintext !== null && !options.vault?.isOpen) throw new Refusal(503, 'dependency_unavailable');
      // The digest of idempotence takes only the summary of the secret, never the text.
      const stored = { ...input, secretAccessKey: plaintext === null ? null : digest(plaintext) };
      const d = digest({ workspaceId: w, body: stored }), op = 'storage-credential.create', started = await beginIdempotent<StorageCredential>(s, i.principal.subjectId, op, key, d);
      if (started.replay) { const again = await credentialRow(s, w, started.replay.name); return again && again.credential_id === started.replay.ref.id ? credentialView(s, w, again) : hidden(); }
      await lock(s, w);
      if (await credentialRow(s, w, input.name)) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]);
      const id = randomUUID(), at = now();
      const secret = plaintext === null ? null : await options.vault!.put(s, { actor: i.principal, requestId: ctx.requestId }, { workspaceId: w, id: storageCredentialSecretId(id), revision: '1', value: plaintext });
      try {
        await s.query(`INSERT INTO dados.storage_credentials(tenant_id,workspace_id,credential_id,name,purpose,credential_type,role_arn,access_key_id,secret_ref,comment,read_only,owner_subject_id,owner_kind,created_by,created_at,updated_at,endpoint,region,path_style)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$12,$14,$14,$15,$16,$17)`,
        [s.tenantId, w, id, input.name, input.purpose, input.type, input.type === 'aws_iam_role' ? input.roleArn : null, input.type === 'access_key' ? input.accessKeyId : null, secret ? JSON.stringify(secret) : null, input.comment ?? null, input.readOnly ?? false, i.principal.subjectId, i.principal.subjectKind, at,
          input.endpoint ? input.endpoint.replace(/\/+$/, '') : null, input.region ?? null, input.pathStyle ?? false]);
      } catch (error) { if (uniqueViolation(error)) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]); throw error; }
      await ownerPolicy(s, i, 'storage-credential', id, ctx);
      await audit(s, i, op, 'storage-credential', id, ctx, { name: input.name, type: input.type, purpose: input.purpose, secretStored: secret !== null });
      const result = credentialView(s, w, (await credentialRow(s, w, input.name))!);
      await finishIdempotent(s, i.principal.subjectId, op, key, d, result);
      return result;
    },
    async deleteCredential(s: TenantSession, i: ResolvedIdentity, name: string, ifMatch: unknown, key: string, ctx: Ctx): Promise<null | Denied> {
      assertIdempotencyKey(key);
      const w = i.principal.workspaceId, expected = expectedRevision(ifMatch), op = 'storage-credential.delete', d = digest({ workspaceId: w, name, expected });
      const started = await beginIdempotent<{ deleted: true }>(s, i.principal.subjectId, op, key, d);
      if (started.replay) return null;
      await lock(s, w);
      const row = NAME.test(name) ? await credentialRow(s, w, name, true) : null;
      if (!row || !(await allowed(s, i, 'storage-credential', row.credential_id, 'read', ctx))) return hidden();
      if (!(await allowed(s, i, 'storage-credential', row.credential_id, 'manage', ctx))) return new Denied(403, 'forbidden');
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      if (Number(row.used_by) > 0) throw new Refusal(409, 'revision_conflict', [{ field: 'usedBy', reason: 'conflict' }]);
      await s.query('UPDATE dados.storage_credentials SET deleted_at=$4, updated_at=$4, revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND credential_id=$3', [s.tenantId, w, row.credential_id, now()]);
      if (row.secret_ref && options.vault) await options.vault.revoke(s, { actor: i.principal, requestId: ctx.requestId }, w, row.secret_ref);
      await audit(s, i, op, 'storage-credential', row.credential_id, ctx, { name, secretRevoked: row.secret_ref !== null });
      await finishIdempotent(s, i.principal.subjectId, op, key, d, { deleted: true });
      return null;
    },
    async listLocations(s: TenantSession, i: ResolvedIdentity, query: Page, ctx: Ctx): Promise<ExternalLocationPage> {
      return assertValid<ExternalLocationPage>('ExternalLocationPage', await visiblePage<LocationRow, ExternalLocation>(s, i, LOCATIONS, 'l', 'external-location', r => r.location_id, r => locationView(s, i.principal.workspaceId, r), query, ctx));
    },
    async getLocation(s: TenantSession, i: ResolvedIdentity, name: string, ctx: Ctx): Promise<ExternalLocation | Denied> {
      const row = NAME.test(name) ? await locationRow(s, i.principal.workspaceId, name) : null;
      if (!row || !(await allowed(s, i, 'external-location', row.location_id, 'read', ctx))) return hidden();
      return locationView(s, i.principal.workspaceId, row);
    },
    async createLocation(s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: Ctx): Promise<ExternalLocation | Denied> {
      assertIdempotencyKey(key);
      if (!isValid('ExternalLocationRequest', body)) throw bodyRefusal('location', body);
      const input = body as ExternalLocationRequest, w = i.principal.workspaceId;
      const d = digest({ workspaceId: w, body: input }), op = 'external-location.create', started = await beginIdempotent<ExternalLocation>(s, i.principal.subjectId, op, key, d);
      if (started.replay) { const again = await locationRow(s, w, started.replay.name); return again && again.location_id === started.replay.ref.id ? locationView(s, w, again) : hidden(); }
      await lock(s, w);
      // The credentials that the person does not see respond as nonexistent in the field of the form.
      const credential = await credentialRow(s, w, input.credential);
      if (!credential || !(await allowed(s, i, 'storage-credential', credential.credential_id, 'read', ctx))) throw fieldRefusal('credential', 'invalid', 'Choose an existing storage credential.');
      if (credential.purpose !== 'storage') throw fieldRefusal('credential', 'invalid', 'Choose an existing storage credential.');
      if (!(await allowed(s, i, 'storage-credential', credential.credential_id, 'use', ctx))) return new Denied(403, 'forbidden');
      const taken = (await s.query<{ field: string }>("SELECT CASE WHEN name=$3 THEN 'name' ELSE 'url' END AS field FROM dados.external_locations WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND (name=$3 OR url=$4) LIMIT 1", [s.tenantId, w, input.name, input.url])).rows[0];
      if (taken) throw new Refusal(409, 'revision_conflict', [{ field: taken.field, reason: 'conflict' }]);
      const id = randomUUID(), at = now();
      try {
        await s.query(`INSERT INTO dados.external_locations(tenant_id,workspace_id,location_id,name,url,credential_id,comment,read_only,owner_subject_id,owner_kind,created_by,created_at,updated_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$9,$11,$11)`,
        [s.tenantId, w, id, input.name, input.url, credential.credential_id, input.comment ?? null, input.readOnly ?? false, i.principal.subjectId, i.principal.subjectKind, at]);
      } catch (error) { if (uniqueViolation(error)) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]); throw error; }
      await ownerPolicy(s, i, 'external-location', id, ctx);
      await audit(s, i, op, 'external-location', id, ctx, { name: input.name, url: input.url, credential: credential.credential_id });
      const result = locationView(s, w, (await locationRow(s, w, input.name))!);
      await finishIdempotent(s, i.principal.subjectId, op, key, d, result);
      return result;
    },
    async deleteLocation(s: TenantSession, i: ResolvedIdentity, name: string, ifMatch: unknown, key: string, ctx: Ctx): Promise<null | Denied> {
      assertIdempotencyKey(key);
      const w = i.principal.workspaceId, expected = expectedRevision(ifMatch), op = 'external-location.delete', d = digest({ workspaceId: w, name, expected });
      const started = await beginIdempotent<{ deleted: true }>(s, i.principal.subjectId, op, key, d);
      if (started.replay) return null;
      await lock(s, w);
      const row = NAME.test(name) ? await locationRow(s, w, name, true) : null;
      if (!row || !(await allowed(s, i, 'external-location', row.location_id, 'read', ctx))) return hidden();
      if (!(await allowed(s, i, 'external-location', row.location_id, 'manage', ctx))) return new Denied(403, 'forbidden');
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      // CAT-19 and CAT-26: managed location of schema or external live volume still uses the location.
      if (await externalLocationInUse(s, w, row.location_id)) throw new Refusal(409, 'revision_conflict', [{ field: 'usedBy', reason: 'conflict' }]);
      await s.query('UPDATE dados.external_locations SET deleted_at=$4, updated_at=$4, revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND location_id=$3', [s.tenantId, w, row.location_id, now()]);
      await audit(s, i, op, 'external-location', row.location_id, ctx, { name });
      await finishIdempotent(s, i.principal.subjectId, op, key, d, { deleted: true });
      return null;
    },
    // External metadata (CAT-09): register is from the metastore admin; the owner reads and deletes; others read with read permission.
    async listExternalMetadata(s: TenantSession, i: ResolvedIdentity, query: Page, ctx: Ctx): Promise<ExternalMetadataPage> {
      return assertValid<ExternalMetadataPage>('ExternalMetadataPage', await visiblePage<MetadataRow, ExternalMetadata>(s, i, METADATA, 'm', 'external-metadata', r => r.metadata_id, r => metadataView(s, i.principal.workspaceId, r), query, ctx));
    },
    async getExternalMetadata(s: TenantSession, i: ResolvedIdentity, name: string, ctx: Ctx): Promise<ExternalMetadata | Denied> {
      const row = NAME.test(name) ? await metadataRow(s, i.principal.workspaceId, name) : null;
      if (!row || !(await allowed(s, i, 'external-metadata', row.metadata_id, 'read', ctx))) return hidden();
      return metadataView(s, i.principal.workspaceId, row);
    },
    async createExternalMetadata(s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: Ctx): Promise<ExternalMetadata | Denied> {
      assertIdempotencyKey(key);
      if (!isValid('ExternalMetadataRequest', body)) throw new Refusal(400, 'invalid_schema');
      const input = body as ExternalMetadataRequest, w = i.principal.workspaceId;
      if (!(await isMetastoreAdmin(s, i))) return new Denied(403, 'forbidden');
      const d = digest({ workspaceId: w, body: input }), op = 'external-metadata.create', started = await beginIdempotent<ExternalMetadata>(s, i.principal.subjectId, op, key, d);
      if (started.replay) { const again = await metadataRow(s, w, started.replay.name); return again && again.metadata_id === started.replay.ref.id ? metadataView(s, w, again) : hidden(); }
      await lock(s, w);
      if (await metadataRow(s, w, input.name)) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]);
      const id = randomUUID(), at = now();
      try {
        await s.query(`INSERT INTO dados.external_metadata(tenant_id,workspace_id,metadata_id,name,system_type,entity_type,url,description,columns,owner_subject_id,owner_kind,created_by,created_at,updated_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$10,$12,$12)`,
        [s.tenantId, w, id, input.name, input.systemType, input.entityType, input.url ?? null, input.description ?? null, JSON.stringify(input.columns ?? []), i.principal.subjectId, i.principal.subjectKind, at]);
      } catch (error) { if (uniqueViolation(error)) throw new Refusal(409, 'revision_conflict', [{ field: 'name', reason: 'conflict' }]); throw error; }
      await ownerPolicy(s, i, 'external-metadata', id, ctx);
      await audit(s, i, op, 'external-metadata', id, ctx, { name: input.name, systemType: input.systemType, entityType: input.entityType });
      const result = metadataView(s, w, (await metadataRow(s, w, input.name))!);
      await finishIdempotent(s, i.principal.subjectId, op, key, d, result);
      return result;
    },
    async deleteExternalMetadata(s: TenantSession, i: ResolvedIdentity, name: string, ifMatch: unknown, key: string, ctx: Ctx): Promise<null | Denied> {
      assertIdempotencyKey(key);
      const w = i.principal.workspaceId, expected = expectedRevision(ifMatch), op = 'external-metadata.delete', d = digest({ workspaceId: w, name, expected });
      const started = await beginIdempotent<{ deleted: true }>(s, i.principal.subjectId, op, key, d);
      if (started.replay) return null;
      await lock(s, w);
      const row = NAME.test(name) ? await metadataRow(s, w, name, true) : null;
      if (!row || !(await allowed(s, i, 'external-metadata', row.metadata_id, 'read', ctx))) return hidden();
      if (!(await allowed(s, i, 'external-metadata', row.metadata_id, 'manage', ctx))) return new Denied(403, 'forbidden');
      if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
      const at = now();
      await s.query('UPDATE dados.external_metadata SET deleted_at=$4, updated_at=$4, revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND metadata_id=$3', [s.tenantId, w, row.metadata_id, at]);
      // The lineage links of the record (his and those pointing at him) come out together: the graph never gets a loose end.
      await s.query("UPDATE dados.external_lineage SET deleted_at=$4, deleted_by=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND (metadata_id=$3 OR (target_kind='external_metadata' AND target_id=$3))", [s.tenantId, w, row.metadata_id, at, i.principal.subjectId]);
      await audit(s, i, op, 'external-metadata', row.metadata_id, ctx, { name });
      await finishIdempotent(s, i.principal.subjectId, op, key, d, { deleted: true });
      return null;
    },
    // External metadata lineage ("Create lineage relationship"): read request record reading; create and delete request management (MODIFY in reference).
    async listExternalLineage(s: TenantSession, i: ResolvedIdentity, name: string, ctx: Ctx): Promise<ExternalLineagePage | Denied> {
      const w = i.principal.workspaceId, row = NAME.test(name) ? await metadataRow(s, w, name) : null;
      if (!row || !(await allowed(s, i, 'external-metadata', row.metadata_id, 'read', ctx))) return hidden();
      const rows = (await s.query<LineageRow>(`${LINEAGE} AND l.metadata_id=$3 ORDER BY l.created_at, l.lineage_id LIMIT ${MAX_LINEAGE}`, [s.tenantId, w, row.metadata_id])).rows;
      const readable = new Map<string, boolean>([[row.metadata_id, true]]), items: ExternalLineage[] = [];
      for (const link of rows) { const view = await lineageView(s, i, link, ctx, readable); if (view) items.push(view); }
      return assertValid<ExternalLineagePage>('ExternalLineagePage', { items });
    },
    async createExternalLineage(s: TenantSession, i: ResolvedIdentity, name: string, body: unknown, key: string, ctx: Ctx): Promise<ExternalLineage | Denied> {
      assertIdempotencyKey(key);
      if (!isValid('ExternalLineageRequest', body)) throw new Refusal(400, 'invalid_schema');
      const input = body as ExternalLineageRequest, w = i.principal.workspaceId;
      const row = NAME.test(name) ? await metadataRow(s, w, name) : null;
      if (!row || !(await allowed(s, i, 'external-metadata', row.metadata_id, 'read', ctx))) return hidden();
      if (!(await allowed(s, i, 'external-metadata', row.metadata_id, 'manage', ctx))) return new Denied(403, 'forbidden');
      const d = digest({ workspaceId: w, metadata: row.metadata_id, body: input }), op = 'external-lineage.create', started = await beginIdempotent<ExternalLineage>(s, i.principal.subjectId, op, key, d);
      if (started.replay) {
        const again = (await s.query<LineageRow>(`${LINEAGE} AND l.lineage_id=$3`, [s.tenantId, w, started.replay.id])).rows[0];
        const view = again ? await lineageView(s, i, again, ctx, new Map([[row.metadata_id, true]])) : null;
        return view ?? hidden();
      }
      await lock(s, w);
      const invalidTarget = () => new Refusal(400, 'invalid_schema', [{ field: 'target', reason: 'invalid' }]);
      // The chosen object: the table by name (its dataset is recorded, and the link survives to rename) or another External metadata.
      // Anyone who does not read the target receives the same nonexistent target refusal in the form field.
      let targetId: string, targetColumns: string[] | null;
      if (input.target.kind === 'table') {
        const [catalog, schema, table] = input.target.name.split('.') as [string, string, string];
        const datasetId = await datasetOfTable(s, w, { catalog, schema, table });
        const read = datasetId ? await datasetDecision(s, i, datasetId, 'read', ctx) : null;
        if (!datasetId || !read) throw invalidTarget();
        // External metadata records in the table (the table is downstreamed from it): asks written in the table, as MODIFY in the reference; read the table asks SELECT.
        if (input.direction === 'downstream' && !(await datasetDecision(s, i, datasetId, 'write', ctx))) return new Denied(403, 'forbidden');
        const schemaColumns = (await s.query<{ schema_def: { columns: { name: string }[] } }>('SELECT schema_def FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 ORDER BY version_no DESC LIMIT 1', [s.tenantId, w, datasetId])).rows[0]?.schema_def.columns.map(c => c.name) ?? [];
        const permitted = new Set(read.allowedColumns);
        targetId = datasetId; targetColumns = schemaColumns.filter(c => permitted.has(c));
      } else {
        const other = await metadataRow(s, w, input.target.name);
        if (!other || other.metadata_id === row.metadata_id || !(await allowed(s, i, 'external-metadata', other.metadata_id, 'read', ctx))) throw invalidTarget();
        targetId = other.metadata_id; targetColumns = other.columns;
      }
      // Column mapping: `source` is the side where the data comes from. Upstream: the chosen object -> External metadata; downstream: the opposite.
      const mappings = input.columnMappings ?? [];
      for (const m of mappings) {
        const [mine, theirs] = input.direction === 'upstream' ? [m.target, m.source] : [m.source, m.target];
        if (!row.columns.includes(mine) || !targetColumns.includes(theirs)) throw new Refusal(400, 'invalid_schema', [{ field: 'columnMappings', reason: 'invalid' }]);
      }
      const id = randomUUID(), at = now();
      try {
        await s.query(`INSERT INTO dados.external_lineage(tenant_id,workspace_id,lineage_id,metadata_id,direction,target_kind,target_id,column_mappings,properties,created_by,created_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11)`,
        [s.tenantId, w, id, row.metadata_id, input.direction, input.target.kind, targetId, JSON.stringify(mappings), JSON.stringify(input.properties ?? {}), i.principal.subjectId, at]);
      } catch (error) { if (uniqueViolation(error)) throw new Refusal(409, 'revision_conflict', [{ field: 'target', reason: 'conflict' }]); throw error; }
      await audit(s, i, op, 'external-metadata', row.metadata_id, ctx, { lineageId: id, direction: input.direction, targetKind: input.target.kind, targetId, columns: mappings.length });
      const result = (await lineageView(s, i, (await s.query<LineageRow>(`${LINEAGE} AND l.lineage_id=$3`, [s.tenantId, w, id])).rows[0]!, ctx, new Map([[row.metadata_id, true]])))!;
      await finishIdempotent(s, i.principal.subjectId, op, key, d, result);
      return result;
    },
    async deleteExternalLineage(s: TenantSession, i: ResolvedIdentity, name: string, lineageId: string, key: string, ctx: Ctx): Promise<null | Denied> {
      assertIdempotencyKey(key);
      const w = i.principal.workspaceId, op = 'external-lineage.delete', d = digest({ workspaceId: w, name, lineageId });
      const started = await beginIdempotent<{ deleted: true }>(s, i.principal.subjectId, op, key, d);
      if (started.replay) return null;
      await lock(s, w);
      const row = NAME.test(name) ? await metadataRow(s, w, name) : null;
      if (!row || !(await allowed(s, i, 'external-metadata', row.metadata_id, 'read', ctx))) return hidden();
      if (!(await allowed(s, i, 'external-metadata', row.metadata_id, 'manage', ctx))) return new Denied(403, 'forbidden');
      const removed = await s.query('UPDATE dados.external_lineage SET deleted_at=$5, deleted_by=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND metadata_id=$3 AND lineage_id=$4 AND deleted_at IS NULL', [s.tenantId, w, row.metadata_id, lineageId, now(), i.principal.subjectId]);
      if (!removed.rowCount) return hidden();
      await audit(s, i, op, 'external-metadata', row.metadata_id, ctx, { lineageId });
      await finishIdempotent(s, i.principal.subjectId, op, key, d, { deleted: true });
      return null;
    },
    /**
     * * For the lineage graph: links whose External metadata the person reads (and when the target is another External metadata, also the target). The table
     * on the other side is authorized by the graph, by the same owner describing the datasets; here only the id of the dataset comes out.
     */
    async lineageLinks(s: TenantSession, i: ResolvedIdentity, ctx: Ctx): Promise<{ links: ExternalLineageLink[]; truncated: boolean }> {
      const w = i.principal.workspaceId;
      const rows = (await s.query<LineageRow & { system_type: string; updated_at: Date }>(`SELECT x.*, m.system_type, m.updated_at FROM (${LINEAGE}) x JOIN dados.external_metadata m ON m.tenant_id=$1 AND m.workspace_id=$2 AND m.metadata_id=x.metadata_id ORDER BY x.created_at, x.lineage_id LIMIT ${MAX_LINEAGE + 1}`, [s.tenantId, w])).rows;
      const truncated = rows.length > MAX_LINEAGE, readable = new Map<string, boolean>(), links: ExternalLineageLink[] = [];
      const reads = async (id: string) => { if (!readable.has(id)) readable.set(id, await allowed(s, i, 'external-metadata', id, 'read', ctx)); return readable.get(id)!; };
      for (const r of rows.slice(0, MAX_LINEAGE)) {
        if (!(await reads(r.metadata_id))) continue;
        const metadata = { id: r.metadata_id, name: r.metadata_name, systemType: r.system_type, updatedAt: r.updated_at };
        if (r.target_kind === 'table') { links.push({ metadata, direction: r.direction, target: { kind: 'table', datasetId: r.target_id } }); continue; }
        const other = await metadataById(s, w, r.target_id);
        if (!other || !(await reads(other.metadata_id))) continue;
        links.push({ metadata, direction: r.direction, target: { kind: 'external_metadata', id: other.metadata_id, name: other.name, systemType: other.system_type, updatedAt: other.updated_at } });
      }
      return { links, truncated };
    },
  };
}
export type ExternalDataService = ReturnType<typeof createExternalDataService>;
