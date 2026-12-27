// Object storage (S3-compatible) through the real API (contract: ObjectStorageConnectionRequest, ObjectStorageConnection, ObjectStorageOperation).
// Every read of the bucket runs on the isolated execution machine; this module only asks for it and follows the operation. The secret key is typed once,
// sent as text, kept in the vault by the server and never returned (only a reference).
import {request, change, pagePath, segment, fetchFile} from '../real/api.js';
import {phrase, t} from '../core/i18n.js';

export const ENDPOINT = /^https?:\/\/[a-z0-9][a-z0-9.-]{0,252}(:[0-9]{1,5})?\/?$/;
export const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
export const REGION = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
export const ACCESS_KEY = /^[A-Za-z0-9/+=_.-]{3,128}$/;
export const FILE_TYPE = /\.(csv|tsv|tab|parquet|json|jsonl|ndjson|xlsx|xlsm|txt|xml|avro)$/i;
export const MAX_FILES = 50;
// The file connector's format from the object name, the same rule as the server (formatOfKey): the upload formats, TSV as tab-separated CSV,
// JSON Lines and JSON arrays as json.
const NAME_FORMATS = [['csv', /\.(csv|tsv|tab)$/], ['parquet', /\.parquet$/], ['json', /\.(json|jsonl|ndjson)$/], ['xlsx', /\.(xlsx|xlsm)$/], ['text', /\.txt$/], ['xml', /\.xml$/], ['avro', /\.avro$/]];
export const formatOfName = name => { const l = String(name).toLowerCase(); return NAME_FORMATS.find(([, suffix]) => suffix.test(l))?.[0] ?? null; };
export const SCHEDULES = Object.freeze([['', phrase('Read once')], ['15m', phrase('Every 15 minutes')], ['hourly', phrase('Every hour')], ['daily', phrase('Every day')], ['weekly', phrase('Every week')]]);
export const operationEnded = op => ['succeeded', 'failed'].includes(op?.state);

