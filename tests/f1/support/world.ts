// F1 Gate Test World in real installation: synthetic Tenants A and B (f1gate prefix-), people, service accounts, policy rules, datasets with actual
// snapshots in Polaris and SeaweedFS, results and search index. Everything is recorded by the administrative functions of the product itself,
// with the application role (datacube_app, without BYPASSRLS): the same path as the API uses. What has no route (the exclusion ledger) goes by the administrator.
// The policy key and cursor key are the installation (secret files): without them the result recorded here would not be valid for the API.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCatalogService, registerRowFilter, unwrap } from '../../../platform/catalog/src/index.ts';
import type { CatalogService } from '../../../platform/catalog/src/index.ts';
import { FakeSnapshotPublisher } from '../../../platform/catalog/src/testing.ts';
import type { LogicalSchema, Principal, SnapshotCommit, SnapshotRef, TypedValue, WorkspaceAsset } from '../../../platform/contracts-ts/src/generated/types.ts';
import { grantMembership, revokeMembership } from '../../../platform/identity/src/index.ts';
import type { ResolvedIdentity } from '../../../platform/identity/src/index.ts';
import { publishPolicy } from '../../../platform/policy/src/index.ts';
import type { PolicyRuleInput } from '../../../platform/policy/src/index.ts';
import { adminContext, seedPythonEngine } from '../../../platform/runs/src/testing.ts';
import type { SeededEngine } from '../../../platform/runs/src/testing.ts';
import type { Storage } from '../../../platform/storage/src/index.ts';
import { config, secret } from './config.ts';
import { deleteTenants, disableSystemLogin, gateTenants, openDatabases, tenantPrefix } from './database.ts';
import type { Databases } from './database.ts';
import { client } from './http.ts';
import { Issuer, generateKey } from './issuer.ts';
import type { TokenSpec } from './issuer.ts';
import { deletePhysical, openStorage, stageRows } from './storage.ts';
import type { DatasetKey } from './storage.ts';

export const WS1 = 'ws-1';
export const WS2 = 'ws-2';

/** Test dataset scheme: `margem` is the column that the reader (ana) can never see. */
export const salesSchema: LogicalSchema = {
  schemaVersion: 'v1',
  columns: [{ name: 'regiao', type: 'string', nullable: false }, { name: 'valor', type: 'integer', nullable: false }, { name: 'margem', type: 'integer', nullable: false }],
};
/** Eight lines: east and west are lines that the line filter of ana hides. */
export const salesRows: Array<[string, number, number]> = [
  ['sul', 10, 1], ['sul', 11, 2], ['norte', 20, 3], ['norte', 21, 4], ['leste', 30, 5], ['leste', 31, 6], ['oeste', 40, 7], ['oeste', 41, 8],
];
export const typedRow = ([regiao, valor, margem]: [string, number, number]): TypedValue[] => [{ type: 'string', value: regiao }, { type: 'integer', value: String(valor) }, { type: 'integer', value: String(margem) }];

export interface DatasetFixture {
  id: string;
  title: string;
  snapshot: SnapshotRef;
  resultId: string;
}

export interface Mini {
  tenant: string;
  workspace: string;
  reader: string;
  other: string;
  dataset: DatasetFixture;
  key: DatasetKey;
  token(sub: string, spec?: TokenSpec): string;
  /** Repeats the `readers` group's reading rule (published the expired version). */
  revokeRead(): Promise<void>;
}

/** What the seeding records in F1_STATE/world.json for the tests and for the script lite read. */
export interface Fixture {
  round: string;
  tenantA: string;
  tenantB: string;
  /** Dataset that ana reads: columns region and value, only the southern and north lines. */
  sales: DatasetFixture;
  /** Second dataset readable by ana (for the search to have more than one page). */
  alfa: DatasetFixture;
  /** Dataset without rule for ana. */
  secret: DatasetFixture;
  /** Dataset excluding in the ledger but still in the search index (late index). */
  excluded: DatasetFixture;
  /** Tenant A's workspace 2 dataset. */
  ws2: DatasetFixture;
  /** Tenant B dataset with the same title as `sales`. */
  tenantBSales: DatasetFixture;
  datasets: DatasetKey[];
}

