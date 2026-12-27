// Iceberg's REST catalog client (Polaris): client credentials token OAuth2, table reading and commit (`POST
// .../tables/{tabela}` with requirements and updates). Only the publisher needs; the creation of tables is from the engine.
// Snapshot Ids are integers up to 64 bits in Iceberg: JavaScript would lose accuracy above 2^53, so reading
// turns 16-digit integers or more into text before JSON.parse, and writing uses JSON.rawJSON to return the number.
import { registerSecret } from '@datacube/telemetry';
import type { TableIdentifier } from './naming.ts';

export interface PolarisCredential {
  clientId: string;
  clientSecret: string;
}

export interface PolarisOptions {
  /** Origin of Polaris (door 8181), no way. */
  endpoint: string;
  /** Catalog name Polaris (see `prefix` of the REST routes). */
  catalog: string;
  /** Realm (Polaris-Realm head). POLARIS pattern. */
  realm?: string;
  credential: () => PolarisCredential | Promise<PolarisCredential>;
  /** Limit of each request, in ms. Standard 15 000. */
  timeoutMs?: number;
  now?: () => number;
}

export class PolarisError extends Error {
  readonly status: number | null;
  readonly code: string;
  constructor(operation: string, status: number | null, code: string) {
    super(`Polaris ${operation}: ${status === null ? code : `${status} ${code}`}`);
    this.name = 'PolarisError';
    this.status = status;
    this.code = code;
  }
}

export interface IcebergSnapshot {
  id: string;
  parentId: string | null;
  sequenceNumber: number;
  timestampMs: number;
  manifestList: string;
  summary: Record<string, string>;
  schemaId: number | null;
}

export interface LoadedTable {
  properties?: Record<string,string>;
  uuid: string;
  /** Base location of the table (s3://bucket/...), which is where the engine credentials and the reading one reach. */
  location: string;
  metadataLocation: string;
  currentSchemaId: number;
  /** Snapshot pointed by ref `main` (null = table without published snapshot). */
  mainSnapshotId: string | null;
  snapshots: IcebergSnapshot[];
}

/** Update and requirement in Iceberg REST format; large ids enter as `bigint` and exit as raw number. */
export type RestObject = Record<string, unknown>;

export type CommitOutcome =
  | { outcome: 'committed'; table: LoadedTable }
  /** 409: some requirement failed (the pointer was not where it was expected). */
  | { outcome: 'conflict' }
  /** No reliable response (network, time out, 5xx): commit may or may not have happened. */
  | { outcome: 'unknown' };

/** JSON.parse that keeps long integers (16+ digits) as text; the rest passes as it came. */
export function parseIcebergJson(text: string): unknown {
  return JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|(?<![\d.eE])(-?\d{16,})(?![\d.eE])/g, (token, big: string | undefined) => (big === undefined ? token : `"${big}"`)));
}

const rawJSON = (JSON as unknown as { rawJSON?: (text: string) => object }).rawJSON;

/** Iceberg's whole (Snapshotid) for the commit body: raw number, without passing through `Number`. */
export function icebergInteger(value: string): object {
  if (!/^-?(0|[1-9][0-9]{0,18})$/.test(value)) throw new RangeError('invalid integer');
  if (typeof rawJSON !== 'function') throw new Error('JSON.rawJSON unavailable in this Node');
  return rawJSON(value);
}

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const asText = (value: unknown): string | null => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : null);

function snapshotOf(value: unknown): IcebergSnapshot | null {
  const raw = asRecord(value);
  const id = asText(raw['snapshot-id']);
  if (id === null) return null;
  const summary: Record<string, string> = {};
  for (const [name, entry] of Object.entries(asRecord(raw.summary))) if (typeof entry === 'string') summary[name] = entry;
  return {
    id,
    parentId: asText(raw['parent-snapshot-id']),
    sequenceNumber: Number(raw['sequence-number'] ?? 0),
    timestampMs: Number(raw['timestamp-ms'] ?? 0),
    manifestList: typeof raw['manifest-list'] === 'string' ? raw['manifest-list'] : '',
    summary,
    schemaId: typeof raw['schema-id'] === 'number' ? raw['schema-id'] : null,
  };
}

/** LoadTableResult -> LoadedTable response. Incomplete response is error (never presumed pointer). */
export function tableOf(body: unknown): LoadedTable {
  const result = asRecord(body);
  const metadata = asRecord(result.metadata);
  const uuid = metadata['table-uuid'];
  const location = metadata.location;
  if (typeof uuid !== 'string' || typeof location !== 'string') throw new PolarisError('LoadTable', null, 'MalformedResponse');
  const snapshots = (Array.isArray(metadata.snapshots) ? metadata.snapshots : []).map(snapshotOf).filter((snapshot): snapshot is IcebergSnapshot => snapshot !== null);
  const main = asRecord(asRecord(metadata.refs).main);
  return {
    uuid,
    location,
    metadataLocation: typeof result['metadata-location'] === 'string' ? result['metadata-location'] : '',
    currentSchemaId: Number(metadata['current-schema-id'] ?? 0),
    mainSnapshotId: asText(main['snapshot-id']),
    snapshots,
    properties: Object.fromEntries(Object.entries(asRecord(metadata.properties)).filter((entry):entry is [string,string]=>typeof entry[1]==='string')),
  };
}