export function connectionBody({name, endpoint, region, bucket, accessKeyId, secretAccessKey, pathStyle}) {
  const title = String(name ?? '').trim();
  if (!title || title.length > 256) throw new Error(phrase('Enter a connection name with up to 256 characters.'));
  const url = String(endpoint ?? '').trim();
  if (!ENDPOINT.test(url)) throw new Error('Enter the endpoint as a web address with no path, for example https://s3.us-east-1.amazonaws.com.');
  const area = String(region ?? '').trim();
  if (!REGION.test(area)) throw new Error(phrase('Enter the region, for example us-east-1 (use auto for Cloudflare R2).'));
  const bucketName = String(bucket ?? '').trim();
  if (!BUCKET.test(bucketName) || bucketName.includes('..')) throw new Error(phrase('Enter the bucket name in lowercase letters, numbers, dots and hyphens.'));
  const key = String(accessKeyId ?? '').trim();
  if (!ACCESS_KEY.test(key)) throw new Error(phrase('Enter the access key.'));
  const secret = String(secretAccessKey ?? '');
  if (!secret) throw new Error(phrase('Enter the secret key.'));
  if (secret.length > 4096) throw new Error(phrase('The secret key is limited to 4096 characters.'));
  return {name: title, endpoint: url, region: area, bucket: bucketName, accessKeyId: key, secretAccessKey: secret, pathStyle: pathStyle === true};
}
// One friendly sentence per outcome the isolated machine reports. Never the server's own text or a technical code.
export const OUTCOME_TEXT = Object.freeze({
  access_denied: phrase('The bucket refused these credentials. Check the access key and the secret key, and that the key can read this bucket.'),
  bucket_not_found: phrase('This bucket was not found. Check the bucket name, the region and the endpoint.'),
  endpoint_unreachable: phrase('Datacube could not reach the storage server. Check the endpoint address, that the server is online, and that it is on a network Datacube can reach.'),
  tls_failed: phrase('A secure connection to the storage server could not be established. Check the endpoint address and its certificate.'),
  bad_response: phrase('The storage server answered, but not in a way this screen understands. Check that it is S3-compatible, that the region is right and, for MinIO, that path-style is on.'),
  not_found: phrase('This file is no longer in the bucket.'),
  too_large: phrase('This file is larger than the limit for one file.'),
  get unsupported_format() { return t('ingestion.formatNotSupported'); },
});
export const outcomeText = op => OUTCOME_TEXT[op?.outcome] ?? phrase('The operation did not finish. Try again.');
export function objectStorageError(error) {
  if (error?.status === 503) return phrase('Object storage connections are not turned on in this installation. An administrator must enable the external connectors.');
  if (error?.status === 403) return phrase('You do not have permission to use Object storage connections.');
  if (error?.status === 422) return phrase('The server cannot use this endpoint. Check the address.');
  return error?.message || phrase('The server did not confirm the action.');
}
const base = id => `/v1/object-storage-connections/${segment(id)}`;
const row = c => ({id: c.ref.id, name: c.name, endpoint: c.endpoint, region: c.region, bucket: c.bucket, accessKeyId: c.accessKeyId, pathStyle: c.pathStyle, revision: c.revision});
export const objectStorage = {
  async list(signal) {
    const items = []; let cursor;
    for (let n = 0; n < 10; n++) {
      const body = (await request(pagePath('/v1/object-storage-connections', cursor, 100), {signal})).body;
      if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible connection page.'));
      items.push(...body.items); cursor = body.nextCursor; if (!cursor) break;
    }
    return items.map(row);
  },
  async create(fields) { const done = await change('/v1/object-storage-connections', {body: connectionBody(fields)}); return row(done.body); },
  test(connection) { return this.run(connection, 'test', {}); },
  browse(connection, prefix, token) { return this.run(connection, 'list', {...(prefix ? {prefix} : {}), ...(token ? {continuationToken: token} : {})}); },
  // head: only the start of the file (up to 512 KiB) comes back, enough to propose the columns; the whole file is read by the server (ingest).
  fetch(connection, key, head = true) { return this.run(connection, 'fetch', {key, ...(head ? {head: true} : {})}); },
  async ingest(connection, body) { return (await change(`${base(connection.id)}/ingest`, {body, etag: `"${connection.revision}"`, fresh: true})).body; },
  async ingestion(id, signal) { return (await request(`/v1/object-storage-ingestions/${segment(id)}`, {signal})).body; },
  async createSchedule(body) { return (await change('/v1/object-storage-schedules', {body, fresh: true})).body; },
  async schedules() { return (await request(pagePath('/v1/object-storage-schedules', undefined, 100))).body.items; },
  async setSchedule(id, action) { return (await change(`/v1/object-storage-schedules/${segment(id)}/${action}`, {body: {}, fresh: true})).body; },
  async run(connection, kind, body) { return (await change(`${base(connection.id)}/${kind}`, {body, etag: `"${connection.revision}"`, fresh: true})).body; },
  async operation(id, signal) { return (await request(`/v1/object-storage-operations/${segment(id)}`, {signal})).body; },
  // Follows the operation until it ends (3 minutes at most) and returns it.
  async finish(op, signal) {
    let current = op;
    for (let n = 0; n < 120 && !operationEnded(current); n++) {
      await new Promise(resolve => setTimeout(resolve, n < 5 ? 600 : 1500));
      if (signal?.aborted) throw new Error(phrase('Canceled.'));
      current = await this.operation(current.ref.id, signal);
    }
    if (!operationEnded(current)) throw new Error(phrase('This is taking longer than expected. Try again in a moment.'));
    return current;
  },
  async content(op, name) { const {blob} = await fetchFile(`/v1/object-storage-operations/${segment(op.ref.id)}/content`); return new File([blob], name, {type: blob.type}); },
};
