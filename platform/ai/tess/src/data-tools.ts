import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { ResourceRef, Run } from '@datacube/contracts-ts';
import type { QueriesService } from '@datacube/queries';
import { maxSqlChars } from './protocol.ts';
import type { Context, Scope } from './store.ts';

/** Data tool ports: the same ones DAT-83 (Tess Agents) uses, the catalog and the queries/runs owner, always with the identity of the person. */
export interface DataPorts {
  catalog?: CatalogService;
  queries?: Partial<Pick<QueriesService, 'save' | 'run'>>;
  runs?: {
    getRun(s: Scope['session'], i: Scope['identity'], id: string, ctx: { requestId: string }): Promise<{ ok: true; value: Run } | { ok: false; refusal: Refusal }>;
    /** Cancel the run in flight when the person for the summons (DAT-173). Run already finished is not cancelled: the door ignores. */
    cancelRun?(s: Scope['session'], i: Scope['identity'], id: string, ctx: { requestId: string }): Promise<void>;
  };
}
export interface FoundTable { name: string; datasetRef: ResourceRef; columns: Array<{ name: string; type: string }>; classification: string }
export interface SqlOutcome { columns: string[]; rows: Array<Array<string | null>>; total: number; truncated: boolean; runId: string; datasets: ResourceRef[] }

export const maxRows = 100, maxFound = 10, maxListed = 50;
const unavailable = (): Refusal => new Refusal(503, 'dependency_unavailable');

/** Legible error for the template and screen: it is not a failure of the invocation, the step gets `failed` and the conversation follows. */
export class ToolFailure extends Error {}

