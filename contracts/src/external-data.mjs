// DAT-248 (CAT-01, CAT-02, CAT-03, CAT-04, CAT-09): Storage and service credentials, external locations and Catalog secrets, stored on the server.
// The secret of Catalog lives in a schema (catalogo.schema.nome); the value goes to the vault and never returns.
// The secret key of an access key credentials goes to the Datacube safe and never returns in text; the answer only brings the reference.
import { arr, bool, en, id, int, literal, nullable, obj, ref, str, time, when } from './common.mjs';

const name = { type: 'string', pattern: '^[a-z0-9][a-z0-9_]{0,62}$' };
const comment = nullable(str(1024));
const roleArn = { type: 'string', pattern: '^arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]{1,512}$' };
const accessKeyId = { type: 'string', pattern: '^[A-Za-z0-9/+=_.-]{3,128}$' };
const url = { type: 'string', pattern: '^s3://[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](/[^\\s]{0,1000})?$', maxLength: 1072 };
const credentialType = en('aws_iam_role', 'access_key');
const principal = obj({ kind: en('human', 'service', 'group'), id });
// CAT-09: External metadata system types (the same as Datacube Catalog).
export const EXTERNAL_SYSTEM_TYPES = ['amazon_redshift', 'azure_synapse', 'confluent', 'databricks', 'google_bigquery', 'kafka', 'looker', 'microsoft_fabric', 'microsoft_sql_server', 'mongodb', 'mysql', 'oracle', 'other', 'postgresql', 'power_bi', 'salesforce', 'sap', 'servicenow', 'snowflake', 'tableau', 'teradata', 'workday'];
const systemType = en(...EXTERNAL_SYSTEM_TYPES);
const entityType = { type: 'string', minLength: 1, maxLength: 255, pattern: '^\\S(.*\\S)?$' };
const webUrl = { type: 'string', maxLength: 2048, pattern: '^https?://[^\\s]+$' };
const columns = arr({ type: 'string', minLength: 1, maxLength: 255 }, 0, 1000);
// External metadata (Datacube Catalog's "Create lineage relationship") lineage: connects the external object to a catalogue table or other External
// metadata. `direction` tells you where the chosen object is in relation to External Metadata: upstream (the data comes from it) or downstream (goes to it).
const tableName = { type: 'string', maxLength: 191, pattern: '^[a-z0-9][a-z0-9_]{0,62}\\.[a-z0-9][a-z0-9_]{0,62}\\.[a-z0-9][a-z0-9_]{0,62}$' };
const lineageTarget = { oneOf: [obj({ kind: literal('table'), name: tableName }), obj({ kind: literal('external_metadata'), name })] };
const columnMapping = obj({ source: { type: 'string', minLength: 1, maxLength: 255 }, target: { type: 'string', minLength: 1, maxLength: 255 } });
const lineageProperties = { type: 'object', maxProperties: 50, propertyNames: { pattern: '^[A-Za-z0-9_.:-]{1,128}$' }, additionalProperties: { type: 'string', maxLength: 1024 } };

