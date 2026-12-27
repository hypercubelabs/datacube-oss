// Partner Connect (DAT-248, CON-16, slice 7), as in the reference: Connecting a partner creates the `<PARCEIRO>_USER` service account, issues an API
// token with minimum scope and defined validity, grants only the partner privileges in the chosen catalog and scheme, gives CAN USE in the warehouse
// (or creates `<PARCEIRO>_ENDPOINT`) and records the connection. Token exits once in the creation response; never log, audit, list, later GET
// or URL. Disconnect revokes token, revokes privileges, disables account and deletes the warehouse created here. Only the administrator of
// workspace connects and disconnects; who does not get 403. The partner account is out: connected = local resources created.
import { randomUUID } from 'node:crypto';
import { assertValid, isValid, Refusal } from '@datacube/contracts-ts';
import type { AccessTokenCreated, PartnerConnectCatalog, PartnerConnectPartner, PartnerConnection, PartnerConnectionCreated, PartnerConnectionPage, PartnerConnectionRequest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { RunsService } from '@datacube/runs';
import { NO_POLICY, record } from '@datacube/audit';
import { operationsFor, privilegePolicyId, publishPolicy } from '@datacube/policy';
import type { PermissionLevel } from '@datacube/policy';
import { createCredential, listCredentials, revokeCredential } from '../../../apps/src/credentials.ts';
import { deleteServicePrincipal, provisionServicePrincipal, requireHuman, servicePrincipal } from '../../../identity/src/api-principals.ts';
import { grantMembership } from '../../../identity/src/memberships.ts';
import { apiWrite, requireMatch } from '../../../identity/src/api-idempotency.ts';
import { identityEtag } from '../../../identity/src/management.ts';
import { connectionDetails } from '../sql-gateway-config.ts';

export type PartnerPrivilege = 'USE CATALOG' | 'USE SCHEMA' | 'SELECT' | 'CREATE TABLE';
export interface Partner { id: string; key: string; name: string; vendor: string; category: 'Data ingestion' | 'Data preparation and transformation'; ingestion: boolean; description: string; site: string; docs: string }
const reads: PartnerPrivilege[] = ['USE CATALOG', 'USE SCHEMA', 'SELECT'];
/** The seven partners of Partner Connect (CON-16), with the ids of `frontend/src/core/ingestion-data.json` cards. key names the account and the warehouse. */
export const partners: readonly Partner[] = [
  { id: 'partner-fivetran-integration', key: 'FIVETRAN', name: 'Fivetran', vendor: 'Fivetran', category: 'Data ingestion', ingestion: true, description: 'Automated data movement from SaaS applications, databases and files into the lakehouse.', site: 'https://fivetran.com/signup', docs: 'https://fivetran.com/docs/destinations/databricks' },
  { id: 'partner-hevo-data-integration', key: 'HEVO_DATA', name: 'Hevo Data', vendor: 'Hevo Data', category: 'Data ingestion', ingestion: true, description: 'No-code pipelines that load data from 150+ sources into the lakehouse.', site: 'https://hevodata.com/signup/', docs: 'https://docs.hevodata.com/destinations/data-warehouses/databricks/' },
  { id: 'partner-informatica-cloud-data-integration-integration', key: 'INFORMATICA', name: 'Informatica Cloud Data Integration', vendor: 'Informatica Cloud Data Integration', category: 'Data ingestion', ingestion: true, description: 'Cloud data integration with mass ingestion and transformation into the lakehouse.', site: 'https://www.informatica.com/trials/informatica-cloud.html', docs: 'https://docs.informatica.com/integration-cloud/data-integration/current-version/connectors/databricks-connector.html' },
  { id: 'partner-matillion-data-productivity-cloud-integration', key: 'MATILLION', name: 'Matillion Data Productivity Cloud', vendor: 'Matillion Data Productivity Cloud', category: 'Data preparation and transformation', ingestion: false, description: 'Low-code data preparation and transformation pipelines that run on the lakehouse.', site: 'https://hub.matillion.com/', docs: 'https://docs.matillion.com/data-productivity-cloud/designer/docs/databricks-connection/' },
  { id: 'partner-rivery-integration', key: 'RIVERY', name: 'Rivery', vendor: 'Rivery', category: 'Data ingestion', ingestion: true, description: 'ELT pipelines from applications and databases into the lakehouse.', site: 'https://console.rivery.io/', docs: 'https://docs.rivery.io/docs/databricks-target' },
  { id: 'partner-rudderstack-integration', key: 'RUDDERSTACK', name: 'RudderStack', vendor: 'RudderStack', category: 'Data ingestion', ingestion: true, description: 'Customer event streams and warehouse-first data pipelines into the lakehouse.', site: 'https://app.rudderstack.com/signup', docs: 'https://www.rudderstack.com/docs/destinations/warehouse-destinations/databricks/' },
  { id: 'partner-snowplow-integration', key: 'SNOWPLOW', name: 'Snowplow', vendor: 'Snowplow', category: 'Data ingestion', ingestion: true, description: 'Behavioral event data collected and modelled into the lakehouse.', site: 'https://console.snowplowanalytics.com/', docs: 'https://docs.snowplow.io/docs/destinations/warehouses-lakes/databricks/' },
];
export const partnerOf = (id: string): Partner | undefined => partners.find(p => p.id === id);
export const privilegesOf = (p: Partner): PartnerPrivilege[] => p.ingestion ? [...reads, 'CREATE TABLE'] : [...reads];
/** Token minimum scope: the partner writes tables (Streaming Ingestion, family data) and query by SQL gateway (family transformation). No identity, apps or operation. */
export const partnerTokenScopes = [{ family: 'dados', access: 'write' }, { family: 'transformacao', access: 'write' }] as const;
export const zerobusPath = '/zerobus/v1/tables/{table}/insert';

type Row = { connection_id: string; partner_id: string; service_principal_id: string; service_principal_name: string; credential_id: string; token_expires_at: Date; catalog_name: string; schema_name: string; compute_pool_id: string | null; compute_pool_created: boolean; privileges: PartnerPrivilege[]; policy_ids: string[]; state: 'connected' | 'disconnected'; created_by: string; created_at: Date; disconnected_at: Date | null; revision: number };
const columns = 'connection_id,partner_id,service_principal_id,service_principal_name,credential_id,token_expires_at,catalog_name,schema_name,compute_pool_id,compute_pool_created,privileges,policy_ids,state,created_by,created_at,disconnected_at,revision';
export interface Deps { runs?: RunsService; sqlGateway?: { origin: string } }

/** Only the human administrator of workspace; the refusal is 403 (who is not admin knows that the screen exists, as in the reference). */
async function admin(s: TenantSession, i: ResolvedIdentity) {
  try { await requireHuman(s, i, true); } catch (error) { if (error instanceof Refusal) throw new Refusal(403, 'forbidden'); throw error; }
}
/** Link "Connect to <partner>": only public parameters; never token, id of credential or secret. */
export function connectUrl(p: Partner, endpoint: ReturnType<typeof endpointOf>, catalog: string, schema: string, principal: string): string {
  const u = new URL(p.site);
  u.searchParams.set('source', 'datacube');
  if (endpoint) { u.searchParams.set('host', endpoint.serverHostname); u.searchParams.set('port', String(endpoint.port)); u.searchParams.set('http_path', endpoint.httpPath); }
  u.searchParams.set('catalog', catalog); u.searchParams.set('schema', schema); u.searchParams.set('principal', principal);
  return u.toString();
}
function endpointOf(deps: Deps, poolId: string | null) {
  if (!deps.sqlGateway || !poolId) return null;
  const d = connectionDetails(deps.sqlGateway, poolId);
  return { serverHostname: d.serverHostname, port: d.port, httpPath: d.httpPath, jdbcUrl: d.jdbcUrl, zerobusPath };
}
function dto(deps: Deps, r: Row): PartnerConnection {
  const p = partnerOf(r.partner_id), endpoint = endpointOf(deps, r.compute_pool_id);
  const value = {
    id: r.connection_id, partner: r.partner_id, partnerName: p?.name ?? r.partner_id, servicePrincipal: { id: r.service_principal_id, name: r.service_principal_name },
    tokenId: r.credential_id, tokenExpiresAt: r.token_expires_at.toISOString(), catalog: r.catalog_name, schema: r.schema_name, computePool: r.compute_pool_id, computePoolCreated: r.compute_pool_created,
    privileges: r.privileges, state: r.state, endpoint, connectUrl: p ? connectUrl(p, endpoint, r.catalog_name, r.schema_name, r.service_principal_name) : 'https://datacube.example.invalid/',
    createdBy: r.created_by, createdAt: r.created_at.toISOString(), disconnectedAt: r.disconnected_at?.toISOString() ?? null, revision: r.revision,
  };
  return assertValid('PartnerConnection', { ...value, etag: identityEtag(value) });
}
async function row(s: TenantSession, ws: string, id: string): Promise<Row> {
  const r = (await s.query<Row>(`SELECT ${columns} FROM dados.partner_connections WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3`, [s.tenantId, ws, id])).rows[0];
  if (!r) throw new Refusal(404, 'not_found');
  return r;
}
export async function get(deps: Deps, s: TenantSession, i: ResolvedIdentity, id: string): Promise<PartnerConnection> {
  await admin(s, i);
  return dto(deps, await row(s, i.principal.workspaceId, id));
}
export async function list(deps: Deps, s: TenantSession, i: ResolvedIdentity, cursor = ''): Promise<PartnerConnectionPage> {
  await admin(s, i);
  const rows = (await s.query<Row>(`SELECT ${columns} FROM dados.partner_connections WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id>$3 ORDER BY connection_id LIMIT 101`, [s.tenantId, i.principal.workspaceId, cursor])).rows;
  return assertValid('PartnerConnectionPage', { items: rows.slice(0, 100).map(r => dto(deps, r)), nextCursor: rows.length > 100 ? rows[99]!.connection_id : null });
}
/** Partner catalog: Anyone with session sees the list and if workspace is already connected (the connection itself only admin reads). */
export async function catalog(s: TenantSession, i: ResolvedIdentity): Promise<PartnerConnectCatalog> {
  const active = (await s.query<{ partner_id: string; connection_id: string }>(`SELECT partner_id,connection_id FROM dados.partner_connections WHERE tenant_id=$1 AND workspace_id=$2 AND state='connected'`, [s.tenantId, i.principal.workspaceId])).rows;
  const items: PartnerConnectPartner[] = partners.map(p => {
    const c = active.find(a => a.partner_id === p.id);
    return { id: p.id, name: p.name, vendor: p.vendor, category: p.category, ingestion: p.ingestion, description: p.description, privileges: privilegesOf(p), site: p.site, docs: p.docs, connected: !!c, connection: c?.connection_id ?? null };
  });
  return assertValid('PartnerConnectCatalog', { enabled: true, items });
}
/** First name free: base, base_2, base_3... (as the reference avoids repeating `<PARCEIRO>_USER`). */
export const freeName = (base: string, taken: readonly (string | null)[]): string => { let name = base; for (let n = 2; taken.includes(name); n++) name = `${base}_${n}`; return name; };
/**
 * * The account is dedicated to the partner: when disconnecting and reactivating, every living credentials from the account is revoked and every living policy of
 * the subject expires, not only the targets of the connection (an extra token or a rule granted outside cannot return with reactivation). Audited for every revocation.
 */
async function purgeSubject(s: TenantSession, i: ResolvedIdentity, spId: string, key: string, requestId: string): Promise<{ tokens: number; policies: number }> {
  const p = i.principal, ws = p.workspaceId, subject = { kind: 'service' as const, id: spId };
  let tokens = 0, cursor = '';
  for (;;) {
    const page = await listCredentials(s, i, spId, cursor);
    for (const t of page.items) if (!t.revoked) { await revokeCredential(s, i, t.id, t.etag, `${key}:token:${t.id}`, requestId, spId); tokens += 1; }
    if (!page.nextCursor) break; cursor = page.nextCursor;
  }
  const live = (await s.query<{ policy_id: string; resource_kind: string; resource_id: string | null; operations: string[]; allowed_columns: string[]; row_filter_digest: string | null; purpose: string | null }>(
    `SELECT policy_id, resource_kind, resource_id, operations, allowed_columns, row_filter_digest, purpose FROM fundacao.effective_policies
      WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='service' AND subject_id=$3 AND (expires_at IS NULL OR expires_at > clock_timestamp()) ORDER BY policy_id`, [s.tenantId, ws, spId])).rows;
  for (const r of live)
    await publishPolicy(s, { actor: p, requestId }, { policyId: r.policy_id, workspaceId: ws, subject, resource: { kind: r.resource_kind, ...(r.resource_id === null ? {} : { id: r.resource_id }) }, operations: r.operations, allowedColumns: r.allowed_columns, rowFilterDigest: r.row_filter_digest, purpose: r.purpose, expiresAt: new Date(0) });
  return { tokens, policies: live.length };
}
const grantTargets = (catalog: string, schema: string, privileges: PartnerPrivilege[]) => privileges.map(level => ({ kind: level === 'USE CATALOG' ? 'catalog' as const : 'schema' as const, id: level === 'USE CATALOG' ? catalog : `${catalog}.${schema}`, level: level as PermissionLevel }));

export async function connect(deps: Deps, s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, requestId: string): Promise<PartnerConnectionCreated> {
  await admin(s, i);
  if (!isValid('PartnerConnectionRequest', body)) throw new Refusal(400, 'invalid_schema');
  const input = body as PartnerConnectionRequest, p = i.principal, ws = p.workspaceId, partner = partnerOf(input.partner);
  if (!partner) throw new Refusal(404, 'not_found');
  const schema = (await s.query(`SELECT 1 FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4`, [s.tenantId, ws, input.catalog, input.schema])).rowCount;
  if (!schema) throw new Refusal(404, 'not_found', [{ field: 'body.schema', reason: 'invalid' }]);
  if (!deps.runs) throw new Refusal(503, 'dependency_unavailable');
  const runs = deps.runs;
  return apiWrite<PartnerConnectionCreated>(s, i, 'partner-connect.connect.' + partner.id, key, input, async () => {
    // An active partner connection: the lock serializes two "Connect" together and the partial index guarantees on the database.
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`partner-connect\n${s.tenantId}\n${ws}\n${partner.id}`]);
    const active = (await s.query<{ connection_id: string }>(`SELECT connection_id FROM dados.partner_connections WHERE tenant_id=$1 AND workspace_id=$2 AND partner_id=$3 AND state='connected'`, [s.tenantId, ws, partner.id])).rows[0];
    if (active) throw new Refusal(409, 'revision_conflict', [{ field: 'body.partner', reason: 'conflict' }], { message: `${partner.name} is already connected to this workspace. Disconnect it first.` });
    // 1. Warehouse: the chosen (CAN USE conferred as admin) or a new `<PARCEIRO>_ENDPOINT` (_2, _3... if there is already one alive with the name).
    let poolId = input.computePool, created = false;
    if (poolId) { const found = await runs.connectionPool(s, i, poolId, { requestId }); if (!found.ok) throw found.refusal; poolId = found.value.pool.ref.id; }
    else {
      const pools = (await s.query<{ name: string | null }>('SELECT name FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND name LIKE $3', [s.tenantId, ws, `${partner.key}\\_ENDPOINT%`])).rows.map(r => r.name);
      const made = await runs.manageComputePool(s, i, 'create', null, { engineId: 'duckdb', name: freeName(`${partner.key}_ENDPOINT`, pools), profile: { memoryBytes: 268435456, cpuMillis: 30000, timeoutSeconds: 60 }, maxConcurrentRuns: 1, maxQueuedRuns: 10, autoStopMinutes: 10 }, { key: `${key}:pool`, requestId });
      if (!made.ok) throw made.refusal;
      poolId = made.value.pool.ref.id; created = true;
    }
    // 2. Dedicated service account with the reference default name. Reconnection of the disabled account of this partner's last connection
    //    (the account is read from the connection line itself, never another account or person); without previous connection, creates; already living name wins suffix.
    const base = `${partner.key}_USER`;
    const previous = (await s.query<{ service_principal_id: string; service_principal_name: string }>(
      `SELECT c.service_principal_id, c.service_principal_name FROM dados.partner_connections c
         JOIN fundacao.memberships m ON m.tenant_id=c.tenant_id AND m.workspace_id=c.workspace_id AND m.subject_id=c.service_principal_id
        WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND c.partner_id=$3 AND c.state='disconnected' AND m.subject_kind='service' AND m.state='revoked' AND m.service_name=c.service_principal_name
        ORDER BY c.disconnected_at DESC LIMIT 1`, [s.tenantId, ws, partner.id])).rows[0];
    let sp: Awaited<ReturnType<typeof servicePrincipal>>, name: string;
    if (previous) {
      await grantMembership(s, { actor: p, requestId }, { workspaceId: ws, subjectId: previous.service_principal_id, subjectKind: 'service', groups: [] });
      sp = await servicePrincipal(s, ws, previous.service_principal_id); name = previous.service_principal_name;
      if (!sp.active || sp.name !== name) throw new Refusal(503, 'dependency_unavailable');
      // Nothing from the previous life returns: credentials and policies that the disconnect did not know die before the rules of the new connection.
      await purgeSubject(s, i, sp.id, key, requestId);
    } else {
      const live = (await s.query<{ service_name: string }>(`SELECT service_name FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind='service' AND state='active' AND service_name LIKE $3`, [s.tenantId, ws, `${base}%`])).rows.map(r => r.service_name);
      name = freeName(base, live);
      sp = await provisionServicePrincipal(s, { actor: p, requestId }, name);
    }
    const subject = { kind: 'service' as const, id: sp.id };
    // 3. Only the privileges of the partner: USE CATALOG in the catalog, USE SCHEMA and SELECT in the scheme, CREATE TABLE only for ingestion; CAN USE in the warehouse.
    const privileges = privilegesOf(partner), policyIds: string[] = [];
    for (const g of grantTargets(input.catalog, input.schema, privileges)) {
      const policyId = privilegePolicyId(ws, g.kind, g.id, subject, g.level);
      await publishPolicy(s, { actor: p, requestId }, { policyId, workspaceId: ws, subject, resource: { kind: g.kind, id: g.id }, operations: operationsFor(g.kind, g.level), allowedColumns: [] });
      policyIds.push(policyId);
    }
    const poolPolicy = privilegePolicyId(ws, 'compute_pool', poolId, subject, 'use');
    await publishPolicy(s, { actor: p, requestId }, { policyId: poolPolicy, workspaceId: ws, subject, resource: { kind: 'compute_pool', id: poolId }, operations: operationsFor('compute_pool', 'use'), allowedColumns: [] });
    policyIds.push(poolPolicy);
    // 4. Token with minimum scope and validity requested; the secret only exists in this answer.
    const expiresAt = new Date(Date.now() + input.tokenLifetimeDays * 86_400_000).toISOString();
    const token: AccessTokenCreated = await createCredential(s, i, { name: `${partner.name} (Partner Connect)`, expiresAt, scopes: partnerTokenScopes.map(v => ({ ...v })), autoscope: false }, `${key}:token`, requestId, sp.id, sp.etag);
    if (token.replayed) throw new Refusal(409, 'idempotency_conflict');
    const id = 'pc-' + randomUUID();
    await s.query(`INSERT INTO dados.partner_connections(tenant_id,workspace_id,connection_id,partner_id,service_principal_id,service_principal_name,credential_id,token_expires_at,catalog_name,schema_name,compute_pool_id,compute_pool_created,privileges,policy_ids,state,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'connected',$15)`,
      [s.tenantId, ws, id, partner.id, sp.id, name, token.token.id, token.token.expiresAt, input.catalog, input.schema, poolId, created, privileges, policyIds, p.subjectId]);
    // Audit with references and booleans; never the value of the token.
    await record(s, { principal: p, operation: 'partner-connect.connect', resource: { kind: 'partner-connection', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId,
      payload: { partner: partner.id, servicePrincipalId: sp.id, credentialId: token.token.id, tokenIssued: true, catalog: input.catalog, schema: input.schema, privileges, computePool: poolId, computePoolCreated: created } });
    return { connection: dto(deps, await row(s, ws, id)), secret: token.secret, replayed: false };
  }, r => ({ id: r.connection.id }), async r => ({ connection: dto(deps, await row(s, ws, r.id)), replayed: true }));
}

