// F2 (DAT-52) Gate Test World in real installation: two synthetic tenants (f1gate prefix-, the same as gate cleaning knows), people, rules and
// flow "backward order triage" built PELAS ROTAS REAIS (connector, sending physical CSV, SQL consultation, pipeline, types of ontology,
// application, Tess, Approv, memory). Nothing is seeded directly on the database: items are born in the tests themselves, in an installation without previous data;
// the database administrator only CONFERE effects (counts) and connects Tess 's single-approve' mode to test people preferences (person preference, no test route).
// The world lives in F1_STATE/f2-world.json: each test file calls `ensure(t, etapa)`, which only does what has not been done (dempotent per round).
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerRowFilter } from '../../../platform/catalog/src/index.ts';
import { fixtureRows, fixtureSchemas, fixtureTypes } from '../../../platform/ontology/src/fixture.ts';
import type { FixtureDataset } from '../../../platform/ontology/src/fixture.ts';
import { deliveryDateAction, deliveryDateActionId } from '../../../platform/actions/src/fixture.ts';
import type { ResourceRef, SnapshotRef, TypedValue } from '../../../platform/contracts-ts/src/generated/types.ts';
import { adminContext, seedDuckdbEngine } from '../../../platform/runs/src/testing.ts';
import { compactPoolBudget } from '../../../platform/runs/src/compact-pools.ts';
import { config, until } from '../../f1/support/config.ts';
import { tenantPrefix } from '../../f1/support/database.ts';
import type { Reply } from '../../f1/support/http.ts';
import { Tools, WS1, principalOf } from '../../f1/support/world.ts';
import { modelControl } from './model.ts';

export { WS1 };

/** The people of the world F2. `carol` models and manages; `ana` is the planner (see little); `bob` has no rule; `zed` is the tenant B. */
export const people = { carol: 'carol', ana: 'ana', bob: 'bob', zed: 'zed', tess: 'svc-tess' } as const;

export interface FlowWorld {
  round: string;
  tenantA: string;
  tenantB: string;
  /** Steps of the flow already made (1 to 8). */
  done: number[];
  datasets: Partial<Record<FixtureDataset, { id: string; connector: string; snapshot: SnapshotRef; firstReceipt: string; accepted: number }>>;
  ingestion: { quarantined: number; duplicateOf: string | null; duplicateState: string | null; refusedBeforeWrite: boolean } | null;
  queryId: string | null;
  queryRows: number | null;
  queryRunId: string | null;
  pipeline: { id: string; version: string; execution: string; state: string; rows: number; digest: string | null } | null;
  appId: string | null;
  appVersion: string | null;
  provider: { providerId: string; modelId: string; policyId: string; agentId: string } | null;
  tessMetrics: Array<{ mode: string; ms: number; inputTokens: number | null; outputTokens: number | null; costUsd: string | null; costKind: string | null }>;
  action: { proposalId: string; approvalId: string; invocationId: string; delivery: string; revisionBefore: number; revisionAfter: number } | null;
  memory: { id: string; text: string; forgotten: boolean } | null;
}

const file = (): string => join(config().stateDir, 'f2-world.json');
export const empty = (round: string): FlowWorld => ({
  round, tenantA: `${tenantPrefix}f2a-${round}`, tenantB: `${tenantPrefix}f2b-${round}`, done: [], datasets: {}, ingestion: null, queryId: null, queryRows: null, queryRunId: null,
  pipeline: null, appId: null, appVersion: null, provider: null, tessMetrics: [], action: null, memory: null,
});
export function load(): FlowWorld {
  return existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as FlowWorld) : empty(config().round);
}
export function save(world: FlowWorld): void {
  mkdirSync(config().stateDir, { recursive: true });
  writeFileSync(file(), `${JSON.stringify(world, null, 2)}\n`);
}

let counter = 0;
/** Single idempotence key in this round. */
export const idem = (name: string): { 'idempotency-key': string } => ({ 'idempotency-key': `f2-${config().round}-${name}-${(counter += 1)}-${randomBytes(2).toString('hex')}` });
export const str = (value: string): TypedValue => ({ type: 'string', value });
export const day = (value: string): TypedValue => ({ type: 'date', value });
export const ref = (tenant: string, kind: string, id: string, version = 'current'): ResourceRef => ({ tenantId: tenant, workspaceId: WS1, kind, id, version });
export const sha = (content: string | Buffer): string => `sha256:${createHash('sha256').update(content).digest('hex')}`;
/** Budget of a small SQL execution (the DuckDB floor of the product is 256 MiB). */
export const sqlBudget = { cpuMillis: 5000, memoryBytes: 256 * 1024 ** 2, timeoutSeconds: 60, inputBytes: 1_048_576, outputBytes: 262_144, egressHosts: [] as string[], maxCalls: 0 };

