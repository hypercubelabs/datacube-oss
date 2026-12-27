import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, Denied, finishIdempotent, hidden } from '@datacube/catalog';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { CustomConnection, CustomConnectionRequest, CustomConnector, CustomConnectorLibrary, CustomConnectorLibraryRequest, CustomConnectorRequest, CustomConnectorSpec, SecretRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, decideAndAudit, publishPolicy } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { contentDigest } from '@datacube/runs';
import { signCursor, verifyCursor } from '@datacube/search';
import { FHIR_R4_PRESET, FHIR_R4_SOURCE_NAME } from './fhir-preset.ts';
import { KAFKA_PRESET, isKafkaPreset } from './kafka-preset.ts';
import { DICOMWEB_PRESET, isDicomwebPreset } from './dicomweb-preset.ts';
import { HL7_V2_PRESET, isHl7Preset } from './hl7-preset.ts';
import { customConnectionRow, customConnectorRow } from './custom-store.ts';
import type { CustomConnectionRow, CustomConnectorRow } from './custom-store.ts';
import { destinationFor } from './database-egress.ts';
import { isManagedOAuth, managedDestination, managedRestPreset, managedSpecOf } from './managed-rest.ts';
import { isRestRuntime, managedSpecs } from './managed-specs.ts';
import type { DatabaseDestination } from './database-egress.ts';
import { validatedRequest } from './model.ts';
import type { ManagedOAuthService } from './managed-oauth.ts';
import type { PasswordVault } from './odata-service.ts';
import type { IngestionContext } from './runtime.ts';

type PageQuery = { limit?: number; cursor?: string };
export interface CustomConnectorOptions {
  enabled: boolean;
  destinations: readonly DatabaseDestination[];
  policy: DecideOptions;
  parseSpec(source: string): CustomConnectorSpec;
  verifyHl7Volume?: (s: TenantSession, i: ResolvedIdentity, volume: string, directory: string, ctx: IngestionContext) => Promise<true | Denied>;
  verifyLibrary?: (s: TenantSession, i: ResolvedIdentity, library: CustomConnectorLibraryRequest, ctx: IngestionContext) => Promise<CustomConnectorLibrary>;
  secrets?: PasswordVault;
  /** OAuth U2M of managed connectors (slice 4): renews the token at the admission of each operation. */
  oauth?: ManagedOAuthService;
  now?: () => Date;
}

export const customRef = (s: TenantSession, workspaceId: string, kind: string, id: string, version = '1') =>
  ({ tenantId: s.tenantId, workspaceId, kind, id, version });
const nameOf = (name: string) => {
  const cleaned = name.trim();
  if (!cleaned || /[\x00-\x1f\x7f]/.test(cleaned)) throw new Refusal(400, 'invalid_schema', [{ field: 'name', reason: 'invalid' }]);
  return cleaned;
};
const optionValid = (type: string, value: string) =>
  !value.includes('\u0000') && (type === 'string' || (type === 'integer' ? /^-?(0|[1-9][0-9]*)$/.test(value) : value === 'true' || value === 'false'));
const badOptions = () => new Refusal(400, 'invalid_schema', [{ field: 'options', reason: 'invalid' }]);
const connectorView = (s: TenantSession, w: string, row: CustomConnectorRow): CustomConnector => assertValid('CustomConnector', {
  ref: customRef(s, w, 'custom-connector', row.connector_id), sourceName: row.source_name, displayName: row.display_name,
  spec: row.declaration, libraries: row.libraries, sourceDigest: row.source_digest, ownerSubjectId: row.owner_subject_id, createdAt: row.created_at.toISOString(),
});
const connectionView = (s: TenantSession, w: string, row: CustomConnectionRow): CustomConnection => assertValid('CustomConnection', {
  ref: customRef(s, w, 'custom-connection', row.connection_id, String(row.revision)), connector: customRef(s, w, 'custom-connector', row.connector_id),
  name: row.name, destination: row.destination, options: row.options, secretNames: Object.keys(row.secret_options).sort(),
  ownerSubjectId: row.owner_subject_id, revision: row.revision, createdAt: row.created_at.toISOString(),
});

