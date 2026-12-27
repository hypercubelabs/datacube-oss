import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';
// DAT-145 — Object storage (S3 compatible): connection, test, navigation and reading of a file by the isolated machine.
const endpoint = { type: 'string', pattern: '^https?://[a-z0-9][a-z0-9.-]{0,252}(:[0-9]{1,5})?/?$', maxLength: 300 };
const region = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,31}$' };
const bucket = { type: 'string', pattern: '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$' };
const accessKeyId = { type: 'string', pattern: '^[A-Za-z0-9/+=_.-]{3,128}$' };
const secretText = { type: 'string', minLength: 1, maxLength: 4096 };
const outcome = en('ok', 'access_denied', 'bucket_not_found', 'endpoint_unreachable', 'tls_failed', 'bad_response', 'not_found', 'too_large', 'unsupported_format');
export const schemas = {
  ObjectStorageConnectionRequest: obj({ name: str(256), endpoint, region, bucket, accessKeyId, secretAccessKey: { oneOf: [ref('SecretRef'), secretText] }, pathStyle: bool }, ['pathStyle']),
  ObjectStorageConnection: obj({ ref: ref('ResourceRef'), name: str(256), endpoint, region, bucket, accessKeyId, secretAccessKey: ref('SecretRef'), pathStyle: bool, ownerSubjectId: id, revision: int(1), createdAt: time }),
  ObjectStorageConnectionPage: obj({ items: arr(ref('ObjectStorageConnection'), 0, 100), nextCursor: nullable(str(2048)) }),
  ObjectStorageTestRequest: obj({}),
  ObjectStorageListRequest: obj({ prefix: { type: 'string', maxLength: 1024 }, continuationToken: str(1024) }, ['prefix', 'continuationToken']),
  // head: only the beginning of the file (up to 512 KiB), for the previous columns; the entire file goes to the server by direct reading (ObjectStorageIngestRequest).
  ObjectStorageFetchRequest: obj({ key: str(1024), head: bool }, ['head']),
  ObjectStorageEntry: obj({ key: str(1024), name: str(1024), size: int(0, Number.MAX_SAFE_INTEGER), lastModified: nullable(str(40)), etag: nullable(str(128)) }, ['etag']),
  ObjectStorageListing: obj({ prefix: { type: 'string', maxLength: 1024 }, folders: arr(str(1024), 0, 200), files: arr(ref('ObjectStorageEntry'), 0, 200), nextToken: nullable(str(1024)) }),
  ObjectStorageFetched: obj({ key: str(1024), size: int(0, 1048576), sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }, format: en('csv', 'parquet', 'json', 'xlsx', 'text', 'xml', 'avro'), truncated: bool }, ['truncated']),
  ObjectStorageOperation: obj({ ref: ref('ResourceRef'), connection: ref('ResourceRef'), kind: en('test', 'list', 'fetch'), state: en('queued', 'running', 'succeeded', 'failed'), run: ref('ResourceRef'), revision: int(1), outcome: nullable(outcome), listing: nullable(ref('ObjectStorageListing')), fetched: nullable(ref('ObjectStorageFetched')), createdAt: time }),
  // DAT-147: direct reading on the server (several files or a prefix), progress and schedule.
  ObjectStorageIngestRequest: obj({ connector: id, keys: arr(str(1024), 1, 50), prefix: { type: 'string', maxLength: 1024 } }, ['keys', 'prefix']),
  ObjectStorageIngestFile: obj({ key: str(1024), size: nullable(int(0, Number.MAX_SAFE_INTEGER)), state: en('pending', 'reading', 'read', 'skipped', 'failed', 'refused'), detail: nullable(str(300)), ingestion: nullable(ref('ResourceRef')), ingestionState: nullable(en('validating', 'drift_pending', 'publishing', 'published', 'duplicate', 'discarded', 'rejected', 'failed')) }),
  ObjectStorageIngestion: obj({
    ref: ref('ResourceRef'), connection: ref('ResourceRef'), connector: ref('ResourceRef'), schedule: nullable(ref('ResourceRef')), state: en('reading', 'checking', 'publishing', 'done', 'refused', 'failed'),
    source: obj({ kind: en('keys', 'prefix'), prefix: nullable({ type: 'string', maxLength: 1024 }) }),
    progress: obj({ filesTotal: int(0, 100000), filesRead: int(0, 100000), filesSkipped: int(0, 100000), filesFailed: int(0, 100000), bytesTotal: int(0, Number.MAX_SAFE_INTEGER), bytesRead: int(0, Number.MAX_SAFE_INTEGER), maxFileBytes: int(1, Number.MAX_SAFE_INTEGER) }),
    files: arr(ref('ObjectStorageIngestFile'), 0, 500),
    refusal: nullable(obj({ reason: en('schema_mismatch', 'file_too_large', 'too_many_files', 'file_failed', 'format_mismatch'), message: str(500), files: arr(obj({ key: str(1024), detail: str(300) }), 0, 500) })),
    revision: int(1), createdAt: time, updatedAt: time }),
  ObjectStorageScheduleRequest: obj({ connection: id, connector: id, prefix: { type: 'string', maxLength: 1024 }, every: en('15m', 'hourly', 'daily', 'weekly') }),
  ObjectStorageSchedule: obj({ ref: ref('ResourceRef'), connection: ref('ResourceRef'), connector: ref('ResourceRef'), prefix: { type: 'string', maxLength: 1024 }, every: en('15m', 'hourly', 'daily', 'weekly'), state: en('active', 'paused'), nextRunAt: time, lastRunAt: nullable(time), lastIngestion: nullable(ref('ResourceRef')), revision: int(1), createdAt: time }),
  ObjectStorageSchedulePage: obj({ items: arr(ref('ObjectStorageSchedule'), 0, 100), nextCursor: nullable(str(2048)) }),
};
const r = (kind, id) => ({ tenantId: 'tenant-a', workspaceId: 'ws-1', kind, id, version: '1' });
const request = { name: 'Arquivos de vendas', endpoint: 'https://s3.us-east-1.amazonaws.com', region: 'us-east-1', bucket: 'vendas-exemplo', accessKeyId: 'AKIAEXEMPLO0000000', secretAccessKey: { provider: 'local', id: 'source-objects', revision: '1' }, pathStyle: false };
const connection = { ref: r('object-storage-connection', 'objconn-1'), ...request, ownerSubjectId: 'ana', revision: 1, createdAt: '2026-10-30T12:00:00Z' };
const listing = { prefix: '2026/', folders: ['2026/10/'], files: [{ key: '2026/vendas.csv', name: 'vendas.csv', size: 1200, lastModified: '2026-10-29T10:00:00Z' }], nextToken: null };
const operation = { ref: r('object-storage-operation', 'objop-1'), connection: connection.ref, kind: 'list', state: 'succeeded', run: r('run', 'run-1'), revision: 1, outcome: 'ok', listing, fetched: null, createdAt: '2026-10-30T12:00:00Z' };
const ingestion = { ref: r('object-storage-ingestion', 'objing-1'), connection: connection.ref, connector: r('connector', 'conn-1'), schedule: null, state: 'reading', source: { kind: 'prefix', prefix: '2026/' }, progress: { filesTotal: 3, filesRead: 1, filesSkipped: 0, filesFailed: 0, bytesTotal: 3600, bytesRead: 1200, maxFileBytes: 16777216 }, files: [{ key: '2026/vendas.csv', size: 1200, state: 'read', detail: null, ingestion: r('ingestion', 'imp-1'), ingestionState: 'validating' }], refusal: null, revision: 1, createdAt: '2026-10-30T12:00:00Z', updatedAt: '2026-10-30T12:00:00Z' };
const schedule = { ref: r('object-storage-schedule', 'objsch-1'), connection: connection.ref, connector: ingestion.connector, prefix: '2026/', every: 'daily', state: 'active', nextRunAt: '2026-10-31T12:00:00Z', lastRunAt: null, lastIngestion: null, revision: 1, createdAt: '2026-10-30T12:00:00Z' };
export const examples = {
  ObjectStorageConnectionRequest: request, ObjectStorageConnection: connection, ObjectStorageConnectionPage: { items: [connection], nextCursor: null }, ObjectStorageTestRequest: {},
  ObjectStorageListRequest: { prefix: '2026/' }, ObjectStorageFetchRequest: { key: '2026/vendas.csv' }, ObjectStorageEntry: listing.files[0], ObjectStorageListing: listing,
  ObjectStorageFetched: { key: '2026/vendas.csv', size: 1200, sha256: 'a'.repeat(64), format: 'csv' }, ObjectStorageOperation: operation,
  ObjectStorageIngestRequest: { connector: 'conn-1', prefix: '2026/' }, ObjectStorageIngestFile: ingestion.files[0], ObjectStorageIngestion: ingestion,
  ObjectStorageScheduleRequest: { connection: 'objconn-1', connector: 'conn-1', prefix: '2026/', every: 'daily' }, ObjectStorageSchedule: schedule, ObjectStorageSchedulePage: { items: [schedule], nextCursor: null },
};
export const rejected = [
  ...Object.entries(examples).map(([schema, data]) => ({ name: `${schema}: objeto fechado`, schema, data: { ...data, unexpected: true } })),
  { name: 'segredo vazio', schema: 'ObjectStorageConnectionRequest', data: { ...request, secretAccessKey: '' } },
  { name: 'endpoint com caminho', schema: 'ObjectStorageConnectionRequest', data: { ...request, endpoint: 'https://s3.example.com/outro' } },
  { name: 'endpoint sem protocolo', schema: 'ObjectStorageConnectionRequest', data: { ...request, endpoint: 's3.example.com' } },
  { name: 'bucket inválido', schema: 'ObjectStorageConnectionRequest', data: { ...request, bucket: 'Bucket_Maiusculo' } },
  { name: 'chave de objeto vazia', schema: 'ObjectStorageFetchRequest', data: { key: '' } },
  { name: 'lista vazia de chaves', schema: 'ObjectStorageIngestRequest', data: { connector: 'conn-1', keys: [] } },
  { name: 'agenda com intervalo desconhecido', schema: 'ObjectStorageScheduleRequest', data: { connection: 'objconn-1', connector: 'conn-1', prefix: '', every: 'minutely' } },
];
export const endpoints = [
  ['get', '/v1/object-storage-connections', 'dados', 'ObjectStorageConnectionPage'], ['post', '/v1/object-storage-connections', 'dados', 'ObjectStorageConnection', 'ObjectStorageConnectionRequest'],
  ['get', '/v1/object-storage-connections/{id}', 'dados', 'ObjectStorageConnection'], ['post', '/v1/object-storage-connections/{id}/test', 'dados', 'ObjectStorageOperation', 'ObjectStorageTestRequest'],
  ['post', '/v1/object-storage-connections/{id}/list', 'dados', 'ObjectStorageOperation', 'ObjectStorageListRequest'], ['post', '/v1/object-storage-connections/{id}/fetch', 'dados', 'ObjectStorageOperation', 'ObjectStorageFetchRequest'],
  ['get', '/v1/object-storage-operations/{id}', 'dados', 'ObjectStorageOperation'], ['get', '/v1/object-storage-operations/{id}/content', 'dados', 'ObjectStorageFetched'],
  ['post', '/v1/object-storage-connections/{id}/ingest', 'dados', 'ObjectStorageIngestion', 'ObjectStorageIngestRequest'], ['get', '/v1/object-storage-ingestions/{id}', 'dados', 'ObjectStorageIngestion'],
  ['post', '/v1/connectors/{id}/start-objects', 'dados', 'ObjectStorageIngestion', 'ConnectorStartRequest'],
  ['get', '/v1/object-storage-schedules', 'dados', 'ObjectStorageSchedulePage'], ['post', '/v1/object-storage-schedules', 'dados', 'ObjectStorageSchedule', 'ObjectStorageScheduleRequest'],
  ['post', '/v1/object-storage-schedules/{id}/pause', 'dados', 'ObjectStorageSchedule', 'ObjectStorageTestRequest'], ['post', '/v1/object-storage-schedules/{id}/resume', 'dados', 'ObjectStorageSchedule', 'ObjectStorageTestRequest'],
];
export function decorateOperation(method, path, operation) {
  if (path === '/v1/connectors/{id}/start-objects') {
    const created=operation.responses['201'];
    operation.responses['202']={...created,description:'Reading of the selection of objects registered for the subject, with monitor in Location.',headers:{...created.headers,Location:{schema:{type:'string',format:'uri-reference'}}},links:{status:{operationId:'get__v1_object_storage_ingestions_id_',parameters:{id:'$response.body#/ref/id'}}}};
    operation.responses['204']={description:'Accessible connector without previous selection of subject objects. Use file stream.'};
    delete operation.responses['201'];
    return;
  }
  if (!path.startsWith('/v1/object-storage-')) return;
  if (method === 'get' && path === '/v1/object-storage-schedules') operation.parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } });
  if (method === 'get' && path === '/v1/object-storage-connections') operation.parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } });
  if (method === 'post' && path.startsWith('/v1/object-storage-connections/') && path.includes('/{id}/')) {
    operation.responses['202'] = { ...operation.responses['201'], description: path.endsWith('/ingest') ? 'Read allowed; progress in /v1/object-storage-ingestions/{id}.' : 'Execution allowed on the isolated machine; monitor in /v1/object-storage-operations/{id}.', links: { status: { operationId: path.endsWith('/ingest') ? 'get__v1_object_storage_ingestions_id_' : 'get__v1_object_storage_operations_id_', parameters: { id: '$response.body#/ref/id' } } }, headers: { ...operation.responses['201'].headers, Location: { schema: { type: 'string' } } } };
    delete operation.responses['201'];
  }
  if (path.endsWith('/content')) operation.responses['200'] = { description: 'Bytes of the read file (CSV or Parquet, up to 512 KiB), with SHA-256 in X-Content-SHA256. Only the person you asked reads once; then the temporary file is deleted.', headers: { 'X-Content-SHA256': { schema: { type: 'string' } } }, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } };
  if (method === 'post' && path === '/v1/object-storage-connections') operation.description = 'Creates the connection. secretAccessKey accepts the typed text (the server saves in the safe and saves only the reference) or an existing SecretRef; the answer always brings the reference, never the text. Works with Amazon S3, Cloudflare R2, MinIO, Google Cloud Storage (interoperability), Backblaze B2 and Wasabi.';
  if (path.endsWith('/ingest')) operation.description = 'Reads the chosen files (or all of the chosen ones from a prefix) directly on the server, by the isolated host, and saves them to internal storage without going through the browser. Files need to have the same schema; those that differ are rejected together with the list. Follow GET /v1/object-storage-ingestions/{id}.';
  if (path.endsWith('/test') || path.endsWith('/list') || path.endsWith('/fetch')) operation.description = 'Reading runs on the isolated machine, via the output gateway, only to the server of this connection. The API does not open network connection.';
}
