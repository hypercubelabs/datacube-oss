// Credentials and external locations of the Catalog through the real API (contract: StorageCredentialRequest, StorageCredential,
// ExternalLocationRequest, ExternalLocation and their pages). The secret access key is typed in the form and sent once; the server
// keeps it in the vault and only a reference (SecretRef) comes back. Deletes carry If-Match with the revision and an Idempotency-Key.
import {request, pagePath} from '../real/api.js';
import {phrase, t} from '../core/i18n.js';

export const OBJECT_NAME = /^[a-z0-9][a-z0-9_]{0,62}$/;
export const ROLE_ARN = /^arn:aws:iam::[0-9]{12}:role\/[A-Za-z0-9+=,.@_/-]{1,512}$/;
export const ACCESS_KEY_ID = /^[A-Za-z0-9/+=_.-]{3,128}$/;
export const S3_URL = /^s3:\/\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](\/\S{0,1000})?$/;
// CAT-26: the S3 server of an access key credential (the endpoint, with an optional port, and the region). With them the files of external
// volumes covered by the credential are listed, read, written and deleted; without them the credential is only registered.
export const S3_ENDPOINT = /^https?:\/\/[a-z0-9][a-z0-9.-]{0,252}(:[0-9]{1,5})?\/?$/;
export const S3_REGION = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
export const CREDENTIAL_TYPES = Object.freeze({aws_iam_role: 'AWS IAM Role', access_key: phrase('Access key')});
// External metadata (CAT-09): the system types of the contract, with the names shown in the list and the dialog.
export const SYSTEM_TYPES = Object.freeze({amazon_redshift: phrase('Amazon Redshift'), azure_synapse: 'Azure Synapse', confluent: 'Confluent', databricks: 'Databricks', google_bigquery: phrase('Google BigQuery'), kafka: 'Kafka', looker: 'Looker', microsoft_fabric: 'Microsoft Fabric', microsoft_sql_server: 'Microsoft SQL Server', mongodb: 'MongoDB', mysql: 'MySQL', oracle: 'Oracle', other: phrase('Other'), postgresql: 'PostgreSQL', power_bi: 'Power BI', salesforce: 'Salesforce', sap: 'SAP', servicenow: 'ServiceNow', snowflake: phrase('Snowflake'), tableau: 'Tableau', teradata: phrase('Teradata'), workday: 'Workday'});
export const WEB_URL = /^https?:\/\/\S+$/;
const MAX_PAGES = 20;
const note = value => { const text = String(value ?? '').trim(); if (text.length > 1024) throw new Error(phrase('The comment can have up to 1024 characters.')); return text || null; };
const objectName = (value, what) => { const name = String(value ?? '').trim(); if (!OBJECT_NAME.test(name)) throw new Error(phrase`Enter the ${what} name in lowercase letters, numbers and underscores, starting with a letter or number (up to 63 characters).`); return name; };

