// Partner Connect (DAT-248, CON-16, slice 7), as in the reference: "Connect" on the partner card creates a dedicated service account
// (`<PARCEIRO>_USER`), issues an API token with minimum scope and defined validity, grants only the privileges that the partner needs in
// catalog and scheme chosen, choose or create SQL warehouse (`<PARCEIRO>_ENDPOINT`) and return host, HTTP path, JDBC and the Streaming
// Inception endpoint. Token appears once in creation (like PAT); never returns in GET, list, audit or URL. "Connect to <partner>" leads to
// Partner's website only with public parameters. Connected state = local resources created; partner account stays out.
import { arr, bool, en, id, int, literal, nullable, obj, ref, str, time, uri } from './common.mjs';

export const partnerPrivileges = ['USE CATALOG', 'USE SCHEMA', 'SELECT', 'CREATE TABLE'];
export const partnerCategories = ['Data ingestion', 'Data preparation and transformation'];
const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' };
const httpsUrl = { type: 'string', pattern: '^https://[^\\s?#@]{1,500}$' };
const uuid = { type: 'string', pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' };

export const schemas = {
  // A partner in the Partner Connect. ingestion fixed list: the partner writes tables (receives CREATE TABLE); otherwise he only reads (SELECT).
  PartnerConnectPartner: obj({
    id, name: str(128), vendor: str(128), category: en(...partnerCategories), ingestion: bool, description: str(512),
    privileges: arr(en(...partnerPrivileges), 1, 4), site: httpsUrl, docs: httpsUrl,
    connected: bool, connection: nullable(id),
  }),
  PartnerConnectCatalog: obj({ enabled: bool, items: arr(ref('PartnerConnectPartner'), 0, 20) }),
  // computePool null: creates the `<PARCEIRO>_ENDPOINT` warehouse; tokenLifetimeDays: Token validity (1 to 366 days).
  PartnerConnectionRequest: obj({ partner: id, catalog: name, schema: name, computePool: nullable(id), tokenLifetimeDays: int(1, 366) }),
  // Only what the partner receives from audience: host, port, HTTP path, JDBC URL and Streaming Ingestion path. Null when the installation does not announce SQL gateway.
  PartnerConnectionEndpoint: obj({ serverHostname: str(253), port: int(1, 65535), httpPath: str(2048), jdbcUrl: { ...str(4096), pattern: '^jdbc:hive2://' }, zerobusPath: str(2048) }),
  PartnerConnection: obj({
    id, partner: id, partnerName: str(128), servicePrincipal: obj({ id, name: str(256) }), tokenId: uuid, tokenExpiresAt: time,
    catalog: name, schema: name, computePool: nullable(id), computePoolCreated: bool, privileges: arr(en(...partnerPrivileges), 1, 4),
    state: en('connected', 'disconnected'), endpoint: nullable(ref('PartnerConnectionEndpoint')), connectUrl: uri,
    createdBy: id, createdAt: time, disconnectedAt: nullable(time), revision: int(1), etag: str(80),
  }),
  // Like AccessTokenCreated: the secret only in the first answer; the safe repetition (replayed) never brings it back.
  PartnerConnectionCreated: { oneOf: [obj({ connection: ref('PartnerConnection'), secret: str(1024), replayed: literal(false) }), obj({ connection: ref('PartnerConnection'), replayed: literal(true) })] },
  PartnerConnectionPage: obj({ items: arr(ref('PartnerConnection'), 0, 100), nextCursor: nullable(id) }),
};

const partner = {
  id: 'partner-fivetran-integration', name: 'Fivetran', vendor: 'Fivetran', category: 'Data ingestion', ingestion: true,
  description: 'Automated data movement from SaaS applications, databases and files into the lakehouse.',
  privileges: ['USE CATALOG', 'USE SCHEMA', 'SELECT', 'CREATE TABLE'], site: 'https://fivetran.com/signup', docs: 'https://fivetran.com/docs/destinations/databricks',
  connected: false, connection: null,
};
const endpoint = { serverHostname: 'datacube.example.invalid', port: 443, httpPath: '/v1/compute-pools/pool-duckdb/sql', jdbcUrl: 'jdbc:hive2://datacube.example.invalid:443/default;transportMode=http;httpPath=v1/compute-pools/pool-duckdb/sql;cookieAuth=false;ssl=true', zerobusPath: '/zerobus/v1/tables/{table}/insert' };
const connection = {
  id: 'pc-7f2e4a1c-5b3d-4e6f-8a9b-0c1d2e3f4a5b', partner: partner.id, partnerName: partner.name, servicePrincipal: { id: 'svc-6a0c2c62-0e1a-4a0e-9d3b-2f0c1a7b9c11', name: 'FIVETRAN_USER' },
  tokenId: '2c7a9f3e-1b4d-4c8e-9f0a-6d5b4c3a2e1f', tokenExpiresAt: '2027-02-08T12:00:00Z', catalog: 'workspace', schema: 'default', computePool: 'pool-duckdb', computePoolCreated: false,
  privileges: partner.privileges, state: 'connected', endpoint, connectUrl: 'https://fivetran.com/signup?source=datacube&host=datacube.example.invalid&port=443&http_path=%2Fv1%2Fcompute-pools%2Fpool-duckdb%2Fsql&catalog=workspace&schema=default&principal=FIVETRAN_USER',
  createdBy: 'ana', createdAt: '2026-11-10T12:00:00Z', disconnectedAt: null, revision: 1, etag: '"' + 'a'.repeat(64) + '"',
};
export const examples = {
  PartnerConnectPartner: partner,
  PartnerConnectCatalog: { enabled: true, items: [partner] },
  PartnerConnectionRequest: { partner: partner.id, catalog: 'workspace', schema: 'default', computePool: 'pool-duckdb', tokenLifetimeDays: 90 },
  PartnerConnectionEndpoint: endpoint,
  PartnerConnection: connection,
  PartnerConnectionCreated: { connection, replayed: true },
  PartnerConnectionPage: { items: [connection], nextCursor: null },
};
export const variants = [
  { name: 'PartnerConnectionCreated: primeira resposta com o segredo', schema: 'PartnerConnectionCreated', data: { connection, secret: 'dcpat.dGVuYW50LWE.2c7a9f3e-1b4d-4c8e-9f0a-6d5b4c3a2e1f.credential-synthetic', replayed: false } },
  { name: 'PartnerConnection: sem gateway SQL anunciado', schema: 'PartnerConnection', data: { ...connection, endpoint: null, computePool: null } },
];
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ name: schema + ' recusa objeto vazio', schema, data: {} })),
  ...Object.entries(examples).map(([schema, data]) => ({ name: schema + ': objeto fechado', schema, data: { ...data, unexpected: true } })),
  { name: 'PartnerConnectionRequest recusa validade fora de 1..366 dias', schema: 'PartnerConnectionRequest', data: { ...examples.PartnerConnectionRequest, tokenLifetimeDays: 0 } },
  { name: 'PartnerConnectionRequest recusa catálogo com maiúscula', schema: 'PartnerConnectionRequest', data: { ...examples.PartnerConnectionRequest, catalog: 'Workspace' } },
  { name: 'PartnerConnection recusa valor de token', schema: 'PartnerConnection', data: { ...connection, secret: 'credential-synthetic' } },
  { name: 'PartnerConnection recusa privilégio fora da lista', schema: 'PartnerConnection', data: { ...connection, privileges: ['ALL PRIVILEGES'] } },
  { name: 'PartnerConnection recusa estado desconhecido', schema: 'PartnerConnection', data: { ...connection, state: 'pending' } },
  { name: 'PartnerConnectionCreated recusa repetição com segredo', schema: 'PartnerConnectionCreated', data: { connection, secret: 'credential-synthetic', replayed: true } },
  { name: 'PartnerConnectPartner recusa site sem https', schema: 'PartnerConnectPartner', data: { ...partner, site: 'http://fivetran.com/signup' } },
];
export const endpoints = [
  ['get', '/v1/partner-connect/partners', 'dados', 'PartnerConnectCatalog'],
  ['get', '/v1/partner-connections', 'dados', 'PartnerConnectionPage'],
  ['post', '/v1/partner-connections', 'dados', 'PartnerConnectionCreated', 'PartnerConnectionRequest'],
  ['get', '/v1/partner-connections/{id}', 'dados', 'PartnerConnection'],
  ['delete', '/v1/partner-connections/{id}', 'dados', 'PartnerConnection'],
];
export function decorateOperation(method, path, operation) {
  if (path === '/v1/partner-connect/partners') operation.description = 'Anyone with session: Partner Connect partners of this installation, the privileges each one receives when connecting and if workspace is already connected. Never brings token.';
  if (path === '/v1/partner-connections' && method === 'get') operation.description = 'Workspace administrator only: Workspace partner connections (connected and disconnected). Never brings the token.';
  if (path === '/v1/partner-connections' && method === 'post') {
    operation.description = 'Workspace administrator (Idempotency-Key only): connects to the partner. Creates the `<PARCEIRO>_USER` service account, issues an API token with minimal scope (data and transformation) and the requested validity, grants USE CATALOG in the catalog and USE SCHEMA and SELECT in the scheme (CREATE TABLE only for intake partner), CAN USE is given in the chosen warehouse or creates `<PARCEIRO>_ENDPOINT`, and records the connection. Token comes once in this answer (secret); repetition with the same key returns replayed=true without the secret. No log, audit or URL loads the token.';
    operation.responses['200'] = { description: 'Safe repetition; secret omitted.', content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/PartnerConnectionCreated' } } } };
  }
  if (path === '/v1/partner-connections/{id}' && method === 'get') operation.description = 'Workspace administrator only: connection to the public summary (service account, privileges, JDBC/ODBC endpoint and Streaming Ingestion, partner link). Never brings the token.';
  if (path === '/v1/partner-connections/{id}' && method === 'delete') {
    operation.description = 'Workspace administrator (If-Match only with the connection ETag): disconnects. Repeats the token (no login on time), revokes the privileges granted, disables the service account and deletes the warehouse that Partner Connect created. The partner account does not change.';
    operation.responses['200'] = { ...operation.responses['204'], description: 'Disconnected; no token.' };
    delete operation.responses['204'];
  }
}