export function createCustomConnectorService(options: CustomConnectorOptions) {
  const now = options.now ?? (() => new Date());
  function requireEnabled() {
    if (!options.enabled) throw new Refusal(503, 'dependency_unavailable');
  }
  async function access(s: TenantSession, i: ResolvedIdentity, kind: string, id: string, operation: string, ctx: IngestionContext) {
    return (await decideAndAudit(s, i, { resource: customRef(s, i.principal.workspaceId, kind, id), operation, purpose: i.principal.purpose }, ctx, { ...options.policy, now })).decision;
  }
  async function requireConnector(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
    const row = await customConnectorRow(s, i.principal.workspaceId, id);
    return row && (await access(s, i, 'custom-connector', id, 'read', ctx)).allow ? row : hidden();
  }
  async function requireConnection(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext, action = 'read') {
    const row = await customConnectionRow(s, i.principal.workspaceId, id);
    if (!row || !(await access(s, i, 'connector', id, 'read', ctx)).allow) return hidden();
    if (action !== 'read' && !(await access(s, i, 'connector', id, action, ctx)).allow) return hidden();
    return row;
  }
  async function page<T>(s: TenantSession, i: ResolvedIdentity, entries: T[], query: PageQuery, resource: string) {
    const limit = query.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Refusal(400, 'invalid_schema');
    const { workspaceId, subjectId } = i.principal;
    const key = options.policy.versionKey;
    const binding = { t: s.tenantId, w: workspaceId, u: subjectId, p: await currentPolicyVersion(s, workspaceId, key), r: resource, f: '' };
    const offset = query.cursor ? verifyCursor(key, 'workspace-cursor', query.cursor, binding, now().getTime()) : 0;
    return { items: entries.slice(offset, offset + limit), nextCursor: entries.length > offset + limit ? signCursor(key, 'workspace-cursor', binding, offset + limit, now().getTime() + 600_000) : null };
  }
  const api = {
    options, now, requireEnabled, access, requireConnector, requireConnection, page,
    async register(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: IngestionContext, builtin = false) {
      requireEnabled();
      const body = validatedRequest<CustomConnectorRequest>('CustomConnectorRequest', request);
      if (!builtin && body.sourceName.startsWith('datacube_')) throw new Refusal(400,'invalid_schema');
      const existingPreset = async () => {
        const w=i.principal.workspaceId;
        const existing = (await s.query<{connector_id:string;source_digest:string}>(
          'SELECT connector_id,source_digest FROM dados.custom_connector_definitions WHERE tenant_id=$1 AND workspace_id=$2 AND source_name=$3',
          [s.tenantId,w,body.sourceName],
        )).rows[0];
        if (!existing || existing.source_digest !== contentDigest(body.source)) return null;
        const row=await requireConnector(s,i,existing.connector_id,ctx);
        return row instanceof Denied ? row : connectorView(s,w,row);
      };
      if (builtin) {
        const existing=await existingPreset();
        if (existing) return existing;
      }
      const p = i.principal, w = p.workspaceId, decision = await access(s, i, 'connector', w, 'create', ctx);
      if (!decision.allow) return new Denied(403, 'forbidden');
      if (Buffer.byteLength(body.source) > 100_000 || body.source.includes('\u0000')) throw new Refusal(400, 'invalid_schema');
      const declaration = options.parseSpec(body.connectionSpec);
      const display = nameOf(body.displayName ?? declaration.displayName ?? body.sourceName);
      const libraries: CustomConnectorLibrary[] = [];
      for (const library of body.libraries ?? []) {
        if (!/-none-any\.whl$/i.test(library.path)) throw new Refusal(400, 'invalid_schema');
        if (!options.verifyLibrary) throw new Refusal(503, 'dependency_unavailable');
        libraries.push(await options.verifyLibrary(s, i, library, ctx));
      }
      const op = 'custom.connector.create', d = digest({ workspaceId: w, body });
      const stored = await beginIdempotent<CustomConnector>(s, p.subjectId, op, key, d);
      if (stored.replay) {
        const row = await requireConnector(s, i, stored.replay.ref.id, ctx);
        return row instanceof Denied ? row : connectorView(s, w, row);
      }
      const id = randomUUID();
      const inserted = await s.query(
        'INSERT INTO dados.custom_connector_definitions(tenant_id,workspace_id,connector_id,source_name,display_name,declaration,source,source_digest,libraries,owner_subject_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9::jsonb,$10) ON CONFLICT(tenant_id,workspace_id,source_name) DO NOTHING',
        [s.tenantId, w, id, body.sourceName, display, JSON.stringify(declaration), body.source, contentDigest(body.source), JSON.stringify(libraries), p.subjectId],
      );
      if (!inserted.rowCount) {
        const existing = builtin ? await existingPreset() : null;
        if (!existing) throw new Refusal(409,'revision_conflict');
        if (!(existing instanceof Denied)) await finishIdempotent(s,p.subjectId,op,key,d,existing);
        return existing;
      }
      await publishPolicy(s, { actor: p, requestId: ctx.requestId }, { policyId: 'custom-definition-'+id, workspaceId: w, subject: { kind: 'group', id: 'users' }, resource: { kind: 'custom-connector', id }, operations: ['read'] });
      await publishPolicy(s, { actor: p, requestId: ctx.requestId }, { policyId: 'custom-owner-'+id, workspaceId: w, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'custom-connector', id }, operations: ['read'] });
      await record(s, { principal: p, operation: op, resource: { kind: 'custom-connector', id }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: ctx.requestId, payload: { libraries: libraries.length } });
      const result = connectorView(s, w, (await customConnectorRow(s, w, id))!);
      await finishIdempotent(s, p.subjectId, op, key, d, result);
      return result;
    },
    prepareFhir(s:TenantSession,i:ResolvedIdentity,key:string,ctx:IngestionContext) {
      return api.register(s,i,FHIR_R4_PRESET,key,ctx,true);
    },
    prepareKafka(s:TenantSession,i:ResolvedIdentity,key:string,ctx:IngestionContext) {
      return api.register(s,i,KAFKA_PRESET,key,ctx,true);
    },
    prepareDicomweb(s:TenantSession,i:ResolvedIdentity,key:string,ctx:IngestionContext) {
      return api.register(s,i,DICOMWEB_PRESET,key,ctx,true);
    },
    prepareHl7(s:TenantSession,i:ResolvedIdentity,key:string,ctx:IngestionContext) {
      return api.register(s,i,HL7_V2_PRESET,key,ctx,true);
    },
    /** Runtime rest managed connector (DAT-248, slice 3): internal definition directed by spec, registered once by workspace. */
    prepareManaged(s:TenantSession,i:ResolvedIdentity,id:string,key:string,ctx:IngestionContext) {
      requireEnabled();
      const spec=managedSpecs().find(x=>x.id===id&&isRestRuntime(x));
      if(!spec)throw new Refusal(404,'not_found');
      return api.register(s,i,managedRestPreset(spec),key,ctx,true);
    },
    async createConnection(s: TenantSession, i: ResolvedIdentity, request: unknown, key: string, ctx: IngestionContext) {
      requireEnabled();
      const body = validatedRequest<CustomConnectionRequest>('CustomConnectionRequest', request);
      const p = i.principal, w = p.workspaceId, decision = await access(s, i, 'connector', w, 'create', ctx);
      if (!decision.allow) return new Denied(403, 'forbidden');
      const declaration = await requireConnector(s, i, body.connector, ctx);
      if (declaration instanceof Denied) return declaration;
      const name = nameOf(body.name), managed = managedSpecOf(declaration);
      let destination = body.destination;
      // Managed rest: the destination is derived from spec (https, declared domain, spec port), never chosen in the request; the others are on the administrative list.
      if (managed && destination) throw badOptions();
      // OAuth U2M (slice 4): Token only enters through admin consent; no secret is accepted in the creation request.
      if (managed && isManagedOAuth(managed) && Object.keys(body.secrets).length) throw badOptions();
      if (!managed && destination && destinationFor(options.destinations, destination.host, destination.port)?.tls !== destination.tls) throw new Refusal(403, 'forbidden');
      const dicomweb = isDicomwebPreset(declaration);
      if (dicomweb || declaration.source_name === FHIR_R4_SOURCE_NAME && declaration.source_digest === contentDigest(FHIR_R4_PRESET.source)) {
        let base:URL;
        try { base=new URL(body.options.base_url??''); } catch { throw badOptions(); }
        if (!destination || !['https:','http:'].includes(base.protocol) || base.username || base.password ||
            base.search || base.hash || base.hostname!==destination.host ||
            Number(base.port||(base.protocol==='https:'?443:80))!==destination.port ||
            (base.protocol==='https:')!==destination.tls) throw badOptions();
      }
      if (isHl7Preset(declaration) && destination) throw badOptions();
      const values: Record<string, string> = Object.create(null);
      const secrets: Record<string, string | SecretRef> = Object.create(null);
      const fields = new Map(declaration.declaration.parameters.map(field => [field.name, field]));
      for (const [key, value] of Object.entries(body.options)) {
        const field = fields.get(key);
        if (!field || field.secret || !optionValid(field.type, value)) throw badOptions();
        values[key] = value;
      }
      for (const [key, value] of Object.entries(body.secrets)) {
        const field = fields.get(key);
        if (!field?.secret || (typeof value === 'string' ? !optionValid(field.type, value) : value.provider !== 'local' || value.id.startsWith('__') || value.id.startsWith('provider.'))) throw badOptions();
        secrets[key] = value;
      }
      for (const field of fields.values()) {
        const set = field.secret ? secrets : values;
        if (Object.hasOwn(set, field.name)) continue;
        if (field.defaultValue !== undefined && !field.secret) values[field.name] = field.defaultValue;
        else if (field.required) throw badOptions();
      }
      if (managed) destination = managedDestination(managed, values);
      if (isHl7Preset(declaration)) {
        if (!options.verifyHl7Volume) throw new Refusal(503, 'dependency_unavailable');
        const result = await options.verifyHl7Volume(s, i, values.volume_id!, values.directory ?? '', ctx);
        if (result instanceof Denied) return result;
      }
      if (dicomweb && (Boolean(values.username) !== Boolean(secrets.password) || secrets.token && values.username || values.username?.includes(':')))
        throw badOptions();
      if (isKafkaPreset(declaration) && (!destination || !/^[A-Za-z0-9._-]{1,249}$/.test(values.topic ?? '') ||
          ['.','..'].includes(values.topic!) || values.topic!.startsWith('__') ||
          Boolean(values.username) !== Boolean(secrets.password) || values.username && !destination.tls ||
          values.sasl_mechanism && (!values.username || !['PLAIN','SCRAM-SHA-256','SCRAM-SHA-512'].includes(values.sasl_mechanism))))
        throw badOptions();
      const redacted = Object.fromEntries(Object.entries(secrets).map(([name,value]) => [name, typeof value === 'string' ? 'supplied' : value]));
      const op = 'custom.connection.create', d = digest({ workspaceId: w, connector: body.connector, name, destination, values, secrets: redacted });
      const prior = await beginIdempotent<CustomConnection>(s, p.subjectId, op, key, d);
      if (prior.replay) {
        const row = await requireConnection(s, i, prior.replay.ref.id, ctx);
        return row instanceof Denied ? row : connectionView(s, w, row);
      }
      const id = randomUUID(), secretRefs: Record<string, SecretRef> = Object.create(null);
      for (const [name,value] of Object.entries(secrets)) {
        if (typeof value !== 'string') { secretRefs[name] = value; continue; }
        if (!options.secrets?.isOpen) throw new Refusal(503, 'dependency_unavailable');
        const secretId = 'custom-'+id+'-'+digest(name).slice(7,19);
        secretRefs[name] = await options.secrets.put(s, { actor: p, requestId: ctx.requestId }, { workspaceId: w, id: secretId, revision: '1', value });
        await publishPolicy(s, { actor: p, requestId: ctx.requestId }, { policyId: 'use-'+secretId, workspaceId: w, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'secret', id: secretId }, operations: ['use'] });
      }
      await s.query('INSERT INTO dados.custom_connections(tenant_id,workspace_id,connection_id,connector_id,name,destination,options,secret_options,owner_subject_id) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9)', [s.tenantId, w, id, declaration.connector_id, name, destination === null ? null : JSON.stringify(destination), JSON.stringify(values), JSON.stringify(secretRefs), p.subjectId]);
      await publishPolicy(s, { actor: p, requestId: ctx.requestId }, { policyId: 'custom-connection-'+id, workspaceId: w, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'connector', id }, operations: ['read','execute'] });
      await record(s, { principal: p, operation: op, resource: { kind: 'custom-connection', id }, decision: 'allowed', policyVersion: decision.policyVersion, requestId: ctx.requestId, payload: { connector: declaration.connector_id, secretCount: Object.keys(secretRefs).length } });
      const result = connectionView(s, w, (await customConnectionRow(s, w, id))!);
      await finishIdempotent(s, p.subjectId, op, key, d, result);
      return result;
    },
    async getConnector(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
      const row = await requireConnector(s, i, id, ctx);
      return row instanceof Denied ? row : connectorView(s, i.principal.workspaceId, row);
    },
    async getConnection(s: TenantSession, i: ResolvedIdentity, id: string, ctx: IngestionContext) {
      const row = await requireConnection(s, i, id, ctx);
      return row instanceof Denied ? row : connectionView(s, i.principal.workspaceId, row);
    },
    async listConnectors(s: TenantSession, i: ResolvedIdentity, query: PageQuery, ctx: IngestionContext) {
      requireEnabled();
      const w = i.principal.workspaceId;
      const rows = (await s.query<CustomConnectorRow>('SELECT * FROM dados.custom_connector_definitions WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY connector_id LIMIT 10001', [s.tenantId, w])).rows;
      const visible = [];
      for (const row of rows) if ((await access(s, i, 'custom-connector', row.connector_id, 'read', ctx)).allow) visible.push(connectorView(s,w,row));
      return page(s,i,visible,query,'custom-connectors');
    },
    async listConnections(s: TenantSession, i: ResolvedIdentity, query: PageQuery, ctx: IngestionContext) {
      const w = i.principal.workspaceId;
      const rows = (await s.query<CustomConnectionRow>('SELECT * FROM dados.custom_connections WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY connection_id LIMIT 10001', [s.tenantId, w])).rows;
      const visible = [];
      for (const row of rows) if ((await access(s, i, 'connector', row.connection_id, 'read', ctx)).allow) visible.push(connectionView(s,w,row));
      return page(s,i,visible,query,'custom-connections');
    },
  };
  return api;
}
export type CustomConnectorService = ReturnType<typeof createCustomConnectorService>;