export function credentialBody({name, purpose = 'storage', type, roleArn, accessKeyId, secretAccessKey, endpoint, region, pathStyle, comment, readOnly}) {
  if (!['storage', 'service'].includes(purpose)) throw new Error(phrase('Choose the credential purpose.'));
  if (!Object.hasOwn(CREDENTIAL_TYPES, type)) throw new Error(phrase('Choose the credential type.'));
  const body = {name: objectName(name, 'credential'), purpose, type, comment: note(comment), readOnly: !!readOnly};
  if (type === 'aws_iam_role') {
    const arn = String(roleArn ?? '').trim();
    if (!ROLE_ARN.test(arn)) throw new Error(phrase('Enter the IAM role ARN (for example arn:aws:iam::123456789012:role/name).'));
    return {...body, roleArn: arn};
  }
  const keyId = String(accessKeyId ?? '').trim(), secret = String(secretAccessKey ?? '');
  if (!ACCESS_KEY_ID.test(keyId)) throw new Error(phrase('Enter the access key ID.'));
  if (!secret || secret.length > 4096) throw new Error(phrase('Enter the secret access key (up to 4096 characters).'));
  const server = String(endpoint ?? '').trim().toLowerCase(), place = String(region ?? '').trim();
  if (!server && !place) return {...body, accessKeyId: keyId, secretAccessKey: secret};
  if (!S3_ENDPOINT.test(server)) throw new Error(t('externalData.badEndpoint'));
  if (!S3_REGION.test(place)) throw new Error(t('externalData.badRegion'));
  return {...body, accessKeyId: keyId, secretAccessKey: secret, endpoint: server.replace(/\/$/, ''), region: place, pathStyle: !!pathStyle};
}
export function locationBody({name, url, credential, comment, readOnly}) {
  const path = String(url ?? '').trim();
  if (!S3_URL.test(path)) throw new Error(phrase('Enter the URL as s3://bucket/path.'));
  if (!credential) throw new Error(phrase('Choose a storage credential.'));
  return {name: objectName(name, 'external location'), url: path, credential: objectName(credential, 'credential'), comment: note(comment), readOnly: !!readOnly};
}
/** Body of Create external metadata. Columns: one name per line (or separated by commas). */
export function metadataBody({name, systemType, entityType, url, description, columns}) {
  if (!Object.hasOwn(SYSTEM_TYPES, systemType)) throw new Error(phrase('Choose the system type.'));
  const entity = String(entityType ?? '').trim();
  if (!entity || entity.length > 255) throw new Error(phrase('Enter the entity type (for example Dashboard or Topic, up to 255 characters).'));
  const link = String(url ?? '').trim();
  if (link && (!WEB_URL.test(link) || link.length > 2048)) throw new Error('Enter the URL as http:// or https://.');
  const names = String(columns ?? '').split(/[\n,]/).map(value => value.trim()).filter(Boolean);
  if (names.length > 1000 || names.some(value => value.length > 255)) throw new Error(phrase('Enter up to 1000 columns of up to 255 characters.'));
  const text = String(description ?? '').trim();
  if (text.length > 1024) throw new Error(phrase('The description can have up to 1024 characters.'));
  return {name: objectName(name, 'external metadata'), systemType, entityType: entity, url: link || null, description: text || null, columns: [...new Set(names)]};
}
const nameSegment = name => { if (!OBJECT_NAME.test(String(name ?? ''))) throw new Error(phrase('Invalid name.')); return encodeURIComponent(name); };
async function all(path) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const {body} = await request(pagePath(path, cursor, 200));
    items.push(...body.items);
    if (!body.nextCursor) return items;
    cursor = body.nextCursor;
  }
  return items;
}
const withEtag = ({body, etag}) => ({...body, etag: etag || `"${body.revision}"`});