// DAT-264 (CAT-26): S3 server compatible with the access key (Datacube does not integrate with Amazon: the person informs the address, as in Object storage).
// Without endpoint, the credentials exist, but files of an external volume covered by it are neither read nor recorded (422).
const s3Endpoint = { type: 'string', pattern: '^https?://[a-z0-9][a-z0-9.-]{0,252}(:[0-9]{1,5})?/?$', maxLength: 300 };
const s3Region = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,31}$' };
const credentialRequest = obj({ name, purpose: en('storage', 'service'), type: credentialType, roleArn, accessKeyId, secretAccessKey: str(4096), endpoint: s3Endpoint, region: s3Region, pathStyle: bool, comment, readOnly: bool }, ['roleArn', 'accessKeyId', 'secretAccessKey', 'endpoint', 'region', 'pathStyle', 'comment', 'readOnly']);
// IAM rolls: only ARN. Access key: id and secret; does not mix the two.
credentialRequest.allOf = [
  when('type', ['aws_iam_role'], { required: ['roleArn'], not: { anyOf: [{ required: ['accessKeyId'] }, { required: ['secretAccessKey'] }] } }),
  when('type', ['access_key'], { required: ['accessKeyId', 'secretAccessKey'], not: { required: ['roleArn'] } }),
  { not: { allOf: [{ properties: { type: { const: 'aws_iam_role' } } }, { anyOf: [{ required: ['endpoint'] }, { required: ['region'] }, { required: ['pathStyle'] }] }] } },
  { dependentRequired: { endpoint: ['region'], region: ['endpoint'] } },
];
// CAT-26: External volume files. Each operation runs on the isolated machine (the same S3 function as Object Storage), by the output gateway, with the
// external location credentials key taken from the safe. List and download request READ VOLUME; Send and delete, WRITE VOLUME.
// R4D (CAT-26): directory as in reference (Create directory and Delete empty folder). create_directory saves the bookmark of the folder (empty object
// finished in /); delete_directory deletes only the empty folder (not_empty if it has file or subfolder). Both of you ask for WRITE VOLUME.
const volumePath = { type: 'string', minLength: 1, maxLength: 1024, pattern: '^[^/%\\\\]([^%\\\\]*[^/%\\\\])?$' };
const volumeOutcome = en('ok', 'access_denied', 'bucket_not_found', 'endpoint_unreachable', 'tls_failed', 'bad_response', 'not_found', 'too_large', 'already_exists', 'not_empty');
export const EXTERNAL_VOLUME_MAX_WRITE = 512 * 1024;
export const EXTERNAL_VOLUME_MAX_READ = 8 * 1024 * 1024;
const volumeOperationRequest = { oneOf: [
  obj({ kind: literal('list'), path: volumePath, continuationToken: str(1024) }, ['path', 'continuationToken']),
  obj({ kind: en('read', 'delete', 'create_directory', 'delete_directory'), path: volumePath }),
  obj({ kind: literal('write'), path: volumePath, content: { type: 'string', maxLength: Math.ceil(EXTERNAL_VOLUME_MAX_WRITE / 3) * 4, pattern: '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$' }, sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' } }),
] };
const volumeFile = obj({ path: volumePath, name: str(1024), size: int(0, Number.MAX_SAFE_INTEGER), lastModified: nullable(str(40)) });
const volumeListing = obj({ path: { type: 'string', maxLength: 1024 }, folders: arr(volumePath, 0, 200), files: arr(volumeFile, 0, 200), nextToken: nullable(str(1024)) });
const volumeObject = obj({ path: volumePath, size: int(0, EXTERNAL_VOLUME_MAX_READ), sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' } });

export const schemas = {
  StorageCredentialRequest: credentialRequest,
  StorageCredential: obj({ ref: ref('ResourceRef'), name, purpose: en('storage', 'service'), type: credentialType, roleArn: nullable(roleArn), accessKeyId: nullable(accessKeyId), secretAccessKey: nullable(ref('SecretRef')), endpoint: nullable(s3Endpoint), region: nullable(s3Region), pathStyle: bool, comment, readOnly: bool, ownerSubjectId: id, createdBy: id, createdAt: time, updatedAt: time, revision: int(1), usedBy: int(0) }),
  StorageCredentialPage: obj({ items: arr(ref('StorageCredential'), 0, 200), nextCursor: nullable(str(2048)) }),
  ExternalLocationRequest: obj({ name, url, credential: name, comment, readOnly: bool }, ['comment', 'readOnly']),
  ExternalVolumeOperationRequest: volumeOperationRequest,
  ExternalVolumeOperation: obj({ ref: ref('ResourceRef'), volume: ref('ResourceRef'), kind: en('list', 'read', 'write', 'delete', 'create_directory', 'delete_directory'), path: { type: 'string', maxLength: 1024 }, state: en('queued', 'running', 'succeeded', 'failed'), outcome: nullable(volumeOutcome), listing: nullable(volumeListing), file: nullable(volumeObject), createdAt: time, revision: int(1) }),
  ExternalLocation: obj({ ref: ref('ResourceRef'), name, url, credential: name, comment, readOnly: bool, ownerSubjectId: id, createdBy: id, createdAt: time, updatedAt: time, revision: int(1) }),
  ExternalLocationPage: obj({ items: arr(ref('ExternalLocation'), 0, 200), nextCursor: nullable(str(2048)) }),
  CatalogSecretRequest: obj({ catalog: name, schema: name, name, value: str(65536), comment }, ['comment']),
  CatalogSecret: obj({ ref: ref('ResourceRef'), catalog: name, schema: name, name, fullName: str(191), value: ref('SecretRef'), comment, ownerSubjectId: id, createdBy: id, createdAt: time, updatedAt: time, revision: int(1) }),
  CatalogSecretPage: obj({ items: arr(ref('CatalogSecret'), 0, 200), nextCursor: nullable(str(2048)) }),
  // CAT-10: the installation metastore (one per tenant). Local region; storage root is the installation bucket (null without storage).
  Metastore: obj({ ref: ref('ResourceRef'), metastoreId: id, name, region: en('local'), storageRoot: nullable(str(1072)), owner: principal, admins: arr(principal, 0, 1000), createdBy: id, createdAt: time, updatedAt: time, revision: int(1),externalSharingEnabled:bool,recipientTokenLifetimeSeconds:int(1,31536000) },['externalSharingEnabled','recipientTokenLifetimeSeconds']),
  MetastoreUpdateRequest: { ...obj({ name, owner: obj({ kind: en('human', 'service', 'group'), id }), externalSharingEnabled:bool, recipientTokenLifetimeSeconds:int(1,31536000) }, ['name', 'owner','externalSharingEnabled','recipientTokenLifetimeSeconds']), minProperties: 1 },
  // CAT-09: External metadata, object of a system outside Datacube (panel, topic, table of another database) registered in the metastore for the lineage.
  ExternalMetadataRequest: obj({ name, systemType, entityType, url: nullable(webUrl), description: comment, columns }, ['url', 'description', 'columns']),
  ExternalMetadata: obj({ ref: ref('ResourceRef'), name, systemType, entityType, url: nullable(webUrl), description: comment, columns, ownerSubjectId: id, createdBy: id, createdAt: time, updatedAt: time, revision: int(1) }),
  ExternalMetadataPage: obj({ items: arr(ref('ExternalMetadata'), 0, 200), nextCursor: nullable(str(2048)) }),
  // Column: `source` is the column on the side of where the data comes from and `target` is the column on the side to which it goes (the External Metadata or the object chosen, according to direction).
  ExternalLineageRequest: obj({ direction: en('upstream', 'downstream'), target: lineageTarget, columnMappings: arr(columnMapping, 0, 1000), properties: lineageProperties }, ['columnMappings', 'properties']),
  ExternalLineage: obj({ id, externalMetadata: name, direction: en('upstream', 'downstream'), target: lineageTarget, columnMappings: arr(columnMapping, 0, 1000), properties: lineageProperties, createdBy: id, createdAt: time }),
  ExternalLineagePage: obj({ items: arr(ref('ExternalLineage'), 0, 1000) }),
};

const r = (kind, value) => ({ tenantId: 'tenant-a', workspaceId: 'ws-1', kind, id: value, version: '1' });
const now = '2026-11-02T12:00:00Z';
const roleRequest = { name: 'landing_role', purpose: 'storage', type: 'aws_iam_role', roleArn: 'arn:aws:iam::123456789012:role/datacube-landing', comment: 'Landing bucket', readOnly: false };
const keyRequest = { name: 'archive_keys', purpose: 'storage', type: 'access_key', accessKeyId: 'AKIAEXEMPLO0000000', secretAccessKey: 'exemplo-nao-real', endpoint: 'https://s3.us-east-1.amazonaws.com', region: 'us-east-1', pathStyle: false, comment: null, readOnly: true };
const credential = { ref: r('storage-credential', 'cred-1'), name: 'archive_keys', purpose: 'storage', type: 'access_key', roleArn: null, accessKeyId: 'AKIAEXEMPLO0000000', secretAccessKey: { provider: 'local', id: 'storage-credential-cred-1', revision: '1' }, endpoint: 'https://s3.us-east-1.amazonaws.com', region: 'us-east-1', pathStyle: false, comment: null, readOnly: true, ownerSubjectId: 'ana', createdBy: 'ana', createdAt: now, updatedAt: now, revision: 1, usedBy: 1 };
const secret = { ref: r('catalog-secret', 'sec-1'), catalog: 'main', schema: 'sales', name: 'api_token', fullName: 'main.sales.api_token', value: { provider: 'local', id: 'catalog-secret-sec-1', revision: '1' }, comment: null, ownerSubjectId: 'ana', createdBy: 'ana', createdAt: now, updatedAt: now, revision: 1 };
const metastore = { ref: r('metastore', 'ms-1'), metastoreId: 'ms-1', name: 'metastore_local', region: 'local', storageRoot: 's3://datacube', owner: { kind: 'group', id: 'admin' }, admins: [{ kind: 'group', id: 'admin' }, { kind: 'human', id: 'ana' }], createdBy: 'ana', createdAt: now, updatedAt: now, revision: 1 };
const externalMetadata = { ref: r('external-metadata', 'xm-1'), name: 'sales_dashboard', systemType: 'tableau', entityType: 'Dashboard', url: 'https://bi.example.invalid/views/sales', description: null, columns: ['region', 'revenue'], ownerSubjectId: 'ana', createdBy: 'ana', createdAt: now, updatedAt: now, revision: 1 };
const externalLineage = { id: 'xl-1', externalMetadata: 'sales_dashboard', direction: 'upstream', target: { kind: 'table', name: 'main.sales.orders' }, columnMappings: [{ source: 'region', target: 'region' }], properties: { refresh: 'daily' }, createdBy: 'ana', createdAt: now };
const volumeOperation = { ref: r('external-volume-operation', 'xvop-1'), volume: r('volume', 'vol-1'), kind: 'list', path: 'raw', state: 'succeeded', outcome: 'ok', listing: { path: 'raw', folders: ['raw/2026'], files: [{ path: 'raw/orders.csv', name: 'orders.csv', size: 1200, lastModified: '2026-11-02T10:00:00Z' }], nextToken: null }, file: null, createdAt: '2026-11-02T10:00:00Z', revision: 1 };
const location = { ref: r('external-location', 'loc-1'), name: 'archive', url: 's3://archive-example/raw', credential: 'archive_keys', comment: null, readOnly: false, ownerSubjectId: 'ana', createdBy: 'ana', createdAt: now, updatedAt: now, revision: 1 };

export const examples = {
  StorageCredentialRequest: keyRequest, StorageCredential: credential, StorageCredentialPage: { items: [credential], nextCursor: null },
  ExternalLocationRequest: { name: 'archive', url: 's3://archive-example/raw', credential: 'archive_keys', comment: null, readOnly: false }, ExternalLocation: location, ExternalLocationPage: { items: [location], nextCursor: null },
  ExternalVolumeOperationRequest: { kind: 'write', path: 'raw/orders.csv', content: 'aWQscmVnaW9uCjEsc3VsCg==', sha256: '1c42f356cf5f416890706ad9bb647f8e8d83b8dc89a98ab0e127d2c077f96d78' }, ExternalVolumeOperation: volumeOperation,
  CatalogSecretRequest: { catalog: 'main', schema: 'sales', name: 'api_token', value: 'exemplo-nao-real', comment: null }, CatalogSecret: secret, CatalogSecretPage: { items: [secret], nextCursor: null },
  Metastore: metastore, MetastoreUpdateRequest: { owner: { kind: 'human', id: 'ana' } },
  ExternalMetadataRequest: { name: 'sales_dashboard', systemType: 'tableau', entityType: 'Dashboard', url: 'https://bi.example.invalid/views/sales', description: null, columns: ['region', 'revenue'] }, ExternalMetadata: externalMetadata, ExternalMetadataPage: { items: [externalMetadata], nextCursor: null },
  ExternalLineageRequest: { direction: 'upstream', target: { kind: 'table', name: 'main.sales.orders' }, columnMappings: [{ source: 'region', target: 'region' }], properties: { refresh: 'daily' } }, ExternalLineage: externalLineage, ExternalLineagePage: { items: [externalLineage] },
};
export const rejected = [
  ...Object.entries(examples).map(([schema, data]) => ({ name: `${schema}: objeto fechado`, schema, data: { ...data, unexpected: true } })),
  { name: 'credencial IAM sem ARN', schema: 'StorageCredentialRequest', data: { ...roleRequest, roleArn: undefined } },
  { name: 'credencial IAM com chave de acesso', schema: 'StorageCredentialRequest', data: { ...roleRequest, accessKeyId: 'AKIAEXEMPLO0000000' } },
  { name: 'chave de acesso sem segredo', schema: 'StorageCredentialRequest', data: { ...keyRequest, secretAccessKey: undefined } },
  { name: 'nome com maiúscula', schema: 'StorageCredentialRequest', data: { ...keyRequest, name: 'Archive' } },
  { name: 'credencial IAM com endpoint', schema: 'StorageCredentialRequest', data: { ...roleRequest, endpoint: 'https://s3.us-east-1.amazonaws.com', region: 'us-east-1' } },
  { name: 'endpoint sem região', schema: 'StorageCredentialRequest', data: { ...keyRequest, region: undefined } },
  { name: 'endpoint com caminho', schema: 'StorageCredentialRequest', data: { ...keyRequest, endpoint: 'https://s3.example.com/bucket' } },
  { name: 'arquivo do volume com caminho absoluto', schema: 'ExternalVolumeOperationRequest', data: { kind: 'read', path: '/raw/orders.csv' } },
  { name: 'envio sem conteúdo', schema: 'ExternalVolumeOperationRequest', data: { kind: 'write', path: 'raw/orders.csv', sha256: 'a'.repeat(64) } },
  { name: 'listagem com conteúdo', schema: 'ExternalVolumeOperationRequest', data: { kind: 'list', path: 'raw', content: 'AA==' } },
  { name: 'operação de tipo desconhecido', schema: 'ExternalVolumeOperationRequest', data: { kind: 'move', path: 'raw/a.csv' } },
  { name: 'pasta com conteúdo', schema: 'ExternalVolumeOperationRequest', data: { kind: 'create_directory', path: 'raw/novos', content: 'AA==' } },
  { name: 'pasta sem caminho', schema: 'ExternalVolumeOperationRequest', data: { kind: 'delete_directory' } },
  { name: 'URL fora de s3://', schema: 'ExternalLocationRequest', data: { name: 'archive', url: 'https://archive-example/raw', credential: 'archive_keys' } },
  { name: 'segredo sem valor', schema: 'CatalogSecretRequest', data: { catalog: 'main', schema: 'sales', name: 'api_token', value: '' } },
  { name: 'segredo que devolve o texto', schema: 'CatalogSecret', data: { ...secret, value: 'texto' } },
  { name: 'metastore sem mudança', schema: 'MetastoreUpdateRequest', data: {} },
  { name: 'metastore em outra região', schema: 'Metastore', data: { ...metastore, region: 'us-east-1' } },
  { name: 'external metadata de sistema desconhecido', schema: 'ExternalMetadataRequest', data: { name: 'x', systemType: 'excel', entityType: 'Sheet' } },
  { name: 'external metadata sem tipo de entidade', schema: 'ExternalMetadataRequest', data: { name: 'x', systemType: 'tableau', entityType: ' ' } },
  { name: 'external metadata com URL fora de http(s)', schema: 'ExternalMetadataRequest', data: { name: 'x', systemType: 'tableau', entityType: 'Dashboard', url: 'javascript:alert(1)' } },
  { name: 'linhagem externa sem direção', schema: 'ExternalLineageRequest', data: { target: { kind: 'table', name: 'main.sales.orders' } } },
  { name: 'linhagem externa com tabela sem catálogo', schema: 'ExternalLineageRequest', data: { direction: 'upstream', target: { kind: 'table', name: 'sales.orders' } } },
  { name: 'linhagem externa para tipo desconhecido', schema: 'ExternalLineageRequest', data: { direction: 'upstream', target: { kind: 'model', name: 'churn' } } },
  { name: 'linhagem externa com propriedade não textual', schema: 'ExternalLineageRequest', data: { direction: 'downstream', target: { kind: 'external_metadata', name: 'orders_topic' }, properties: { n: 1 } } },
].map(item => ({ ...item, data: JSON.parse(JSON.stringify(item.data)) }));
export const endpoints = [
  ['get', '/v1/storage-credentials', 'dados', 'StorageCredentialPage'], ['post', '/v1/storage-credentials', 'dados', 'StorageCredential', 'StorageCredentialRequest'],
  ['get', '/v1/storage-credentials/{name}', 'dados', 'StorageCredential'], ['delete', '/v1/storage-credentials/{name}', 'dados', 'StorageCredential'],
  ['get', '/v1/external-locations', 'dados', 'ExternalLocationPage'], ['post', '/v1/external-locations', 'dados', 'ExternalLocation', 'ExternalLocationRequest'],
  ['get', '/v1/external-locations/{name}', 'dados', 'ExternalLocation'], ['delete', '/v1/external-locations/{name}', 'dados', 'ExternalLocation'],
  ['get', '/v1/catalog-secrets', 'dados', 'CatalogSecretPage'], ['post', '/v1/catalog-secrets', 'dados', 'CatalogSecret', 'CatalogSecretRequest'],
  ['get', '/v1/catalog-secrets/{id}', 'dados', 'CatalogSecret'], ['delete', '/v1/catalog-secrets/{id}', 'dados', 'CatalogSecret'],
  ['get', '/v1/metastore', 'dados', 'Metastore'], ['patch', '/v1/metastore', 'dados', 'Metastore', 'MetastoreUpdateRequest'],
  ['get', '/v1/external-metadata', 'dados', 'ExternalMetadataPage'], ['post', '/v1/external-metadata', 'dados', 'ExternalMetadata', 'ExternalMetadataRequest'],
  ['get', '/v1/external-metadata/{name}', 'dados', 'ExternalMetadata'], ['delete', '/v1/external-metadata/{name}', 'dados', 'ExternalMetadata'],
  ['get', '/v1/external-metadata/{name}/lineage', 'dados', 'ExternalLineagePage'], ['post', '/v1/external-metadata/{name}/lineage', 'dados', 'ExternalLineage', 'ExternalLineageRequest'],
  ['delete', '/v1/external-metadata/{name}/lineage/{id}', 'dados', 'ExternalLineage'],
  ['post', '/v1/volumes/{id}/external-operations', 'dados', 'ExternalVolumeOperation', 'ExternalVolumeOperationRequest'],
  ['get', '/v1/volumes/{id}/external-operations/{operationId}', 'dados', 'ExternalVolumeOperation'],
  ['get', '/v1/volumes/{id}/external-operations/{operationId}/content', 'dados', 'ExternalVolumeOperation'],
];
export function decorateOperation(method, path, operation) {
  if (path === '/v1/metastore') {
    if (method === 'patch') { operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }); operation.description = 'Change the metastore name or owner (current metastore owner or admin), with If-Match from the review. Owner starts administering metastore.'; }
    else operation.description = 'The installation metastore: one by tenant, created at first reading with the admin group as owner. Any member reads; admins are the owner and admin group of the default workspace.';
    return;
  }
  if (path.startsWith('/v1/volumes/{id}/external-operations')) {
    if (method === 'post') {
      operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
      operation.responses['202'] = { ...operation.responses['201'], description: 'Operation permitted on the isolated machine; follow GET /v1/volumes/{id}/external-operations/{operationId}.', headers: { ...operation.responses['201'].headers, Location: { schema: { type: 'string' }, description: 'Operation monitor.' } }, links: { status: { operationId: 'get__v1_volumes_id_external_operations_operationId_', parameters: { id: '$request.path.id', operationId: '$response.body#/ref/id' } } } };
      delete operation.responses['201'];
      operation.description = `External Volume Files (CAT-26): List and download request READ VOLUME; send and delete, WRITE VOLUME (403; no read, 404). Wheels on the isolated machine, with the S3 function of Object storage, the output gateway and the external location passkey taken from the safe; the API does not open network. The path is relative to volume (without / at first, without .. and without %); which is out of volume is refused (400). Sending up to ${EXTERNAL_VOLUME_MAX_WRITE / 1024} KiB by file (the inlet ceiling of an execution) and reading up to ${EXTERNAL_VOLUME_MAX_READ / 1048576} MiB. Credential without endpoint S3 answers 422.`;
    }
    if (path.endsWith('/content')) {
      operation.responses['200'] = { description: 'Bytes of the downloaded file, with SHA-256 in X-Content-SHA256. Only those who asked once; then temporary exits the staging. READ VOLUME is checked again.', headers: { 'X-Content-SHA256': { schema: { type: 'string' } } }, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } };
    } else if (method === 'get') operation.description = 'Operation status. Only those who requested see the result (listing or file); READ VOLUME is checked again.';
    return;
  }
  if (path.startsWith('/v1/external-metadata/{name}/lineage')) {
    if (method === 'get') operation.description = 'Linee links of External Metadata (who reads the record). Link to a table or other External Metadata that one does not read is left out without counting.';
    if (method === 'post') { operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }); operation.description = 'Create lineage relationship: Whoever administers External metadata connects a table (upstream asks for reading of it; downstream asks for writing) or other External metadata that reads. Mapped columns need to exist on both sides.'; }
    if (method === 'delete') { operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }); operation.responses['204'] = { description: 'Connection removed by those who administer External Metadata; without reading answers 404.' }; delete operation.responses['200']; }
    return;
  }
  if (!path.startsWith('/v1/storage-credentials') && !path.startsWith('/v1/external-locations') && !path.startsWith('/v1/catalog-secrets') && !path.startsWith('/v1/external-metadata')) return;
  if (path === '/v1/catalog-secrets' && method === 'get') operation.parameters.push({ name: 'catalog', in: 'query', required: true, schema: name }, { name: 'schema', in: 'query', required: true, schema: name });
  if (method === 'get' && !path.includes('{name}') && !path.includes('{id}')) operation.parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 100 } });
  if (method === 'delete') {
    operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    operation.responses['204'] = { description: path.startsWith('/v1/catalog-secrets') ? 'Deleted by the owner or admin of the metastore, with If-Match of the revision and Idempotency-Key; revision in the safe is revoked. No reading answers 404.' : 'Deleted by the owner or by metastore admin, with If-Match of the review and Idempotency-Key. Credential in use by an external location answers 409; no reading answers 404.' };
    delete operation.responses['200'];
  }
  if (method === 'post') operation.description = path.endsWith('storage-credentials')
    ? 'Creates storage or service (purpose) credentials, metastore admin only. The secret key goes to the Datacube safe and the answer only brings the reference; closed safe answers 503.'
    : path.endsWith('catalog-secrets')
      ? 'Creates the secret in schema (who can write in schema). The value goes to the Datacube safe and the answer only brings the reference; closed safe answers 503. Rename the schema takes the secret together; erasing the schema requires force and repealing the secrets.'
      : path.endsWith('external-metadata')
        ? 'Registers an external system object (External Metadata), metastore admin only. Owner starts to read and manage the record.'
        : 'Creates external location (admin of the metastore or owner of the credentials). Owner starts to read, manage and use location.';
}