/** Answer from a route that should have worked: if it didn't, the reason goes in the test message. */
export function ok(reply: Reply, status: number | number[], what: string): any {
  const wanted = Array.isArray(status) ? status : [status];
  if (!wanted.includes(reply.status)) throw new Error(`${what}: I waited for ${wanted.join(' ou ')} and came ${reply.status}: ${reply.raw.slice(0, 300)}`);
  return reply.body;
}

// --- rules ----------------------------------------------------------------------------------------------------------------------------------------------------------

const all = ['create', 'read', 'write', 'delete', 'publish', 'execute', 'invoke', 'ingest'];

export async function base(t: Tools, world: FlowWorld): Promise<void> {
  const A = world.tenantA;
  const B = world.tenantB;
  for (const [tenant, who] of [[A, [['carol', 'human', ['admins', 'modelers']], ['ana', 'human', ['planners']], ['bob', 'human', []], ['svc-tess', 'service', []]]], [B, [['zed', 'human', ['admins']]]]] as const) {
    for (const [subject, kind, groups] of who) await t.grant(tenant, WS1, subject, kind, [...groups]);
    for (const subject of ['svc-seed', 'svc-dispatcher']) await t.grant(tenant, WS1, subject, 'service');
  }
  const columns = (name: FixtureDataset): string[] => fixtureSchemas[name].columns.map(column => column.name);
  const everyColumn = [...new Set((Object.keys(fixtureSchemas) as FixtureDataset[]).flatMap(columns)), 'operationalDate', 'delayDays', 'isLate', 'priority'];
  const admin = (policyId: string, kind: string, operations = all, allowedColumns?: string[]) =>
    t.rule(A, WS1, { policyId: `carol-${policyId}`, subject: { kind: 'group', id: 'admins' }, resource: { kind }, operations, ...(allowedColumns ? { allowedColumns } : {}) });
  await admin('datasets', 'dataset', all, everyColumn);
  for (const kind of ['connector', 'pipeline', 'query', 'object-type', 'action', 'app', 'agent', 'conversation', 'tool', 'model', 'model-invocation', 'agent-invocation', 'provider', 'routing-policy', 'memory', 'knowledge-chunk', 'runtime', 'compute_pool', 'catalog', 'schema', 'run']) {
    await admin(kind, kind, all, ['object-type', 'query'].includes(kind) ? everyColumn : undefined);
  }
  await t.rule(A, WS1, { policyId: 'modelers-actions', subject: { kind: 'group', id: 'modelers' }, resource: { kind: 'action' }, operations: ['create', 'read', 'propose', 'approve', 'invoke', 'execute'] });
  // ana (planner): reads Order without value or client, Delivery entire, writes only the operational date, uses actions, Tess and memory; does not read Customer or Supplier.
  const ana = (policyId: string, kind: string, operations: string[], allowedColumns?: string[], id?: string) =>
    t.rule(A, WS1, { policyId: `ana-${policyId}`, subject: { kind: 'group', id: 'planners' }, resource: { kind, ...(id ? { id } : {}) }, operations, ...(allowedColumns ? { allowedColumns } : {}) });
  await ana('order', 'object-type', ['read'], ['orderId', 'status', 'region', 'orderedAt', 'promisedDate', 'priority'], 'order');
  await ana('delivery-read', 'object-type', ['read'], ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate', 'delayDays', 'isLate'], 'delivery');
  await ana('delivery-write', 'object-type', ['write'], ['operationalDate'], 'delivery');
  await ana('actions', 'action', ['read', 'propose', 'approve', 'invoke']);
  await ana('app', 'app', ['read']);
  await ana('query', 'query', ['read']);
  for (const kind of ['agent', 'conversation', 'tool', 'model', 'model-invocation', 'agent-invocation', 'memory', 'knowledge-chunk']) await ana(kind, kind, ['create', 'write', 'read', 'invoke']);
  // Tess acts with the delegated identity of the person asking; its service only reads and proposes (never approves or invokes).
  await t.rule(A, WS1, { policyId: 'tess-actions', subject: { kind: 'service', id: 'svc-tess' }, resource: { kind: 'action' }, operations: ['read', 'propose'] });
  await t.rule(A, WS1, { policyId: 'tess-delivery', subject: { kind: 'service', id: 'svc-tess' }, resource: { kind: 'object-type', id: 'delivery' }, operations: ['read', 'write'], allowedColumns: ['deliveryId', 'orderId', 'carrier', 'promisedDate', 'operationalDate', 'delayDays', 'isLate'] });
  // Engines: the DuckDB of queries and Python of ingestion (one pool of each, as the installation creates).
  await t.engine(A);
  await t.db.app.withTenant(A, session => seedDuckdbEngine(session, adminContext(A, WS1), WS1, { maxConcurrentRuns: 2, maxQueuedRuns: 20 }));
  // The compact installation dispatcher reserves 512 MiB in total (two 256 MiB processes): test pools use the same limit as the installer pools (compactPoolBudget).
  // With the test assistant's 512 MiB limit, the hot process of pool DuckDB does not fit, the pool is in starting and the query is in line forever.
  await t.db.admin.query("UPDATE fundacao.compute_pools SET budget = jsonb_set(budget, '{memoryBytes}', to_jsonb($2::bigint)) WHERE tenant_id = $1", [A, compactPoolBudget.memoryBytes]);
  for (const subject of ['carol', 'ana']) await autoApprove(t, A, subject);
}

/** Tess "approve alone" the readings: person preference (the Ask first route is proven in the product tests). */
async function autoApprove(t: Tools, tenant: string, subject: string): Promise<void> {
  await t.db.admin.query(
    `INSERT INTO fundacao.preferences(tenant_id, workspace_id, subject_id, theme, locale, timezone, date_format, shortcuts, tess_approval_mode) VALUES($1, $2, $3, 'system', 'pt-BR', 'UTC', 'locale', '{}', 'auto')
     ON CONFLICT DO NOTHING`, [tenant, WS1, subject]);
}

/** Line filter per region (reader only sees BR) registered as the product does; returns digest to dataset rule. */
export async function regionFilter(t: Tools, tenant: string, regions: string[]): Promise<string> {
  const definition = { column: 'region', operator: 'in', values: regions.map(value => ({ type: 'string', value })) };
  return t.db.app.withTenant(tenant, async session => (await registerRowFilter(session, { actor: t.installer(tenant), requestId: 'f2-seed' }, definition as never)).digest);
}

// --- physical example files (CSV pt-BR) ----------------------------------------------------------------------------------------------------------

const cell = (value: TypedValue): string => {
  if (value.type === 'null') return '';
  if (value.type === 'decimal') return String(value.value).replace('.', ',');
  if (value.type === 'date') return String(value.value).split('-').reverse().join('/');
  return String(value.value);
};

/** The CSV (`;` separator, `,` decimal, dd/mm/aaaa date) of a fixture dataset, plus the extra lines requested (e.g. an invalid for quarantine). */
export function csvOf(name: FixtureDataset, extraLines: string[] = []): Buffer {
  const header = fixtureSchemas[name].columns.map(column => column.name).join(';');
  const lines = fixtureRows()[name].map(row => row.map(cell).join(';'));
  return Buffer.from([header, ...lines, ...extraLines].join('\n') + '\n');
}

/** Invalid request line (non-numerical value and impossible date): you must go to quarantine without dropping the file. */
export const badOrderLine = 'PED-9999;C-001;S-01;open;ABC;BR;31/02/2026;20/09/2026';

export function connectorBody(name: FixtureDataset, title: string): Record<string, unknown> {
  return {
    name: title, adapter: 'file', classification: 'internal', dedupeKeys: [fixtureSchemas[name].columns[0]!.name], schemaDrift: 'new_version',
    file: {
      format: 'csv', separator: ';', decimalSeparator: ',', thousandsSeparator: '.', dateFormat: 'dd/mm/yyyy',
      columns: fixtureSchemas[name].columns.map(column => ({ column })),
    },
  };
}

export const upload = (t: Tools, token: string, connector: string, content: Buffer, name: string, headers: Record<string, string> = {}): Promise<Reply> =>
  t.api.request('POST', `/v1/ingestions?connector=${encodeURIComponent(connector)}&name=${encodeURIComponent(name)}`, { token, body: content, headers: { 'content-type': 'application/octet-stream', ...idem('upload'), ...headers } });

const terminalReceipt = new Set(['published', 'duplicate', 'rejected', 'failed', 'discarded']);

/** Expects receipt of a shipment to leave "validando/publicando" (who works is the dispatcher of the installation). */
export async function receiptOf(t: Tools, token: string, id: string, ms = 180_000): Promise<any> {
  return until(async () => {
    const reply = await t.api.get(`/v1/ingestions/${id}`, { token });
    if (reply.status !== 200) throw new Error(`GET /v1/ingestions/${id} replied ${reply.status}: ${reply.raw.slice(0, 200)}`);
    return terminalReceipt.has(reply.body.state) ? reply.body : undefined;
  }, ms, 1000);
}

export const tokenOf = (t: Tools, world: FlowWorld, who: string, tenant = world.tenantA, spec = {}): string => t.token(who, tenant, WS1, spec);

// --- steps of flow -----------------------------------------------------------------------------------------------------------------

type Stage = (t: Tools, world: FlowWorld) => Promise<void>;

const titles: Record<FixtureDataset, string> = { customers: 'Clientes', suppliers: 'Fornecedores', orders: 'Pedidos', deliveries: 'Entregas' };

/** 1. Physical CSV intake with dedupe and quarantine. */
const ingestion: Stage = async (t, world) => {
  const carol = tokenOf(t, world, 'carol');
  for (const name of ['customers', 'suppliers', 'orders', 'deliveries'] as FixtureDataset[]) {
    const connector = ok(await t.api.post('/v1/connectors', { token: carol, body: connectorBody(name, `${titles[name]} F2 ${world.round}`), headers: idem('connector') }), 201, `conector ${name}`);
    const content = csvOf(name, name === 'orders' ? [badOrderLine] : []);
    const sent = ok(await upload(t, carol, connector.ref.id, content, `${name}.csv`), 202, `envio ${name}`);
    const receipt = await receiptOf(t, carol, sent.ref.id);
    if (receipt.state !== 'published') throw new Error(`envio ${name} terminou em ${receipt.state}: ${String(receipt.reason ?? receipt.note ?? '')}`);
    world.datasets[name] = { id: receipt.dataset.id, connector: connector.ref.id, snapshot: receipt.snapshot, firstReceipt: receipt.ref.id, accepted: Number(receipt.rows?.accepted ?? 0) };
    if (name === 'orders') {
      const again = ok(await upload(t, carol, connector.ref.id, content, 'pedidos-de-novo.csv'), 202, 'refer of the same file');
      const twin = await receiptOf(t, carol, again.ref.id);
      // File tampered (one more byte declaring the hash of the original) and too large are refused before recording.
      const tampered = await upload(t, carol, connector.ref.id, Buffer.concat([content, Buffer.from('x')]), 'adulterado.csv', { 'x-content-sha256': sha(content) });
      world.ingestion = { quarantined: Number(receipt.rows?.quarantined ?? 0), duplicateOf: twin.duplicateOf?.id ?? null, duplicateState: twin.state, refusedBeforeWrite: tampered.status === 400 };
    }
  }
};

/** 2 and 3. SQL query saves and executes (DuckDB), then the pipeline that uses it. */
const sql: Stage = async (t, world) => {
  const carol = tokenOf(t, world, 'carol');
  const orders = world.datasets.orders!;
  const datasetRef = ref(world.tenantA, 'dataset', orders.id);
  const saved = ok(await t.api.post('/v1/queries:save', { token: carol, body: {
    queryId: `atrasados-${world.round}`,
    sql: `SELECT orderId, customerId, status, region FROM '${orders.id}' WHERE status = 'delayed' ORDER BY orderId`,
    dialect: 'duckdb', parameters: null, datasets: [datasetRef],
  }, headers: idem('query-save') }), 201, 'query saved');
  world.queryId = saved.ref.id;
  const accepted = ok(await t.api.post('/v1/queries', { token: carol, body: { query: saved.ref, parameters: {}, inputs: [orders.snapshot], budget: sqlBudget }, headers: idem('query-run') }), 202, 'implementation of the consultation');
  world.queryRunId = accepted.ref.id;
  let lastRun = '(nenhuma leitura)';
  await until(async () => {
    const run = await t.api.get(`/v1/runs/${accepted.ref.id}`, { token: carol });
    if (run.status !== 200) throw new Error(`GET /v1/runs responded ${run.status}`);
    lastRun = run.raw.slice(0, 600);
    if (run.body.state === 'failed' || run.body.state === 'canceled') throw new Error(`query ended in ${run.body.state}: ${lastRun}`);
    return run.body.state === 'succeeded' ? run.body : undefined;
  }, 180_000, 1000).catch(error => { throw new Error(`${(error as Error).message}; last execution status: ${lastRun}`); });
  const result = ok(await t.api.get(`/v1/results/${accepted.ref.id}`, { token: carol }), 200, 'result of the consultation');
  world.queryRows = result.rows.length;
};

/**
 * * Definition of the flow pipeline on the path that the product has to SQL: the DECLARATIVO pipeline (/v1/declarative-pipelines, sqlite dialect, runtime Python).
 * Product limits (see F2-ACCEPTANCE.md): /v1/pipelines does not accept SQL step or materialization; the declarative only reads datasets with certified columns (without
 * decimal), so the input is the dataset of deliveries and the output are the orders with delivery by the Transporter X.
 */
export const riskPipelineSql = "SELECT orderId, carrier FROM entregas WHERE carrier = 'Transportadora X' ORDER BY orderId";
export const riskPipelineSchema = { schemaVersion: 'v1', columns: [{ name: 'orderId', type: 'string', nullable: false }, { name: 'carrier', type: 'string', nullable: false }] };

export function riskPipelineBody(world: FlowWorld): Record<string, unknown> {
  const deliveries = world.datasets.deliveries!;
  return {
    name: `Pedidos em risco F2 ${world.round}`, catalog: 'workspace', schema: 'default', mode: 'triggered', dialect: 'sqlite',
    runtime: ref(world.tenantA, 'runtime', 'python-3.12', '1'), budget: sqlBudget,
    sources: [{ name: `pedidos_em_risco_${world.round}`, sql: riskPipelineSql, dependsOn: [], inputs: [{ alias: 'entregas', snapshot: deliveries.snapshot }], outputSchema: riskPipelineSchema }],
  };
}

const pipeline: Stage = async (t, world) => {
  const carol = tokenOf(t, world, 'carol');
  const created = await t.api.post('/v1/declarative-pipelines', { token: carol, body: riskPipelineBody(world), headers: idem('pipeline') });
  const pipe = ok(created, 201, 'creation of declarative pipeline');
  const started = await t.api.post(`/v1/declarative-pipelines/${pipe.id}/updates`, { token: carol, body: { fullRefresh: true }, headers: { 'if-match': created.headers.etag!, ...idem('pipeline-start') } });
  const update = ok(started, 202, 'start of pipeline update');
  let last = '(nenhuma leitura)';
  const finished = await until(async () => {
    const read = await t.api.get(`/v1/declarative-pipelines/${pipe.id}/updates/${update.id}`, { token: carol });
    if (read.status !== 200) throw new Error(`GET update answered ${read.status}: ${read.raw.slice(0, 200)}`);
    last = read.raw.slice(0, 600);
    return ['completed', 'failed', 'canceled'].includes(read.body.state) ? read.body : undefined;
  }, 240_000, 2000).catch(error => { throw new Error(`${(error as Error).message}; last reading: ${last}`); });
  world.pipeline = { id: pipe.id, version: String(pipe.revision), execution: update.id, state: finished.state === 'completed' ? 'succeeded' : finished.state, rows: Number(finished.nodes?.[0]?.rowsWritten ?? -1), digest: finished.nodes?.[0]?.snapshot?.digest ?? null } as FlowWorld['pipeline'];
};

/** 4. Ontology: Order, Customer, Supplier and Delivery on ingested datasets; the projection of objects is of the product (we expect objects to appear). */
export const objectQuery = (tenant: string, typeId: string, extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ type: ref(tenant, 'object-type', typeId, 'v1'), filters: [], select: [`${typeId}Id`], orderBy: [{ property: `${typeId}Id`, direction: 'asc' }], cursor: null, limit: 100, ...extra });