function resource(path) {
  return {
    list: () => all(path),
    async get(name) { return withEtag(await request(`${path}/${nameSegment(name)}`)); },
    // key: one Idempotency-Key per dialog, so a retry after an interrupted connection never creates twice.
    async create(body, key) { return withEtag(await request(path, {method: 'POST', body, key})); },
    async remove(item, key) { await request(`${path}/${nameSegment(item.name)}`, {method: 'DELETE', key, etag: item.etag || `"${item.revision}"`}); },
  };
}
// Lineage of an external metadata object ("Create lineage relationship"): the related object is a table (catalog.schema.table) or another
// external metadata; direction says where the related object sits (upstream: data comes from it; downstream: data goes to it).
export const TABLE_NAME = /^[a-z0-9][a-z0-9_]{0,62}\.[a-z0-9][a-z0-9_]{0,62}\.[a-z0-9][a-z0-9_]{0,62}$/;
const PROPERTY_KEY = /^[A-Za-z0-9_.:-]{1,128}$/;
/** Body of Create lineage relationship. Column mappings: one per line, "source, target" (source is the side the data comes from). Properties: a JSON object of text values. */
export function lineageBody({direction, kind, table, metadata, columnMappings, properties}) {
  if (!['upstream', 'downstream'].includes(direction)) throw new Error(t('externalLineage.chooseDirection'));
  let target;
  if (kind === 'table') {
    const name = String(table ?? '').trim();
    if (!TABLE_NAME.test(name)) throw new Error(t('externalLineage.tableInvalid'));
    target = {kind, name};
  } else if (kind === 'external_metadata') {
    if (!OBJECT_NAME.test(String(metadata ?? ''))) throw new Error(t('externalLineage.metadataInvalid'));
    target = {kind, name: metadata};
  } else throw new Error(t('externalLineage.chooseObjectType'));
  const mappings = String(columnMappings ?? '').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const parts = line.split(/\s*(?:,|->)\s*/);
    if (parts.length !== 2 || !parts[0] || !parts[1] || parts.some(part => part.length > 255)) throw new Error(t('externalLineage.mappingInvalid', {line}));
    return {source: parts[0], target: parts[1]};
  });
  if (mappings.length > 1000) throw new Error(t('externalLineage.mappingInvalid', {line: mappings.length}));
  const text = String(properties ?? '').trim();
  let props = {};
  if (text) {
    try { props = JSON.parse(text); } catch { throw new Error(t('externalLineage.propertiesInvalid')); }
    if (!props || typeof props !== 'object' || Array.isArray(props) || Object.keys(props).length > 50 || Object.entries(props).some(([key, value]) => !PROPERTY_KEY.test(key) || typeof value !== 'string' || value.length > 1024)) throw new Error(t('externalLineage.propertiesInvalid'));
  }
  return {direction, target, ...(mappings.length ? {columnMappings: mappings} : {}), ...(Object.keys(props).length ? {properties: props} : {})};
}
export const lineageApi = {
  async list(name) { return (await request(`/v1/external-metadata/${nameSegment(name)}/lineage`)).body.items; },
  async create(name, body, key) { return (await request(`/v1/external-metadata/${nameSegment(name)}/lineage`, {method: 'POST', body, key})).body; },
  async remove(name, id, key) { await request(`/v1/external-metadata/${nameSegment(name)}/lineage/${encodeURIComponent(id)}`, {method: 'DELETE', key}); },
};
export function lineageError(error) {
  const field = error?.details?.[0]?.field;
  if (error?.status === 400 && field === 'target') return t('externalLineage.targetRefused');
  if (error?.status === 400 && field === 'columnMappings') return t('externalLineage.columnsRefused');
  if (error?.status === 409) return t('externalLineage.exists');
  if (error?.status === 403) return t('externalLineage.forbidden');
  return externalDataError(error);
}
export const credentialsApi = resource('/v1/storage-credentials');
export const locationsApi = resource('/v1/external-locations');
export const metadataApi = resource('/v1/external-metadata');
export function externalDataError(error) {
  const field = error?.details?.[0]?.field;
  if (error?.status === 403) return phrase('You do not have permission to do this. Ask a metastore admin.');
  if (error?.status === 404) return phrase('It no longer exists or you do not have access to it.');
  // A credential used by an external location, or a location used by a schema's managed location or an external volume (CAT-19, CAT-26).
  if (error?.status === 409 && field === 'usedBy') return t('externalStorage.inUse');
  if (error?.status === 409 && field === 'url') return phrase('An external location already uses this URL.');
  if (error?.status === 409 && field === 'name') return phrase('This name is already in use.');
  if (error?.status === 409) return phrase('It changed since you opened it. Reload and try again.');
  if (error?.status === 400 && field === 'credential') return phrase('Choose a storage credential you can use.');
  if (error?.status === 503) return phrase('The secrets vault of this installation is not configured, so the secret access key cannot be stored.');
  return error?.message || phrase('The request failed.');
}
