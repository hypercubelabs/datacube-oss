// Fake Iceberg REST Catalogue (the Polaris clipping the publisher uses): token OAuth2, table reading and commit with
// requirements (assert-table-uuid, assert-ref-snapshot-id, assert-current-schema-id) and updates (add-schema, set-current-schema,
// add-snapshot, set-snapshot-ref, remove-snapshot-ref, remove-snapshots). Injection failures mimic what F0 observed: commit response lost after recording.
// The actual Polaris is proved in the IC (armazenamento.yml); this proves the publisher's logic about the protocol.
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { icebergInteger, parseIcebergJson } from '../../src/iceberg.ts';
import type { TableIdentifier } from '../../src/naming.ts';

export interface FakeSnapshot {
  id: string;
  parentId: string | null;
  sequenceNumber: number;
  timestampMs: number;
  manifestList: string;
  summary: Record<string, string>;
  schemaId: number;
}

export interface FakeTable {
  uuid: string;
  location: string;
  snapshots: FakeSnapshot[];
  mainId: string | null;
  currentSchemaId: number;
  lastSequence: number;
}

export type Fault =
  /** Apply commit and drop connection without reply (the answer is lost). */
  | { kind: 'drop-response-after-commit' }
  /** Respond to this status without applying anything. */
  | { kind: 'status-before-commit'; status: number };

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

export class FakePolaris {
  readonly catalog: string;
  readonly credential = { clientId: 'publisher', clientSecret: randomBytes(16).toString('hex') };
  readonly tables = new Map<string, FakeTable>();
  readonly commits: Array<{ requirements: unknown[]; updates: unknown[]; applied: boolean }> = [];
  readonly faults: Fault[] = [];
  /** Consultations (?purgeRequested=...) of the DropTable received. */
  readonly drops: string[] = [];
  tokensIssued = 0;
  loads = 0;
  private token = '';
  private server: Server | null = null;
  url = '';