const ontology: Stage = async (t, world) => {
  const carol = tokenOf(t, world, 'carol');
  const ids = Object.fromEntries((Object.keys(titles) as FixtureDataset[]).map(name => [name, world.datasets[name]!.id])) as Record<FixtureDataset, string>;
  const types = fixtureTypes({ tenantId: world.tenantA, workspaceId: WS1 }, ids);
  for (const key of ['customer', 'supplier', 'order', 'delivery'] as const) ok(await t.api.post('/v1/object-types', { token: carol, body: types[key], headers: idem(`type-${key}`) }), 201, `tipo ${key}`);
  await until(async () => {
    const orders = await t.api.post('/v1/objects:query', { token: carol, body: objectQuery(world.tenantA, 'order') });
    const deliveries = await t.api.post('/v1/objects:query', { token: carol, body: objectQuery(world.tenantA, 'delivery') });
    return orders.status === 200 && orders.body.items.length >= 8 && deliveries.status === 200 && deliveries.body.items.length >= 5 ? true : undefined;
  }, 180_000, 2000);
  // The action of the roadmap ("change the operational date of delivery"), defined by a person (the route refuses who is not a person).
  ok(await t.api.post('/v1/action-definitions', { token: carol, body: deliveryDateAction(), headers: idem('action-def') }), 201, 'definition of the action');
};

