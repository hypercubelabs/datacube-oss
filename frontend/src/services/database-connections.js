// PostgreSQL and MySQL connectors through the real API (contract: DatabaseConnectionRequest, DatabaseConnection, DatabaseOperation,
// DatabaseSchemaPage, DatabaseTablePage, DatabaseIngestionRequest). The password is typed in the form and sent once as text; the server
// keeps it in the vault and never returns more than a reference (SecretRef). Changing it is PUT .../password.
import {request, change, pagePath, segment} from '../real/api.js';
import {phrase, t} from '../core/i18n.js';

export const DRIVERS = Object.freeze({postgresql: {label: 'PostgreSQL', port: 5432}, mysql: {label: 'MySQL', port: 3306}, sqlserver: {get label(){return t('ingestion.source.sqlServer');}, port: 1433}, oracle: {get label(){return t('ingestion.source.oracle');}, port: 1521}, redshift: {get label(){return t('ingestion.source.redshift');}, port: 5439}, synapse: {get label(){return t('ingestion.source.synapse');}, port: 1433}, snowflake: {get label(){return t('ingestion.source.snowflake');}, port: 443, saas: true}, bigquery: {get label(){return t('ingestion.source.bigquery');}, port: 443, saas: true}, teradata: {get label(){return t('ingestion.source.teradata');}, port: 443, vendor: true}, odata: {get label(){return t('ingestion.source.odata');}, port: 443}});
// Redshift (PostgreSQL wire) and Synapse (QL Server TDS) use existing drivers: real up to customer credentials (DAT-248, slice 5).
// Snowflake and BigQuery (slice 6) speak HTTPS via gateway by domain: the host is derived from the server (account/project); the credentials are the password,
// the private key PEM of the key pair or the JSON of the service account, sent once and stored in the vault.
export const SOURCE_IDS = Object.freeze({'datacube-postgresql': 'postgresql', 'datacube-mysql': 'mysql', 'datacube-sql-server': 'sqlserver', 'datacube-oracle-database': 'oracle', 'datacube-amazon-redshift': 'redshift', 'datacube-azure-synapse-analytics': 'synapse', 'datacube-snowflake': 'snowflake', 'datacube-google-bigquery': 'bigquery', 'datacube-teradata': 'teradata', 'community-odata': 'odata'});
export const FEDERATION_DRIVERS = Object.freeze(['postgresql', 'mysql', 'sqlserver', 'oracle', 'redshift', 'synapse', 'snowflake', 'bigquery', 'teradata']);
// Teradata (CON-03): the teradatasql driver is licensed by Teradata and cannot be shipped with Datacube. The administrator installs it; GET /v1/database-drivers
// says whether it is there. Until then the card stays unavailable and shows the reason and the administrator's step. Host, port (the TLS port, 443 by default) and user are typed as in any database.
export const VENDOR_DRIVERS = Object.freeze(['teradata']);
export const SAAS_DRIVERS = Object.freeze(['snowflake', 'bigquery']);
export const AUTH_KINDS = Object.freeze({snowflake: ['key_pair', 'password'], bigquery: ['service_account_json']});
export const SNOWFLAKE_ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}(\.[A-Za-z0-9][A-Za-z0-9_-]{0,62}){0,3}$/;
export const GCP_PROJECT = /^([a-z0-9][a-z0-9.-]{0,62}:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
export const HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/;
export const TARGET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export const WATERMARK_TYPES = ['integer', 'decimal', 'timestamp'];
export const operationEnded = op => ['succeeded', 'failed'].includes(op?.state);

export function passwordBody(password, auth = 'password') {
  const text = String(password ?? '');
  if (!text) throw new Error(auth === 'key_pair' ? t('ingestion.saas.enterPrivateKey') : auth === 'service_account_json' ? t('ingestion.saas.enterServiceAccount') : phrase('Enter the password.'));
  if (text.length > 16384) throw new Error(phrase('The credential is limited to 16384 characters.'));
  // Only form, never value in message: private key PEM without password; JSON service account from Google.
  if (auth === 'key_pair' && (!/-----BEGIN (RSA |EC )?PRIVATE KEY-----[\s\S]+-----END (RSA |EC )?PRIVATE KEY-----\s*$/.test(text) || /ENCRYPTED/.test(text))) throw new Error(t('ingestion.saas.enterPrivateKey'));
  if (auth === 'service_account_json') {
    let info = null;
    try { info = JSON.parse(text); } catch { info = null; }
    if (!info || typeof info !== 'object' || info.type !== 'service_account' || typeof info.client_email !== 'string' || typeof info.private_key !== 'string' || info.token_uri !== 'https://oauth2.googleapis.com/token') throw new Error(t('ingestion.saas.enterServiceAccount'));
  }
  return {password: text};
}
// Editing a classic connection: the same checks as creating it; a blank password keeps the saved one (the field is left out, never sent empty).
export function updateBody({name, driver, host, port, database, username, password}) {
  const {name: title, host: server, port: number, database: db, username: user} = connectionBody({name, driver, host, port, database, username, password: String(password ?? '') || 'keep'});
  return {name: title, host: server, port: number, database: db, username: user, ...(String(password ?? '') ? {password: String(password)} : {})};
}
export function connectionBody({name, driver, host, port, database, username, password, secret, account, warehouse, role, auth}) {
  if (!FEDERATION_DRIVERS.includes(driver)) throw new Error(t('ingestion.source.chooseDatabase'));
  const title = String(name ?? '').trim();
  if (!title || title.length > 256) throw new Error(phrase('Enter a connection name with up to 256 characters.'));
  const saas = SAAS_DRIVERS.includes(driver), kind = saas ? String(auth ?? AUTH_KINDS[driver][0]) : 'password';
  if (saas && !AUTH_KINDS[driver].includes(kind)) throw new Error(t('ingestion.source.chooseDatabase'));
  let secretValue;
  if (secret) {
    const ref = {provider: String(secret.provider ?? '').trim(), id: String(secret.id ?? '').trim(), revision: String(secret.revision ?? '').trim()};
    if (![ref.provider, ref.id, ref.revision].every(part => ID.test(part))) throw new Error(phrase('Enter the password secret as provider, id and revision.'));
    secretValue = ref;
  } else secretValue = passwordBody(password, kind).password;
  if (driver === 'snowflake') {
    const id = String(account ?? '').trim();
    if (!SNOWFLAKE_ACCOUNT.test(id)) throw new Error(t('ingestion.saas.enterAccount'));
    for (const [label, value] of [['database', database], ['user', username]]) if (!String(value ?? '').trim() || String(value).length > 128) throw new Error(phrase`Enter the ${label} (up to 128 characters).`);
    const optional = {};
    for (const [key, value] of [['warehouse', warehouse], ['role', role]]) { const text = String(value ?? '').trim(); if (text) { if (text.length > 256) throw new Error(phrase`The ${key} is limited to 256 characters.`); optional[key] = text; } }
    return {name: title, driver, account: id, database: String(database).trim(), username: String(username).trim(), auth: kind, ...optional, password: secretValue};
  }
  if (driver === 'bigquery') {
    const project = String(database ?? '').trim();
    if (!GCP_PROJECT.test(project)) throw new Error(t('ingestion.saas.enterProject'));
    return {name: title, driver, database: project, auth: kind, password: secretValue};
  }
  const server = String(host ?? '').trim();
  if (!HOST.test(server)) throw new Error(phrase('Enter the host in lowercase letters, numbers, dots and hyphens (for example db.internal).'));
  const number = Number(port);
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error(phrase('Enter a port between 1 and 65535.'));
  for (const [label, value] of [['database', database], ['user', username]]) if (!String(value ?? '').trim() || String(value).length > 128) throw new Error(phrase`Enter the ${label} (up to 128 characters).`);
  return {name: title, driver, host: server, port: number, database: String(database).trim(), username: String(username).trim(), password: secretValue};
}
export function ingestionBody({schema, table, target, mode, watermarkColumn}) {
  if (!schema || !table) throw new Error(phrase('Choose the table to ingest.'));
  for (const [label, value] of [['catalog', target?.catalog], ['schema', target?.schema], ['table', target?.table]]) if (!TARGET_NAME.test(value ?? '')) throw new Error(phrase`Destination ${label}: use letters, numbers and underscores, starting with a letter or underscore.`);
  if (!['full', 'incremental'].includes(mode)) throw new Error(phrase('Choose full or incremental.'));
  if (mode === 'incremental' && !watermarkColumn) throw new Error(phrase('Choose the column that grows with new rows.'));
  return {sourceSchema: schema, sourceTable: table, target: {catalog: target.catalog, schema: target.schema, table: target.table}, mode, ...(mode === 'incremental' ? {watermarkColumn} : {})};
}
// A table name of the source as a table name of the destination: lowercase, only letters, numbers and underscores.
export const suggestedName = name => { const text = String(name).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, ''); return TARGET_NAME.test(text) ? text.slice(0, 63) : 't_' + text.slice(0, 60); };
export const watermarkColumns = table => (table?.columns ?? []).filter(column => WATERMARK_TYPES.includes(column.type) && column.nullable === false);
export const opLabel = state => ({queued: phrase('Queued'), running: phrase('Running'), succeeded: phrase('Succeeded'), failed: phrase('Failed')})[state] ?? String(state);
const FAILURES = {rows_limit: phrase('The table has more rows than one read accepts: 500,000 (100,000 on Redshift). Nothing was saved. Split it into smaller tables at the source and read each one.'), snapshot_unconfirmed: phrase('The rows were read but the table snapshot was not confirmed. Nothing advanced; run it again.'), execution_failed: phrase('The read failed (check the connection, the table size up to 500,000 rows and 16 MB, and the destination).'),
  credential_missing: phrase('The connection has no usable credential. Set it again.'), credential_rejected: phrase('The provider rejected the credential.'), account_not_found: phrase('The account or project was not found at the provider.'),
  egress_denied: phrase('The destination was refused by the egress gate (name did not resolve to a public address).'), provider_unreachable: phrase('The provider did not answer in time.'), driver_unavailable: phrase('The driver for this connector is not installed in the worker runtime.')};