export async function disconnect(deps: Deps, s: TenantSession, i: ResolvedIdentity, id: string, match: unknown, key: string, requestId: string): Promise<PartnerConnection> {
  await admin(s, i);
  const p = i.principal, ws = p.workspaceId;
  const current = dto(deps, await row(s, ws, id));
  requireMatch(current.etag, match);
  if (current.state === 'disconnected') return current;
  return apiWrite<PartnerConnection>(s, i, 'partner-connect.disconnect.' + id, key, { id, match }, async () => {
    const r = await row(s, ws, id);
    if (r.state === 'disconnected') return dto(deps, r);
    // 1 and 2. Every living credentials of the revoked account first (the partner stops authenticating on time) and every living policy of the expired subject,
    //        including what was granted on the outside: the account is dedicated to the partner (the same repeal of the Permissions tab, expired version).
    const purged = await purgeSubject(s, i, r.service_principal_id, key, requestId);
    // 3. Disabled service account (repealed bond); 4.warehouse deleted only if Partner Connect created it.
    const sp = await servicePrincipal(s, ws, r.service_principal_id);
    if (sp.active) await deleteServicePrincipal(s, i, sp.id, sp.etag, `${key}:sp`, requestId);
    if (r.compute_pool_created && r.compute_pool_id && deps.runs) {
      // The deletion of the pool requires the current revision (If-Match), as on the computer screen; pool already deleted from the outside does not prevent disconnection.
      const pool = (await s.query<{ revision: number }>('SELECT revision FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 AND deleted_at IS NULL', [s.tenantId, ws, r.compute_pool_id])).rows[0];
      if (pool) {
        const gone = await deps.runs.manageComputePool(s, i, 'delete', r.compute_pool_id, null, { key: `${key}:pool`, ifMatch: pool.revision, requestId });
        if (!gone.ok && gone.refusal.status !== 404) throw gone.refusal;
      }
    }
    await s.query(`UPDATE dados.partner_connections SET state='disconnected',disconnected_at=clock_timestamp(),revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND connection_id=$3`, [s.tenantId, ws, id]);
    await record(s, { principal: p, operation: 'partner-connect.disconnect', resource: { kind: 'partner-connection', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId,
      payload: { partner: r.partner_id, servicePrincipalId: r.service_principal_id, credentialId: r.credential_id, tokensRevoked: purged.tokens, policiesRevoked: purged.policies, computePoolDeleted: r.compute_pool_created } });
    return dto(deps, await row(s, ws, id));
  }, r => ({ id: r.id }), async r => dto(deps, await row(s, ws, r.id)));
}