/** 5. Application: sorting queue (list of objects) and panel (fresh). */
const app: Stage = async (t, world) => {
  const carol = tokenOf(t, world, 'carol');
  const queue = objectQuery(world.tenantA, 'order', { filters: [{ property: 'status', operator: 'eq', value: str('delayed') }], select: ['orderId', 'status', 'region'], orderBy: [{ property: 'orderId', direction: 'asc' }], limit: 50 });
  const body = { kind: 'operational', title: `Triagem de pedidos atrasados F2 ${world.round}`, widgets: [{ id: 'fila', title: 'Fila de triagem', kind: 'object_list', query: queue }, { id: 'frescor', title: 'Frescor dos pedidos', kind: 'freshness', query: objectQuery(world.tenantA, 'order') }] };
  const created = await t.api.post('/v1/apps', { token: carol, body, headers: idem('app') });
  const draft = ok(created, 201, 'application draft');
  const published = ok(await t.api.post(`/v1/apps/${(draft.application ?? draft).ref.id}/publish`, { token: carol, body: undefined, headers: { 'if-match': created.headers.etag!, ...idem('app-publish') } }), 201, 'application publication');
  // The route returns the Application (raction) or ApplicationVersion (publication, with Application inside): accepts both forms.
  const refOfApp = (reply: any): ResourceRef => (reply.application ?? reply).ref;
  world.appId = refOfApp(draft).id;
  world.appVersion = refOfApp(published).version;
};