/** Read only: a SELECT/WITH command, without writing, without file and without external read function. Closed failure; the owner wants to validate table names. */
export function readOnlyViolation(sql: string): string | null {
  const bare = sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').replace(/'(?:[^']|'')*'/g, "''").trim().replace(/;\s*$/, '');
  if (!bare || sql.length > maxSqlChars) return 'SQL vazio ou grande demais.';
  if (!/^(select|with)\b/i.test(bare)) return 'Só leitura: o SQL precisa começar com SELECT ou WITH.';
  if (bare.includes(';')) return 'Só um comando por vez.';
  if (/\b(insert|update|delete|drop|create|alter|truncate|copy|attach|detach|install|load|pragma|call|set|export|import|vacuum|merge|grant|revoke|replace\s+into|into)\b/i.test(bare.replace(/\*\s+replace\s*\(/gi, '*'))) return 'Só leitura: escrever, alterar ou apagar não é permitido.';
  if (/\b(read_[a-z_]+|[a-z]+_scan|glob|sniff_csv|duckdb_[a-z_]+|query_table|http[a-z_]*)\s*\(/i.test(bare)) return 'Funções de leitura de arquivo ou rede não são permitidas.';
  if (/\b(from|join)\s*'/i.test(bare)) return 'Leitura direta de arquivo não é permitida; use o nome da tabela.';
  return null;
}

const tokens = (text: string): string[] => [...new Set(text.toLocaleLowerCase('pt-BR').split(/[^\p{L}\p{N}_]+/u).filter(token => token.length >= 3))];
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** List readable tables by name using catalog permissions and the owner's ACL. Apply column policies before returning results. */
export async function findTables(scope: Scope, ports: DataPorts, query: string, ctx: Context): Promise<{ found: FoundTable[]; available: string[]; listing?: { tables: string[]; total: number; truncated: boolean } }> {
  const catalog = ports.catalog;
  if (!catalog) throw unavailable();
  const { session: s, identity: i } = scope;
  const wanted = tokens(query), whole = query.trim().toLocaleLowerCase('pt-BR'), listAll = whole === '';
  const everything: string[] = [];
  const candidates: Array<{ score: number; catalog: string; schema: string; name: string }> = [];
  const available: string[] = [];
  let scanned = 0;
  const pages = async <T>(next: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null } | Denied>, each: (item: T) => Promise<void>): Promise<void> => {
    let cursor: string | undefined;
    for (let n = 0; n < 5; n++) {
      const page = await next(cursor);
      if (page instanceof Denied) return;
      for (const item of page.items) await each(item);
      if (!page.nextCursor || scanned >= 500) return;
      cursor = page.nextCursor;
    }
  };
  await pages(cursor => catalog.listCatalogs(s, i, { limit: 50, ...(cursor ? { cursor } : {}) }, ctx), async c => {
    await pages(cursor => catalog.listSchemas(s, i, c.name, { limit: 50, ...(cursor ? { cursor } : {}) }, ctx), async sc => {
      await pages(cursor => catalog.listTables(s, i, c.name, sc.name, { limit: 100, ...(cursor ? { cursor } : {}) }, ctx), async t => {
        scanned++;
        const full = `${t.catalog}.${t.schema}.${t.name}`, lower = full.toLocaleLowerCase('pt-BR');
        if (available.length < 20) available.push(full);
        if (listAll) everything.push(full);
        const score = listAll ? 1 : (lower === whole ? 100 : 0) + (lower.includes(whole) ? 10 : 0) + wanted.filter(token => lower.includes(token)).length;
        if (score > 0) candidates.push({ score, catalog: t.catalog, schema: t.schema, name: t.name });
      });
    });
  });
  candidates.sort((a, b) => b.score - a.score || `${a.catalog}.${a.schema}.${a.name}`.localeCompare(`${b.catalog}.${b.schema}.${b.name}`));
  const found: FoundTable[] = [];
  for (const item of candidates.slice(0, maxFound)) {
    const detail = await catalog.getTable(s, i, { catalog: item.catalog, schema: item.schema, table: item.name }, ctx);
    if (detail instanceof Denied) continue;
    found.push({ name: `${item.catalog}.${item.schema}.${item.name}`, datasetRef: detail.dataset, columns: detail.columns.map(c => ({ name: c.name, type: c.type })), classification: detail.classification });
  }
  if (listAll) {
    // List: catalog names and schema, sorted, up to maxListed; the rest is warned (truncated). Same origin and same ACL of Catalog.
    const sorted = everything.sort((a, b) => a.localeCompare(b));
    return { found, available: [], listing: { tables: sorted.slice(0, maxListed), total: sorted.length, truncated: sorted.length > maxListed } };
  }
  return { found, available: found.length ? [] : available };
}

const cellText = (cell: { type: string; value: unknown }): string | null => (cell.value === null || cell.value === undefined ? null : String(cell.value).slice(0, 1000));

/**
 * * Validates SQL (read only) and admits it by the owner queries with the current identity: the owner resolves the names of the tables by the person ACL
 * and the dataset of each one needs to remain readable. Returns the real run; Nothing is executed here and there is never a result invented.
 */
export async function submitSql(scope: Scope, ports: DataPorts, sql: string, key: string, timeoutSeconds: number, ctx: Context): Promise<{ runId: string; datasets: ResourceRef[] }> {
  const { queries, catalog } = ports;
  if (!queries?.save || !queries.run || !catalog) throw unavailable();
  const { session: s, identity: i } = scope;
  const violation = readOnlyViolation(sql);
  if (violation) throw new ToolFailure(violation);
  const stable = digest({ tenant: s.tenantId, workspace: i.principal.workspaceId, subject: i.principal.subjectId, key }).slice(7);
  let saved;
  try {
    saved = await queries.save(s, i, { queryId: `sample-tess-${stable}`, sql: sql.trim().replace(/;\s*$/, ''), dialect: 'duckdb', parameters: null, parameterDefaults: {}, datasets: [], context: { catalog: 'workspace', schema: 'default' } }, `save-${stable}`, { ...ctx, internal: true });
  } catch (error) {
    if (error instanceof Refusal && error.status === 400) throw new ToolFailure('SQL recusado: confira a sintaxe e use o nome completo catálogo.esquema.tabela.');
    throw error;
  }
  if (saved instanceof Denied) throw new ToolFailure('Tabela não encontrada ou sem permissão de leitura.');
  if (saved.datasets.length === 0 || saved.datasets.length > 8) throw new ToolFailure('A consulta precisa ler de 1 a 8 tabelas.');
  const datasets: ResourceRef[] = [];
  for (const dataset of saved.datasets) {
    const access = await catalog.datasetAccess(s, i, dataset.id, { ...ctx, datasetWorkspaceId: dataset.workspaceId });
    if (access instanceof Denied) throw new ToolFailure('Tabela não encontrada ou sem permissão de leitura.');
    datasets.push(access.snapshot.resource);
  }
  const submitted = await queries.run(s, i, { query: saved.ref, parameters: {}, budget: { cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: Math.max(1, Math.min(60, timeoutSeconds)), inputBytes: 1048576, outputBytes: 1048576, egressHosts: [], maxCalls: 0 } }, `run-${stable}`, ctx);
  if (!submitted.ok) {
    if (submitted.refusal.status === 429) throw submitted.refusal;
    throw new ToolFailure('A execução não foi aceita (' + submitted.refusal.code + ').');
  }
  return { runId: submitted.value.run.ref.id, datasets };
}

/** Time-limits for the run (DAT-176 T4 part 2): the execution deadline account of the start of execution, not of the queue; the queue (computing) has its own limit. */
export const computeWait = { executionMs: 100_000, queueCapMs: 360_000, reserveMs: 15_000 };
export interface WaitOptions {
  /** Total time limit for invocation now (change when queue extends budget). */
  deadline(): number;
  /** Move the call time to that instant (never back): the queue does not spend the budget. It is only called while the run waits for the compute. */
  extendTo(deadlineMs: number): void;
  /** Called once when entering the queue and once at start executing; the caller records the state of the step. */
  onWaiting?(): Promise<void>;
  onStarted?(): Promise<void>;
  executionMs?: number; queueCapMs?: number; reserveMs?: number;
  now?(): number;
}
/**
 * * Run `accepted`/`queued` = compute still on (cold break): does not spend
 * the execution period or the invocation budget until `queueCapMs`. `null` = time out without
 * final status; `phase` says where (row or execution).
 */
export async function waitRun(auth: <T>(fn: (scope: Scope) => Promise<T>) => Promise<T>, ports: DataPorts, runId: string, opts: WaitOptions, ctx: Context): Promise<{ run: Run | null; phase: 'queued' | 'running' }> {
  const runs = ports.runs;
  if (!runs) throw unavailable();
  const final = new Set(['succeeded', 'failed', 'canceled', 'expired']), waiting = new Set(['accepted', 'queued']);
  const now = opts.now ?? Date.now, executionMs = opts.executionMs ?? computeWait.executionMs, queueCap = opts.queueCapMs ?? computeWait.queueCapMs, reserve = opts.reserveMs ?? computeWait.reserveMs;
  let phase: 'queued' | 'running' = 'running', queuedSince = 0, remaining = 0, startedAt = now();
  for (let delay = 150; ; delay = Math.min(1000, delay * 2)) {
    const at = now();
    const run = await auth(async ({ session, identity }) => {
      const read = await runs.getRun(session, identity, runId, ctx);
      if (!read.ok) throw new ToolFailure('Não foi possível ler o estado da execução.');
      return read.value;
    });
    if (final.has(run.state)) return { run, phase };
    if (waiting.has(run.state)) {
      if (phase !== 'queued') { phase = 'queued'; queuedSince = at; remaining = Math.max(0, opts.deadline() - at); await opts.onWaiting?.(); }
      else opts.extendTo(at + remaining + 2000);
      if (at - queuedSince >= queueCap) return { run: null, phase };
      delay = 1000;
    } else {
      if (phase === 'queued') { phase = 'running'; startedAt = at; await opts.onStarted?.(); }
      const until = Math.min(opts.deadline() - reserve, startedAt + executionMs);
      if (at + delay >= until) return { run: null, phase };
    }
    await sleep(delay);
  }
}

/** Columns, up to 100 lines and the total run result, read by the owner catalog (same ACL and run policy). */
export async function readSqlResult(scope: Scope, ports: DataPorts, runId: string, datasets: ResourceRef[], ctx: Context): Promise<SqlOutcome> {
  const catalog = ports.catalog;
  if (!catalog) throw unavailable();
  const { session: s, identity: i } = scope;
  const first = await catalog.readResult(s, i, runId, { limit: maxRows }, ctx);
  if (first instanceof Denied) throw new ToolFailure('O resultado não está disponível para você.');
  const columns = first.schema.columns.map(c => c.name);
  const rows = first.rows.slice(0, maxRows).map(row => row.map(cell => cellText(cell as { type: string; value: unknown })));
  let total = first.rows.length, cursor = first.page.nextCursor, pages = 0;
  while (cursor && pages++ < 20) {
    const page = await catalog.readResult(s, i, runId, { limit: 1000, cursor }, ctx);
    if (page instanceof Denied) break;
    total += page.rows.length;
    cursor = page.page.nextCursor;
  }
  return { columns, rows, total, truncated: total > rows.length || cursor !== null, runId, datasets };
}

/** Step text when the run_sql run does not end within time. It only says "cancelled" if the port has cancelRun (when missing, it only reports that it is not finished). */
export function deadlineText(runId: string, canCancel: boolean, cancelNote = ''): string {
  return canCancel
    ? `A execução ${runId} não terminou no prazo e foi cancelada (prazo esgotado); nenhum resultado foi lido.${cancelNote} Diga isso à pessoa, sem inventar números.`
    : `A execução ${runId} não terminou no prazo; nenhum resultado foi lido. Diga isso à pessoa, sem inventar números.`;
}