export class PolarisClient {
  private readonly base: string;
  private readonly catalog: string;
  private readonly realm: string;
  private readonly credential: PolarisOptions['credential'];
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(options: PolarisOptions) {
    const endpoint = new URL(options.endpoint);
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new RangeError('endpoint needs to be http or https');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(options.catalog)) throw new RangeError('Invalid catalog name');
    this.base = endpoint.origin;
    this.catalog = options.catalog;
    this.realm = options.realm ?? 'POLARIS';
    this.credential = options.credential;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.now = options.now ?? (() => Date.now());
  }

  private async authorization(force = false, deadline?: number): Promise<string> {
    if (!force && this.token && this.token.expiresAt > this.now() + 30_000) return `Bearer ${this.token.value}`;
    const credential = await this.credential();
    registerSecret(credential.clientSecret);
    const body = new URLSearchParams({ grant_type: 'client_credentials', scope: 'PRINCIPAL_ROLE:ALL', client_id: credential.clientId, client_secret: credential.clientSecret });
    let response: Response;
    try {
      response = await fetch(`${this.base}/api/catalog/v1/oauth/tokens`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'polaris-realm': this.realm }, body, signal: this.signal(deadline), redirect: 'error' });
    } catch {
      throw new PolarisError('Token', null, 'Network');
    }
    const parsed = asRecord(await response.json().catch(() => ({})));
    if (!response.ok || typeof parsed.access_token !== 'string') throw new PolarisError('Token', response.status, 'Unauthorized');
    // Access token: temporary, registered in the writing only by validity (more slack), not forever.
    const lifeMs = Number(parsed.expires_in ?? 300) * 1000;
    // Closed failure: token that the writing cannot record (record on hard limit) is not used.
    if (!registerSecret(parsed.access_token, { ttlMs: lifeMs + 10 * 60_000 })) throw new PolarisError('Token', null, 'RedactionRegistryFull');
    this.token = { value: parsed.access_token, expiresAt: this.now() + lifeMs };
    return `Bearer ${this.token.value}`;
  }

  /** Limit of attempt: the smallest between the client's default and the time remaining from the deadline (Winned: Time error, nothing is sent). */
  private signal(deadline?: number): AbortSignal {
    const remaining = deadline === undefined ? Infinity : deadline - Date.now();
    if (remaining <= 0) throw new PolarisError('Deadline', null, 'Timeout');
    return AbortSignal.timeout(Math.max(1, Math.min(this.timeoutMs, remaining)));
  }

  private tablePath(table: TableIdentifier): string {
    const levels = table.namespace.map(encodeURIComponent).join('%1F');
    return `${this.base}/api/catalog/v1/${encodeURIComponent(this.catalog)}/namespaces/${levels}/tables/${encodeURIComponent(table.name)}`;
  }

  private async call(operation: string, method: 'GET' | 'POST' | 'DELETE', url: string, body?: string, deadline?: number): Promise<{ status: number; text: string }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: Response;
      try {
        response = await fetch(url, {
          method,
          headers: { authorization: await this.authorization(attempt > 0, deadline), 'polaris-realm': this.realm, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body }),
          signal: this.signal(deadline),
          redirect: 'error',
        });
      } catch (error) {
        if (error instanceof PolarisError) throw error;
        throw new PolarisError(operation, null, error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError') ? 'Timeout' : 'Network');
      }
      // Token won or revoked in the middle: a second attempt with new token.
      if (response.status === 401 && attempt === 0) {
        await response.arrayBuffer();
        continue;
      }
      return { status: response.status, text: await response.text() };
    }
    throw new PolarisError(operation, 401, 'Unauthorized');
  }

  /** The table, or null if it (or namespace) does not exist. */
  async loadTable(table: TableIdentifier, options: { deadline?: number } = {}): Promise<LoadedTable | null> {
    const { status, text } = await this.call('LoadTable', 'GET', this.tablePath(table), undefined, options.deadline);
    if (status === 404) return null;
    if (status !== 200) throw new PolarisError('LoadTable', status, 'Error');
    return tableOf(parseIcebergJson(text));
  }

  /**
   * * Removes the table from the catalog (DropTable without purge: delete the files is called by the person who knows the prefix). Returns false when
   * the table (or namespace) no longer existed. Used by the restorate to remove from Polaris what the delete ledger says was deleted.
   */
  async dropTable(table: TableIdentifier, options: { deadline?: number } = {}): Promise<boolean> {
    const { status } = await this.call('DropTable', 'DELETE', `${this.tablePath(table)}?purgeRequested=false`, undefined, options.deadline);
    if (status === 204 || status === 200) return true;
    if (status === 404) return false;
    throw new PolarisError('DropTable', status, 'Error');
  }

  /**
   * * Atomic commit of requirements + updates. 200 = worth; 409 = requirement failed (nothing changed); 5xx, network or time out
   * = unknown result (who calls reconciles by reading the table). Any other status is error from who set up the request.
   */
  async commit(table: TableIdentifier, request: { requirements: RestObject[]; updates: RestObject[] }, options: { deadline?: number } = {}): Promise<CommitOutcome> {
    let result: { status: number; text: string };
    try {
      result = await this.call('UpdateTable', 'POST', this.tablePath(table), JSON.stringify(request), options.deadline);
    } catch (error) {
      if (error instanceof PolarisError && error.status === null) return { outcome: 'unknown' };
      throw error;
    }
    if (result.status === 200) return { outcome: 'committed', table: tableOf(parseIcebergJson(result.text)) };
    if (result.status === 409) return { outcome: 'conflict' };
    if (result.status >= 500) return { outcome: 'unknown' };
    throw new PolarisError('UpdateTable', result.status, 'Rejected');
  }
}