/** 6. Tess: synthetic provider (local runner model), model, routing policy and agent. No real key. */
const tess: Stage = async (t, world) => {
  const carol = tokenOf(t, world, 'carol');
  const A = world.tenantA;
  const provider = ok(await t.api.post('/v1/providers', { token: carol, body: { id: 'sintetico', kind: 'local', endpoint: 'http://modelo-sintetico:8080/v1', regions: ['lab'], retention: 'none', allowed: true }, headers: idem('provider') }), 201, 'provedor');
  const model = ok(await t.api.post('/v1/models', { token: carol, body: {
    id: 'sintetico-1', provider: provider.ref, providerModelId: 'sintetico-test', providerRevision: 'fixo', reproducibility: 'pinned', capabilities: ['text'], contextTokens: 200000,
    price: { currency: 'USD', inputPerMillion: '0', outputPerMillion: '0', observedAt: '2026-10-28T00:00:00Z' }, allowed: true,
  }, headers: idem('model') }), 201, 'modelo');
  const policy = ok(await t.api.post('/v1/routing-policies', { token: carol, body: {
    id: 'fixa', mode: 'fixed', allowedModels: [model.ref], regions: ['lab'], retention: 'none', externalContextAllowed: false, budgetUsd: '0', rules: { pinnedByMode: { ask: 'sintetico-1', explain: 'sintetico-1', act: 'sintetico-1' } },
  }, headers: idem('policy') }), 201, 'routing policy');
  const agent = ok(await t.api.post('/v1/agents', { token: carol, body: agentSpec(`triagem-${world.round}`, policy.ref.id), headers: idem('agent') }), 201, 'agente');
  world.provider = { providerId: provider.ref.id, modelId: model.ref.id, policyId: policy.ref.id, agentId: agent.ref?.id ?? agent.id };
  await modelControl.reset();
};