export const databaseDrivers = {async list(signal) { const body = (await request('/v1/database-drivers', {signal})).body; if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible driver list.')); return body.items; }};
/** The card of a vendor driver: null when the driver is installed (or unknown), otherwise why it is unavailable and what the administrator does. */
export function driverNotice(status) {
  if (!status || status.state === 'installed') return null;
  const accepted = (status.accepted ?? []).map(item => `${item.version} (SHA-256 ${item.wheelSha256})`).join(', ');
  return {reason: t('ingestion.vendor.reason.' + (status.reason ?? 'not_installed')), step: t('ingestion.vendor.step').replace('{versions}', accepted)};
}
// Classic databases say why the connection failed in one sentence naming what to check; the connection supplies the host, port and database.
const CLASSIC_FAILURES = ['credential_rejected', 'database_not_found', 'provider_unreachable', 'egress_denied', 'tls_failed', 'tls_required'];
export const failureText = (code, connection) => {
  if (CLASSIC_FAILURES.includes(code) && connection) return t('dbc.fail.' + code, {host: connection.host, port: connection.port, database: connection.database});
  // With the connection there is no host or database to name: a generic sentence, never one with empty blanks.
  if (code === 'database_not_found' || code.startsWith('tls_')) return t('dbc.fail.' + code + '.generic');
  return FAILURES[code] ?? phrase('It failed.');
};

// What the server says when the connectors are off or a refusal comes with a reason.
export function connectorUnavailable(error) { return [404, 501, 503].includes(error?.status); }
export function connectorError(error) {
  const fields = Array.isArray(error?.details) ? error.details : [];
  if (error?.status === 403 && fields.some(item => item.field === 'host')) return t('externalData.foreignCatalog.hostDenied');
  if (error?.status === 403) return phrase('You do not have permission to use database connections.');
  if (error?.status === 409 && error.code === 'revision_conflict') return phrase('The connection changed. Reload and try again.');
  if (error?.status === 409) return phrase('This step is not ready yet: test the connection first, or the destination table already exists.');
  if (error?.status === 422) return phrase('The server cannot do this with the given settings.');
  const where = fields.length ? ' (' + fields.map(item => `${item.field}: ${item.reason}`).join('; ') + ')' : '';
  return ([error?.status, error?.code, error?.message].filter(Boolean).join(' · ') + where) || phrase('The server did not confirm the action.');
}

const row = body => ({id: body.ref.id, ref: body.ref, name: body.name, driver: body.driver, host: body.host, port: body.port, database: body.database, username: body.username ?? '', secret: body.password, revision: body.revision, createdAt: body.createdAt, account: body.account ?? '', warehouse: body.warehouse ?? '', role: body.role ?? '', auth: body.auth ?? 'password'});
const page = async (path, cursor, signal, what) => {
  const body = (await request(pagePath(path, cursor, 100), {signal})).body;
  if (!body || !Array.isArray(body.items)) throw new Error(phrase`The server returned an incompatible ${what} page.`);
  return body;
};
export function tabularConnections(prefix, {mapRow = row, bodyOf = connectionBody} = {}) {
const collection = `/v1/${prefix}-connections`, operations = `/v1/${prefix}-ingestions`, schedules = `/v1/${prefix}-schedules`;
const base = id => `${collection}/${segment(id)}`;
return {
  async list(signal) {
    const items = []; let cursor;
    for (let n = 0; n < 10; n++) { const body = await page(collection, cursor, signal, 'connection'); items.push(...body.items); cursor = body.nextCursor; if (!cursor) break; }
    return items.map(mapRow);
  },
  async get(id, signal) { const found = await request(base(id), {signal}); return {...mapRow(found.body), etag: found.etag}; },
  async create(fields) { const done = await change(collection, {body: bodyOf(fields)}); return {...mapRow(done.body), etag: done.etag}; },
  // The new password replaces the old one; the connection keeps working with the same id. If-Match is the connection's ETag.
  async changePassword(connection, password) { const done = await change(`${base(connection.id)}/password`, {method: 'PUT', body: passwordBody(password, connection.auth), etag: connection.etag}); return {...mapRow(done.body), etag: done.etag}; },
  // PATCH keeps the id; If-Match is the connection's ETag. The server raises the revision, so the earlier test stops counting.
  async update(connection, fields) { const done = await change(base(connection.id), {method: 'PATCH', body: updateBody({...fields, driver: connection.driver}), etag: connection.etag}); return {...mapRow(done.body), etag: done.etag}; },
  async test(id, etag) { const done = await change(`${base(id)}/test`, {body: {}, etag}); return done.body; },
  async schemas(id, signal) { const items = []; let cursor; for (let n = 0; n < 5; n++) { const body = await page(`${base(id)}/schemas`, cursor, signal, 'schema'); items.push(...body.items); cursor = body.nextCursor; if (!cursor) break; } return items; },
  async tables(id, schema, signal) {
    const items = []; let cursor;
    for (let n = 0; n < 10; n++) { const body = (await request(pagePath(`${base(id)}/tables`, cursor, 100) + '&schema=' + encodeURIComponent(schema), {signal})).body; if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible table page.')); items.push(...body.items); cursor = body.nextCursor; if (!cursor) break; }
    return items;
  },
  async ingest(id, fields, etag) { const done = await change(`${base(id)}/ingestions`, {body: ingestionBody(fields), etag}); return done.body; },
  async operation(id, signal) { return (await request(`${operations}/${segment(id)}`, {signal})).body; },
  async schedule(connection, fields, every) { return (await change(schedules, {body:{connection:connection.id,ingestion:ingestionBody(fields),every},fresh:true})).body; },
  async schedules(signal) { return (await request(pagePath(schedules,undefined,100),{signal})).body; },
  async getSchedule(id) { return (await request(`${schedules}/${segment(id)}`)).body; },
  async setSchedule(schedule, action) { return (await change(`${schedules}/${segment(schedule.ref.id)}/${action}`,{body:{},etag:`"${schedule.revision}"`,fresh:true})).body; },
};
}
export const databaseConnections = tabularConnections('database');