  constructor(catalog = 'datacube') {
    this.catalog = catalog;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res).catch(() => res.destroy()));
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>(resolve => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  static key(identifier: TableIdentifier): string {
    return `${identifier.namespace.join('\u001f')}/${identifier.name}`;
  }

  createTable(identifier: TableIdentifier, location: string): FakeTable {
    const table: FakeTable = { uuid: randomUUID(), location, snapshots: [], mainId: null, currentSchemaId: 0, lastSequence: 0 };
    this.tables.set(FakePolaris.key(identifier), table);
    return table;
  }

  table(identifier: TableIdentifier): FakeTable {
    return this.tables.get(FakePolaris.key(identifier))!;
  }

  private body(table: FakeTable): string {
    const snapshots = table.snapshots.map(snapshot => ({
      'snapshot-id': icebergInteger(snapshot.id),
      ...(snapshot.parentId === null ? {} : { 'parent-snapshot-id': icebergInteger(snapshot.parentId) }),
      'sequence-number': snapshot.sequenceNumber,
      'timestamp-ms': snapshot.timestampMs,
      'manifest-list': snapshot.manifestList,
      summary: snapshot.summary,
      'schema-id': snapshot.schemaId,
    }));
    return JSON.stringify({
      'metadata-location': `${table.location}/metadata/00000-${table.uuid}.metadata.json`,
      metadata: {
        'format-version': 2,
        'table-uuid': table.uuid,
        location: table.location,
        'last-sequence-number': table.lastSequence,
        'current-schema-id': table.currentSchemaId,
        snapshots,
        refs: table.mainId === null ? {} : { main: { 'snapshot-id': icebergInteger(table.mainId), type: 'branch' } },
      },
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const url = new URL(`http://${req.headers.host}${req.url}`);
    const json = (status: number, payload: string): void => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(payload);
    };
    if (url.pathname === '/api/catalog/v1/oauth/tokens' && req.method === 'POST') {
      const form = new URLSearchParams(text);
      if (form.get('client_id') !== this.credential.clientId || form.get('client_secret') !== this.credential.clientSecret || form.get('grant_type') !== 'client_credentials') return json(401, '{"error":"invalid_client"}');
      this.token = randomBytes(16).toString('hex');
      this.tokensIssued += 1;
      return json(200, JSON.stringify({ access_token: this.token, token_type: 'bearer', expires_in: 3600 }));
    }
    if (req.headers.authorization !== `Bearer ${this.token}` || this.token === '') return json(401, '{"error":"unauthorized"}');
    const match = new RegExp(`^/api/catalog/v1/${this.catalog}/namespaces/([^/]+)/tables/([^/]+)$`).exec(url.pathname);
    if (!match) return json(404, '{"error":"not found"}');
    const table = this.tables.get(`${decodeURIComponent(match[1]!).split('\u001f').join('\u001f')}/${decodeURIComponent(match[2]!)}`);
    if (!table) return json(404, '{"error":{"message":"no such table","type":"NoSuchTableException","code":404}}');
    if (req.method === 'DELETE') {
      this.drops.push(url.search);
      this.tables.delete(`${decodeURIComponent(match[1]!)}/${decodeURIComponent(match[2]!)}`);
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET') {
      this.loads += 1;
      return json(200, this.body(table));
    }
    const fault = this.faults[0];
    if (fault?.kind === 'status-before-commit') {
      this.faults.shift();
      return json(fault.status, '{"error":{"message":"indisponível","type":"CommitStateUnknownException","code":503}}');
    }
    const request = parseIcebergJson(text) as { requirements?: unknown[]; updates?: unknown[] };
    const applied = this.apply(table, request.requirements ?? [], request.updates ?? []);
    this.commits.push({ requirements: request.requirements ?? [], updates: request.updates ?? [], applied });
    if (!applied) return json(409, '{"error":{"message":"commit falhou","type":"CommitFailedException","code":409}}');
    if (fault?.kind === 'drop-response-after-commit') {
      this.faults.shift();
      res.socket?.destroy();
      return;
    }
    json(200, this.body(table));
  }

  private apply(table: FakeTable, requirements: unknown[], updates: unknown[]): boolean {
    for (const item of requirements) {
      const requirement = record(item);
      if (requirement.type === 'assert-table-uuid' && requirement.uuid !== table.uuid) return false;
      if (requirement.type === 'assert-ref-snapshot-id') {
        const expected = requirement['snapshot-id'];
        if (requirement.ref !== 'main' || (expected === null ? null : String(expected)) !== table.mainId) return false;
      }
      if (requirement.type === 'assert-current-schema-id' && requirement['current-schema-id'] !== table.currentSchemaId) return false;
    }
    // Atomic: apply in a copy and only confirm at the end.
    const next: FakeTable = { ...table, snapshots: [...table.snapshots] };
    let lastAddedSchemaId = -1;
    for (const item of updates) {
      const update = record(item);
      if (update.action === 'add-snapshot') {
        const snapshot = record(update.snapshot);
        const id = String(snapshot['snapshot-id']);
        if (next.snapshots.some(candidate => candidate.id === id) || Number(snapshot['sequence-number']) <= next.lastSequence) return false;
        next.snapshots.push({
          id,
          parentId: snapshot['parent-snapshot-id'] === undefined ? null : String(snapshot['parent-snapshot-id']),
          sequenceNumber: Number(snapshot['sequence-number']),
          timestampMs: Number(snapshot['timestamp-ms']),
          manifestList: String(snapshot['manifest-list']),
          summary: record(snapshot.summary) as Record<string, string>,
          schemaId: Number(snapshot['schema-id']),
        });
        next.lastSequence = Number(snapshot['sequence-number']);
      } else if (update.action === 'set-snapshot-ref') {
        const id = String(update['snapshot-id']);
        if (update['ref-name'] !== 'main' || !next.snapshots.some(candidate => candidate.id === id)) return false;
        next.mainId = id;
      } else if (update.action === 'remove-snapshot-ref') {
        if (update['ref-name'] !== 'main') return false;
        next.mainId = null;
      } else if (update.action === 'remove-snapshots') {
        const ids = (Array.isArray(update['snapshot-ids']) ? update['snapshot-ids'] as unknown[] : []).map(String);
        // As Iceberg requires the ref to be moved before: you do not remove the snapshot to which the main still points.
        if (next.mainId !== null && ids.includes(next.mainId)) return false;
        next.snapshots = next.snapshots.filter(candidate => !ids.includes(candidate.id));
      } else if (update.action === 'add-schema') {
        lastAddedSchemaId = next.currentSchemaId + 1;
      } else if (update.action === 'set-current-schema') {
        // -1 = the schema added in this same request.
        const wanted = Number(update['schema-id']);
        next.currentSchemaId = wanted === -1 ? lastAddedSchemaId : wanted;
      } else {
        return false;
      }
    }
    Object.assign(table, next);
    return true;
  }
}