export const agentSpec = (id: string, modelPolicy: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, instructions: 'Explique em português, cite a revisão do objeto e só proponha ações pelo registro.', modelPolicy, tools: [{ name: 'object', maxCalls: 2 }, { name: 'propose_action', maxCalls: 1 }],
  maxSteps: 4, maxOutputTokens: 512, classification: 'internal', policyDocuments: [], memoryExtraction: false, ...extra,
});

export const tessBudget = { cpuMillis: 1000, memoryBytes: 1_000_000, timeoutSeconds: 30, inputBytes: 400_000, outputBytes: 32_000, egressHosts: [] as string[], maxCalls: 8 };

/** Reference of an object with the revision that the questioner sees (the source that Tess cites). */
export async function objectSource(t: Tools, token: string, objectId: string): Promise<{ source: ResourceRef; objectRef: any; revision: number; body: any }> {
  const read = ok(await t.api.get(`/v1/objects/${encodeURIComponent(objectId)}`, { token }), 200, `objeto ${objectId}`);
  return { source: { ...read.object.resource, version: `r${read.object.revision}` }, objectRef: read.object, revision: read.object.revision, body: read };
}

export async function conversation(t: Tools, token: string, agentId: string, tenant: string): Promise<any> {
  const created = await t.api.post('/v1/conversations', { token, body: { agent: ref(tenant, 'agent', agentId, 'r1') }, headers: idem('conversation') });
  return { ...ok(created, 201, 'conversa'), etag: created.headers.etag };
}