const stateFile = (): string => join(config().stateDir, 'world.json');
export const loadFixture = (): Fixture => JSON.parse(readFileSync(stateFile(), 'utf8')) as Fixture;
export const saveFixture = (fixture: Fixture): void => {
  mkdirSync(config().stateDir, { recursive: true });
  writeFileSync(stateFile(), `${JSON.stringify(fixture, null, 2)}\n`);
};

export const principalOf = (tenantId: string, workspaceId: string, subjectId: string, kind: Principal['subjectKind'] = 'human', groups: string[] = []): Principal => ({
  tenantId, workspaceId, subjectId, subjectKind: kind, groups, purpose: kind === 'service' ? 'service' : 'interactive', sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
export const identityOf = (principal: Principal): ResolvedIdentity => ({ principal, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } });
const digestOf = (char: string): string => `sha256:${char.repeat(64)}`;

export class Tools {
  readonly cfg = config();
  readonly db: Databases;
  readonly storage: Storage | null;
  readonly catalog: CatalogService;
  readonly issuer: Issuer;
  readonly api = client(config().api);
  readonly internalApi = client(config().apiInternal);
  readonly policyKey: Buffer;
  readonly cursorKey: Buffer;
  /** False publisher, in the local trial only (F1_STORAGE=fake). */
  readonly fakePublisher = new FakeSnapshotPublisher();
  private counter = 0;

  private constructor(db: Databases, storage: Storage | null, issuer: Issuer) {
    this.db = db;
    this.storage = storage;
    this.issuer = issuer;
    this.policyKey = Buffer.from(secret('policy_key'), 'base64');
    this.cursorKey = Buffer.from(secret('cursor_key'), 'base64');
    this.catalog = createCatalogService({ cursorKey: this.cursorKey, policy: { versionKey: this.policyKey }, publisher: storage ? storage.publisher : this.fakePublisher });
  }

  /** `lenient` (just cleaning): without the emitter key in the state the gate still manages to delete the data, which does not need token. */
  static open(options: { lenient?: boolean } = {}): Tools {
    let issuer: Issuer;
    try {
      issuer = Issuer.load(config().stateDir);
    } catch (error) {
      if (!options.lenient) throw error;
      issuer = new Issuer(generateKey('k-ausente'));
    }
    return new Tools(openDatabases(), openStorage(), issuer);
  }

  async close(): Promise<void> {
    await this.db.close();
  }

  /** Token of a person or service of a tenant/workspace, signed by the test key that API knows. */
  token(sub: string, tenant: string, workspace = WS1, spec: TokenSpec = {}): string {
    return this.issuer.token({ sub, tenant, workspace, ...spec });
  }

  /** Token service to internal routes. */
  serviceToken(sub: string, tenant: string, workspace = WS1, spec: TokenSpec = {}): string {
    return this.issuer.token({ sub, tenant, workspace, scope: 'datacube.internal', ...spec });
  }

  installer(tenantId: string, workspaceId = WS1): Principal {
    return principalOf(tenantId, workspaceId, 'system-installer', 'service');
  }

  private admin(tenantId: string, workspaceId: string): ResolvedIdentity {
    return identityOf(principalOf(tenantId, workspaceId, 'admin', 'human', ['admins']));
  }

  private seeder(tenantId: string, workspaceId: string): ResolvedIdentity {
    return identityOf(principalOf(tenantId, workspaceId, 'svc-seed', 'service'));
  }

  grant(tenantId: string, workspaceId: string, subjectId: string, subjectKind: 'human' | 'service', groups: string[] = []): Promise<unknown> {
    return this.db.app.withTenant(tenantId, session => grantMembership(session, { actor: this.installer(tenantId, workspaceId), requestId: 'f1-seed' }, { workspaceId, subjectId, subjectKind, groups }));
  }

  revokeMember(tenantId: string, workspaceId: string, subjectId: string): Promise<unknown> {
    return this.db.app.withTenant(tenantId, session => revokeMembership(session, { actor: this.installer(tenantId, workspaceId), requestId: 'f1-seed' }, { workspaceId, subjectId }));
  }

  /** Posts the next version of a rule (to revoke, `expired: true`). */
  async rule(tenantId: string, workspaceId: string, rule: Omit<PolicyRuleInput, 'workspaceId'> & { expired?: boolean }): Promise<void> {
    const { expired, ...rest } = rule;
    await this.db.app.withTenant(tenantId, session => publishPolicy(session, { actor: this.installer(tenantId, workspaceId), requestId: 'f1-seed' }, { ...rest, workspaceId, ...(expired ? { expiresAt: new Date(Date.now() - 60_000) } : {}) }));
  }

  async rowFilter(tenantId: string, workspaceId: string, values: string[]): Promise<string> {
    const definition = { column: 'regiao', operator: 'in', values: values.map(value => ({ type: 'string', value })) };
    return this.db.app.withTenant(tenantId, async session => (await registerRowFilter(session, { actor: this.installer(tenantId, workspaceId), requestId: 'f1-seed' }, definition)).digest);
  }

  /** Creates the dataset in the logical catalog (the search index itself) and returns the id. */
  async dataset(tenantId: string, workspaceId: string, name: string): Promise<string> {
    const asset = await this.db.app.withTenant(tenantId, async session => unwrap<WorkspaceAsset>(await this.catalog.createAsset(session, this.admin(tenantId, workspaceId), { parent: null, kind: 'dataset', name, classification: 'internal' }, `f1-${randomUUID()}`, { requestId: 'f1-seed' })));
    return asset.ref.id;
  }

  /** Posts a snapshot (the adapter stage in SeaweedFS and commit it by the catalog, which makes CAS in Polaris) and returns the confirmed reference. */
  async publish(dataset: DatasetKey, snapshotId: string, expected: string | null, rows: TypedValue[][], schema: LogicalSchema = salesSchema): Promise<SnapshotRef> {
    this.counter += 1;
    const runId = `f1-run-${snapshotId}-${this.counter}`;
    const metadataDigest = this.storage
      ? await stageRows(dataset, { runId, attemptId: 'a1', snapshotId, expectedSnapshotId: expected, schema, rows })
      : digestOf('1');
    const commit: SnapshotCommit = {
      dataset: { tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, kind: 'dataset', id: dataset.id, version: 'current' },
      expectedSnapshotId: expected, newSnapshotId: snapshotId, metadataDigest, runId, attemptId: 'a1', fencingToken: 1, idempotencyKey: `f1-${snapshotId}-${dataset.id}`, validatedOutputDigest: digestOf('2'),
    };
    const receipt = await this.db.app.withTenant(dataset.tenantId, async session => unwrap(await this.catalog.commitSnapshot(session, this.seeder(dataset.tenantId, dataset.workspaceId), {
      commit, schema, format: 'iceberg', physicalBinding: { tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, kind: 'iceberg-binding', id: `binding-${dataset.id}`, version: 'v1' },
    }, { requestId: 'f1-seed' })));
    return receipt.outputs[0]!;
  }

  /** Saves a temporary result (the paged reading of GET /v1/results/{id}). It is 4 hours. */
  async result(dataset: DatasetKey, snapshot: SnapshotRef, rows: TypedValue[][] = salesRows.map(typedRow), schema: LogicalSchema = salesSchema): Promise<string> {
    const stored = await this.db.app.withTenant(dataset.tenantId, async session => unwrap(await this.catalog.storeResult(session, this.seeder(dataset.tenantId, dataset.workspaceId), {
      run: { tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, kind: 'run', id: `f1-run-${randomBytes(4).toString('hex')}`, version: '1' }, snapshot, schema, rows, ttlSeconds: 14_400,
    }, { requestId: 'f1-seed' })));
    return stored.resultId;
  }

  /**
   * * A small, new world for the rule-changing or repealing proof: publishing a rule in a workspace invalidates the results already recorded in it (the
   * policy version changes), then each scenario that moves in rules lives on its tenant and does not spoil the sowing datasets.
   * It has a reader (`rita`, columns and value), one without rule (`rob`), a dataset with real snapshot and the recorded result.
   */
  async mini(name: string): Promise<Mini> {
    const tenant = `${tenantPrefix}${name}-${this.cfg.round}`;
    await this.grant(tenant, WS1, 'rita', 'human', ['readers']);
    await this.grant(tenant, WS1, 'rob', 'human');
    await this.grant(tenant, WS1, 'svc-seed', 'service');
    await this.grant(tenant, WS1, 'svc-dispatcher', 'service');
    await this.rule(tenant, WS1, { policyId: 'admins-datasets', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete'], allowedColumns: ['regiao', 'valor', 'margem'] });
    await this.rule(tenant, WS1, { policyId: 'seed-datasets', subject: { kind: 'service', id: 'svc-seed' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: ['regiao', 'valor', 'margem'] });
    const title = `Mini ${name} F1 ${this.cfg.round}`;
    const id = await this.dataset(tenant, WS1, title);
    const key = { tenantId: tenant, workspaceId: WS1, id };
    const snapshot = await this.publish(key, 's1', null, salesRows.map(typedRow));
    const readRule = { policyId: 'readers-read', subject: { kind: 'group', id: 'readers' } as const, resource: { kind: 'dataset', id }, operations: ['read'], allowedColumns: ['regiao', 'valor'] };
    await this.rule(tenant, WS1, readRule);
    const resultId = await this.result(key, snapshot);
    return {
      tenant, workspace: WS1, reader: 'rita', other: 'rob', dataset: { id, title, snapshot, resultId }, key,
      token: (sub, spec) => this.token(sub, tenant, WS1, spec),
      revokeRead: () => this.rule(tenant, WS1, { ...readRule, expired: true }),
    };
  }

  async engine(tenantId: string, workspaceId = WS1): Promise<SeededEngine> {
    return this.db.app.withTenant(tenantId, session => seedPythonEngine(session, adminContext(tenantId, workspaceId), workspaceId, { maxConcurrentRuns: 4, maxQueuedRuns: 20 }));
  }

  /** Deleted ledger lines (without passing through RLS): the administrator inserts the exclusion that the index has not yet seen. */
  async ledger(tenantId: string, workspaceId: string, resourceId: string): Promise<void> {
    await this.db.admin.query("INSERT INTO fundacao.deletion_ledger (tenant_id, workspace_id, resource_kind, resource_id, reason) VALUES ($1, $2, 'dataset', $3, 'user_request') ON CONFLICT DO NOTHING", [tenantId, workspaceId, resourceId]);
  }
}

/** Columns that the catalog saves for each dataset; used by cleaning to find what to delete from storage. */
export async function datasetsOf(tools: Tools, tenants: string[]): Promise<DatasetKey[]> {
  const { rows } = await tools.db.admin.query<{ tenant_id: string; workspace_id: string; asset_id: string }>("SELECT tenant_id, workspace_id, asset_id FROM fundacao.assets WHERE tenant_id = ANY($1::text[]) AND kind = 'dataset'", [tenants]);
  return rows.map(row => ({ tenantId: row.tenant_id, workspaceId: row.workspace_id, id: row.asset_id }));
}

export interface CleanupReport {
  tenants: string[];
  rows: number;
  tables: number;
  objects: number;
  /** Test tables that continue in Polaris after cleaning (should be empty). */
  leftovers: string[];
}

/** Delete everything that the round has created: tables and files in storage and lines of all test tenants (from round or without `round`, from any round of the gate). */
export async function cleanup(tools: Tools, round?: string): Promise<CleanupReport> {
  // The login of the system role only exists while the gate dispatcher runs; a gate that died in the middle does not leave it open.
  await disableSystemLogin(tools.db.admin);
  const tenants = await gateTenants(tools.db.admin, round);
  if (tenants.length === 0) return { tenants: [], rows: 0, tables: 0, objects: 0, leftovers: [] };
  let tables = 0;
  let objects = 0;
  let leftovers: string[] = [];
  if (tools.storage) {
    const physical = await deletePhysical(tools.storage, await datasetsOf(tools, tenants));
    tables = physical.tables;
    objects = physical.objects;
    leftovers = physical.leftovers;
  }
  const rows = await deleteTenants(tools.db.admin, tenants);
  return { tenants, rows, tables, objects, leftovers };
}

export const tenantIds = (round: string): { a: string; b: string } => ({ a: `${tenantPrefix}a-${round}`, b: `${tenantPrefix}b-${round}` });

/**
 * * Sows the world of the gate (dempotent per round: the tenants ids take the round). Order: people, rules, datasets and snapshots, late index and,
 * by LAST, results (a result is only for the version of the policy in which it was recorded; publish rule after it invalidates it).
 */
export async function seed(tools: Tools): Promise<Fixture> {
  const round = tools.cfg.round;
  const { a, b } = tenantIds(round);
  const columns = ['regiao', 'valor', 'margem'];

  // --- persons and service accounts ---
  for (const [tenant, people] of [[a, [['ana', 'human', ['analysts']], ['bob', 'human', []], ['carol', 'human', ['admins']], ['eve', 'human', []], ['svc-gateway', 'service', []]]], [b, [['zed', 'human', ['analysts']]]]] as const) {
    for (const [subject, kind, groups] of people) await tools.grant(tenant, WS1, subject, kind, [...groups]);
    for (const subject of ['svc-seed', 'svc-dispatcher']) await tools.grant(tenant, WS1, subject, 'service');
  }
  await tools.grant(a, WS2, 'carol', 'human', ['admins']);
  await tools.grant(a, WS2, 'svc-seed', 'service');
  await tools.revokeMember(a, WS1, 'eve');

  // --- rules recording and administering datasets ---
  for (const [tenant, workspace] of [[a, WS1], [a, WS2], [b, WS1]] as const) {
    await tools.rule(tenant, workspace, { policyId: 'admins-datasets', subject: { kind: 'group', id: 'admins' }, resource: { kind: 'dataset' }, operations: ['create', 'read', 'write', 'delete'], allowedColumns: columns });
    await tools.rule(tenant, workspace, { policyId: 'seed-datasets', subject: { kind: 'service', id: 'svc-seed' }, resource: { kind: 'dataset' }, operations: ['read', 'write'], allowedColumns: columns });
  }

  // --- real datasets and snapshots ---
  const make = async (tenant: string, workspace: string, title: string): Promise<DatasetFixture> => {
    const id = await tools.dataset(tenant, workspace, title);
    const snapshot = await tools.publish({ tenantId: tenant, workspaceId: workspace, id }, 's1', null, salesRows.map(typedRow));
    return { id, title, snapshot, resultId: '' };
  };
  const sales = await make(a, WS1, `Vendas F1 ${round}`);
  const alfa = await make(a, WS1, `Alfa F1 ${round}`);
  const secretSet = await make(a, WS1, `Segredo F1 ${round}`);
  const excluded = await make(a, WS1, `Excluido F1 ${round}`);
  const ws2 = await make(a, WS2, `Vendas ws2 F1 ${round}`);
  const tenantBSales = await make(b, WS1, `Vendas F1 ${round}`);

  // --- read rules (after datasets: cite id) ---
  const filter = await tools.rowFilter(a, WS1, ['sul', 'norte']);
  await tools.rule(a, WS1, { policyId: 'analysts-read-sales', subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: sales.id }, operations: ['read'], allowedColumns: ['regiao', 'valor'], rowFilterDigest: filter });
  await tools.rule(a, WS1, { policyId: 'analysts-read-alfa', subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: alfa.id }, operations: ['read'], allowedColumns: ['regiao', 'valor'] });
  await tools.rule(a, WS1, { policyId: 'analysts-read-excluded', subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: excluded.id }, operations: ['read'], allowedColumns: ['regiao', 'valor'] });
  await tools.rule(a, WS1, { policyId: 'gateway-read-datasets', subject: { kind: 'service', id: 'svc-gateway' }, resource: { kind: 'dataset' }, operations: ['read'], allowedColumns: ['regiao'] });
  await tools.rule(a, WS1, { policyId: 'carol-reads-audit', subject: { kind: 'human', id: 'carol' }, resource: { kind: 'audit' }, operations: ['read'], purpose: 'audit-read' });
  await tools.rule(b, WS1, { policyId: 'analysts-read-b', subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset', id: tenantBSales.id }, operations: ['read'], allowedColumns: ['regiao', 'valor'] });

  // --- results (a result is only for the version of the policy in which it was recorded: so after all the rules) ---
  for (const [dataset, tenant, workspace] of [[sales, a, WS1], [alfa, a, WS1], [secretSet, a, WS1], [excluded, a, WS1], [ws2, a, WS2], [tenantBSales, b, WS1]] as const) {
    dataset.resultId = await tools.result({ tenantId: tenant, workspaceId: workspace, id: dataset.id }, dataset.snapshot);
  }

  // --- exclusion in the ledger with the index delayed: the dataset remains in the search index and in the catalog, but it is already deleted ---
  await tools.ledger(a, WS1, excluded.id);

  const fixture: Fixture = {
    round, tenantA: a, tenantB: b, sales, alfa, secret: secretSet, excluded, ws2, tenantBSales,
    datasets: [sales, alfa, secretSet, excluded, ws2, tenantBSales].map(dataset => ({ tenantId: dataset.snapshot.resource.tenantId, workspaceId: dataset.snapshot.resource.workspaceId, id: dataset.id })),
  };
  saveFixture(fixture);
  return fixture;
}