/** Ask Tess (real route) and measure latency; guard cost and tokens that the provider reported ("not measured" when not informed). */
export async function ask(t: Tools, world: FlowWorld, token: string, agentId: string, mode: 'ask' | 'explain' | 'act', prompt: string, sources: ResourceRef[], conv?: any): Promise<{ reply: Reply; conv: any; ms: number }> {
  const c = conv ?? (await conversation(t, token, agentId, world.tenantA));
  const started = Date.now();
  const reply = await t.api.post(`/v1/agents/${agentId}/invocations`, { token, body: { mode, conversation: c.ref, prompt, sources, budget: tessBudget }, headers: { 'if-match': c.etag ?? `"${c.revision}"`, prefer: 'wait=110', ...idem('tess') } });
  return { reply, conv: c, ms: Date.now() - started };
}

export async function recordMetrics(t: Tools, world: FlowWorld, token: string, mode: string, reply: Reply, ms: number): Promise<void> {
  const ids: string[] = reply.body?.modelInvocations?.map((item: { id: string }) => item.id) ?? [];
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  let costUsd: string | null = null;
  let costKind: string | null = null;
  for (const id of ids) {
    const invocation = await t.api.get(`/v1/model-invocations/${id}`, { token });
    const usage = invocation.body?.usage;
    if (invocation.status !== 200 || !usage) continue;
    if (typeof usage.inputTokens === 'number') inputTokens = (inputTokens ?? 0) + usage.inputTokens;
    if (typeof usage.outputTokens === 'number') outputTokens = (outputTokens ?? 0) + usage.outputTokens;
    if (typeof usage.costUsd === 'string') costUsd = usage.costUsd;
    costKind = usage.costKind ?? costKind;
  }
  world.tessMetrics.push({ mode, ms, inputTokens, outputTokens, costUsd, costKind });
}

/** 6 (Ask) and 7 (Act → Approv). Ask quotes sources; Act only creates the proposal; Approv is of the person. */
const tessAsk: Stage = async (t, world) => {
  const ana = tokenOf(t, world, 'ana');
  const { source } = await objectSource(t, ana, 'delivery:ENT-01');
  const out = await ask(t, world, ana, world.provider!.agentId, 'explain', 'Por que a entrega ENT-01 está atrasada?', [source]);
  ok(out.reply, 200, 'Tess explain');
  await recordMetrics(t, world, ana, 'explain', out.reply, out.ms);
};

const approve: Stage = async (t, world) => {
  const ana = tokenOf(t, world, 'ana');
  const delivery = 'delivery:ENT-01';
  const before = await objectSource(t, ana, delivery);
  // The Tess (synthetic model) asks for the proposal tool; the runtime creates only the proposal.
  await modelControl.script([{ toolCalls: [{ name: 'propose_action', arguments: { definition: ref(world.tenantA, 'action', deliveryDateActionId, 'v1'), input: { delivery: str(delivery), newDate: day('2026-10-05') }, readSet: [before.objectRef] } }] }, { answer: 'Proposta criada; aguarda o Approve de uma pessoa.', citations: [] }]);
  const out = await ask(t, world, ana, world.provider!.agentId, 'act', 'Proponha mover a data operacional da ENT-01 para 05/10/2026.', [before.source]);
  const invocation = ok(out.reply, [200, 202], 'Tess act');
  await recordMetrics(t, world, ana, 'act', out.reply, out.ms);
  const proposalId: string = invocation.proposal.id;
  const proposalReply = await t.api.get(`/v1/action-proposals/${proposalId}`, { token: ana });
  const proposal = ok(proposalReply, 200, 'proposta');
  const approval = await t.api.post(`/v1/action-proposals/${proposalId}/approval`, { token: ana, body: { previewDigest: proposal.previewDigest, inputDigest: proposal.inputDigest, decision: 'approve' }, headers: { 'if-match': proposalReply.headers.etag!, ...idem('approve') } });
  const approved = ok(approval, 201, 'Approve humano');
  const invoked = ok(await t.api.post('/v1/action-invocations', { token: ana, body: { proposal: proposal.ref, approval: approved.ref, expectedPreviewDigest: proposal.previewDigest }, headers: idem('invoke') }), 202, 'Invoking the action');
  const after = await objectSource(t, ana, delivery);
  world.action = { proposalId, approvalId: approved.ref.id, invocationId: invoked.ref.id, delivery, revisionBefore: before.revision, revisionAfter: after.revision };
};

const memory: Stage = async (t, world) => {
  const ana = tokenOf(t, world, 'ana');
  const text = `Prefiro respostas curtas sobre atrasos F2 ${world.round}`;
  const created = ok(await t.api.post('/v1/memories', { token: ana, body: { scope: 'personal', binding: null, text, reason: 'Preferência informada pela pessoa', kind: 'preference', sources: [ref(world.tenantA, 'workspace', WS1, 'current')], explicitRequest: true }, headers: idem('memory') }), 201, 'created memory');
  world.memory = { id: created.ref.id, text, forgotten: false };
};

const order: Array<[number, Stage]> = [[1, ingestion], [2, sql], [3, pipeline], [4, ontology], [5, app], [6, tess], [7, tessAsk], [8, approve], [9, memory]];

/** It makes the missing steps up to `upTo` (1 intake, 2 SQL, 3 pipeline, 4 ontology, 5 app, 6 provedor/agente, 7 Ask, 8 Approve, 9 memory). */
export async function ensure(t: Tools, upTo: number): Promise<FlowWorld> {
  let world = load();
  if (world.done.length === 0 && !existsSync(file())) {
    world = empty(config().round);
    await base(t, world);
    save(world);
  }
  for (const [step, stage] of order) {
    if (step > upTo || world.done.includes(step)) continue;
    await stage(t, world);
    world.done.push(step);
    save(world);
  }
  return world;
}

/** Lines and summary of the contents of the F2 tenants in all table with tenant_id of the flow schemes (the footprint to prove "no effect"). */
export const f2Schemas = ['fundacao', 'dados', 'operacao', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess'] as const;
export async function footprint(t: Tools, tenants: string[], only?: RegExp): Promise<Record<string, { rows: number; checksum: string }>> {
  const { rows: tables } = await t.db.admin.query<{ table_schema: string; table_name: string }>(
    `SELECT c.table_schema, c.table_name FROM information_schema.columns c JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name
      WHERE c.column_name = 'tenant_id' AND c.table_schema = ANY($1::text[]) AND x.table_type = 'BASE TABLE' ORDER BY 1, 2`, [[...f2Schemas]]);
  const result: Record<string, { rows: number; checksum: string }> = {};
  for (const { table_schema, table_name } of tables) {
    const name = `${table_schema}.${table_name}`;
    if (!/^[a-z_]+$/.test(table_schema) || !/^[a-z_0-9]+$/.test(table_name) || (only && !only.test(name))) continue;
    // Tables that change on their own at each request (sessions, shuttles, telemetry) do not prove business effect.
    if (/(^|\.)(idempotency|sessions|rate_limits|audit_cursor)$/.test(name)) continue;
    const { rows } = await t.db.admin.query<{ n: string; checksum: string }>(`SELECT count(*) AS n, COALESCE(md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))), '') AS checksum FROM ${name} x WHERE x.tenant_id = ANY($1::text[])`, [tenants]);
    result[name] = { rows: Number(rows[0]!.n), checksum: rows[0]!.checksum };
  }
  return result;
}

/** The business tables of the flow (not the catalog support) for proofs of "nothing has been recorded". */
export const businessTables = /^(ontologia|acoes|aplicacoes|tess|transformacao)\./;
export { principalOf };
