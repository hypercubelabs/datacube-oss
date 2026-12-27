// Suggest ontology with Tess (owner Ontology). The request advances with each reading without background process:
//   measure: a count query and one sample per table, by the owner queries with the identity of the person you requested (SQL Editor's same ACL);
//   link: the engine (ontology/suggest.ts) proposes the candidates and a batch query proves how many values are in the target key;
//   name: Tess gives names and descriptions and chooses between tied tips (ontology-suggest-tess.ts), out of transaction, by route;
//   write: the suggested types have seen drafts in a new branch, which follows proposal, approval and merge like any branch.
// Sensitive column: detection of data classification, column masked by governance or value that the classifier recognizes in the sample. It is never key or
// connection, and its sample is not recorded or sent. Nothing here invents number: everything comes from the actual executions.
import { createHash, randomBytes } from 'node:crypto';
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { classifyColumn } from '@datacube/catalog';
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { LogicalColumn, ResourceRef, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { OntologyService } from '@datacube/ontology';
import { buildSuggestion, planProbes } from '@datacube/ontology/suggest';
import type { ColumnProfile, Overlap, ProbePlan, SkippedTable, Suggestion, TableProfile } from '@datacube/ontology/suggest';
import type { QueriesService } from '@datacube/queries';
import type { RunsService } from '@datacube/runs';
import type { Naming, NamingInput, NamingOutcome } from './ontology-suggest-tess.ts';

type Ctx = { requestId: string };
export interface SuggestPorts {
  catalog: Pick<CatalogService, 'listTables' | 'datasetAccess' | 'readResult'>;
  queries: Pick<QueriesService, 'save' | 'run'>;
  runs: Pick<RunsService, 'getRun'>;
  ontology: Pick<OntologyService, 'listTypes' | 'createBranch' | 'putBranchResource'>;
}
interface Request { catalog: string; schema: string; tables: string[]; sendSamples: boolean; useSavedQueries: boolean; branchName: string; groups?: string[] }
/** Phase execution. No `runId` still waits in queue (maximum MAX_IN_FLIGHT per request); `state` guard the end of it. SQL and key are saved
 * to resend the execution that the commit refused because workspace permissions changed in the middle (`attempts` counts uploads, `resubmits` references). */
interface PendingRun { runId: string; purpose: 'counts' | 'sample' | 'probes'; table?: string; probes?: Array<{ child: { table: string; column: string }; parent: { table: string; column: string } }>; sql?: string; key?: string; attempts?: number; resubmits?: number; state?: string }
interface Row {
  suggestion_id: string; owner_subject_id: string; state: 'running' | 'ready' | 'failed' | 'canceled'; phase: 'measure' | 'link' | 'write' | 'done';
  request: Request; runs: PendingRun[]; profiles: StoredProfile[] | null; plan: StoredPlan | null; result: Suggestion | null; branch_id: string | null;
  error_code: string | null; error_message: string | null; revision: number; created_at: Date; updated_at: Date;
}
/** Recorded measurement: column counts, no samples. */
interface StoredProfile { table: string; dataset: ResourceRef; rows: number | null; columns: Array<{ column: LogicalColumn; nonNull: number | null; distinct: number | null; sensitive: boolean }>; skipped?: SkippedTable['reason'] }
interface StoredPlan {
  keys: Array<[string, ProbePlan['keys'] extends Map<string, infer V> ? V : never]>; skipped: SkippedTable[]; candidates: ProbePlan['candidates']; overlaps: Overlap[];
  /** Measurement sample executions: reread only when you ask Tess for names (the sample is never recorded). */
  sampleRuns?: Array<{ runId: string; table: string }>;
  /** Who is asking Tess for names now (ISO time): another reading does not repeat the call while it is worth. */
  namingSince?: string;
  naming?: NamingOutcome['outcome'];
}

/** Classes that only look at the value format and confuse internal codes (PED-1001 looks like a board): not enough to call the staff
 * column. The revised detection of data classification and governance mask continue to be valid for any class. */
const structuralClasses = new Set(['class.license_plate', 'class.url', 'class.vin', 'class.imei', 'class.mac_address', 'class.swift_code', 'class.medical_device_id', 'class.location', 'class.geo_coordinates']);
const MAX_COLUMNS = 200, SAMPLE_ROWS = 50, PROBES_PER_RUN = 6, NAMING_LEASE_MS = 120_000, SAMPLES_PER_COLUMN = 5, MAX_IN_FLIGHT = 4, MAX_RESUBMITS = 2;
const budget = { cpuMillis: 60_000, memoryBytes: 268_435_456, timeoutSeconds: 60, inputBytes: 1_048_576, outputBytes: 1_048_576, egressHosts: [], maxCalls: 0 };
const finalRun = new Set(['succeeded', 'failed', 'canceled', 'expired']);
const q = (name: string) => '"' + name.replace(/"/g, '""') + '"';
const fqn = (r: Request, table: string) => `${q(r.catalog)}.${q(r.schema)}.${q(table)}`;
const full = (r: Request, table: string) => `${r.catalog}.${r.schema}.${table}`;
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const hiddenSuggestion = () => new Refusal(404, 'not_found');
const columnsSql = 'suggestion_id, owner_subject_id, state, phase, request, runs, profiles, plan, result, branch_id, error_code, error_message, revision, created_at, updated_at';

export function createSuggestionService(ports: SuggestPorts) {
  const stable = (i: ResolvedIdentity, ...parts: string[]) => createHash('sha256').update([i.principal.workspaceId, i.principal.subjectId, ...parts].join('\n')).digest('hex').slice(0, 32);

  async function submit(s: TenantSession, i: ResolvedIdentity, sql: string, key: string, ctx: Ctx): Promise<string> {
    const saved = await ports.queries.save(s, i, { queryId: `sample-sugestao-${key}`, sql, dialect: 'duckdb', parameters: null, parameterDefaults: {}, datasets: [], context: { catalog: 'workspace', schema: 'default' } }, `save-sugestao-${key}`, { ...ctx, internal: true } as Ctx);
    if (saved instanceof Denied) throw hiddenSuggestion();
    const submitted = await ports.queries.run(s, i, { query: saved.ref, parameters: {}, budget }, `run-sugestao-${key}`, ctx);
    if (!submitted.ok) throw submitted.refusal;
    return submitted.value.run.ref.id;
  }
  /** Sends the executions waiting for a slot to queue, without going beyond MAX_IN_FLIGHT running. Full queue (429) is no error: try at the next reading. */
  async function pump(s: TenantSession, i: ResolvedIdentity, row: { suggestion_id: string; runs: PendingRun[] }, ctx: Ctx) {
    let inFlight = row.runs.filter(r => r.runId && !r.state).length;
    for (const run of row.runs) {
      if (run.runId || inFlight >= MAX_IN_FLIGHT) continue;
      const attempt = (run.attempts ?? 0) + 1;
      try { run.runId = await submit(s, i, run.sql!, stable(i, row.suggestion_id, run.key!, String(attempt)), ctx); }
      catch (error) { if (error instanceof Refusal && error.status === 429) { run.attempts = attempt; break; } throw error; }
      run.attempts = attempt;
      inFlight += 1;
    }
  }
  const queued = (purpose: PendingRun['purpose'], sql: string, key: string, extra: Partial<PendingRun> = {}): PendingRun => ({ runId: '', purpose, sql, key, ...extra });
  async function readAll(s: TenantSession, i: ResolvedIdentity, runId: string, ctx: Ctx): Promise<{ names: string[]; rows: TypedValue[][] }> {
    const rows: TypedValue[][] = [];
    let names: string[] = [], cursor: string | undefined, pages = 0;
    do {
      const page = await ports.catalog.readResult(s, i, runId, { limit: 1000, ...(cursor ? { cursor } : {}) }, ctx);
      if (page instanceof Denied) throw hiddenSuggestion();
      names = page.schema.columns.map(c => c.name);
      rows.push(...page.rows);
      cursor = page.page.nextCursor ?? undefined;
    } while (cursor && ++pages < 20);
    return { names, rows };
  }
  const num = (cell: TypedValue | undefined): number => cell && cell.value !== null && cell.value !== undefined ? Number(cell.value) : 0;
  const text = (cell: TypedValue | undefined): string | null => cell && cell.value !== null && cell.value !== undefined ? String(cell.value).slice(0, 200) : null;

  async function load(s: TenantSession, i: ResolvedIdentity, id: string, lock = false): Promise<Row> {
    const row = (await s.query<Row>(`SELECT ${columnsSql} FROM ontologia.ontology_suggestions WHERE tenant_id=$1 AND workspace_id=$2 AND suggestion_id=$3 AND owner_subject_id=$4${lock ? ' FOR UPDATE' : ''}`, [s.tenantId, i.principal.workspaceId, id, i.principal.subjectId])).rows[0];
    if (!row) throw hiddenSuggestion();
    return row;
  }
  async function save(s: TenantSession, i: ResolvedIdentity, row: Row) {
    await s.query(`UPDATE ontologia.ontology_suggestions SET state=$4, phase=$5, runs=$6, profiles=$7, plan=$8, result=$9, branch_id=$10, error_code=$11, error_message=$12, revision=revision+1, updated_at=clock_timestamp()
      WHERE tenant_id=$1 AND workspace_id=$2 AND suggestion_id=$3`,
    [s.tenantId, i.principal.workspaceId, row.suggestion_id, row.state, row.phase, JSON.stringify(row.runs), row.profiles === null ? null : JSON.stringify(row.profiles), row.plan === null ? null : JSON.stringify(row.plan), row.result === null ? null : JSON.stringify(row.result), row.branch_id, row.error_code, row.error_message]);
  }
  const fail = (row: Row, code: string, message: string) => { row.state = 'failed'; row.runs = []; row.error_code = code; row.error_message = message.slice(0, 500); };
  /** The true cause of execution that did not end, in words of those who use (the code comes from the Run Problem). */
  const runFailure = (code: string) =>
    code === 'policy_revoked' ? 'Permissions in this workspace changed while the tables were being measured, several times in a row. Try again in a moment.'
    : code === 'canceled' ? 'A measurement was canceled before it finished. Try again.'
    : code === 'expired' || code === 'lease_expired' ? 'A measurement took longer than allowed. Choose fewer or smaller tables and try again.'
    : code === 'quota_exceeded' ? 'A measurement went over its memory or output limit. Choose fewer columns or smaller tables and try again.'
    : code === 'not_found' || code === 'forbidden' ? 'A table is no longer readable with your permissions.'
    : 'A measurement query failed. Open Query History to see why, then try again.';

  /** Creates the request: check the tables through the catalog (what the person does not read stays out) and shoots the measurements. */
  async function start(s: TenantSession, i: ResolvedIdentity, body: unknown, ctx: Ctx) {
    if (!isValid('OntologySuggestionRequest', body)) throw invalid('body');
    const r = body as Request;
    if (!r.branchName.trim()) throw invalid('branchName');
    const listed = new Map<string, ResourceRef>();
    let cursor: string | undefined;
    for (let n = 0; n < 50; n++) {
      const page = await ports.catalog.listTables(s, i, r.catalog, r.schema, { limit: 100, ...(cursor ? { cursor } : {}) }, ctx);
      if (page instanceof Denied) throw hiddenSuggestion();
      for (const t of page.items) listed.set(t.name, t.dataset);
      cursor = page.nextCursor ?? undefined;
      if (!cursor) break;
    }
    const id = `sg-${randomBytes(6).toString('hex')}`, profiles: StoredProfile[] = [], runs: PendingRun[] = [];
    for (const table of r.tables) {
      const dataset = listed.get(table);
      if (!dataset) { profiles.push({ table: full(r, table), dataset: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: 'dataset', id: 'unknown', version: '0' }, rows: null, columns: [], skipped: 'no_access' }); continue; }
      const access = await ports.catalog.datasetAccess(s, i, dataset.id, { ...ctx, datasetWorkspaceId: dataset.workspaceId } as Ctx);
      if (access instanceof Denied) { profiles.push({ table: full(r, table), dataset, rows: null, columns: [], skipped: 'no_access' }); continue; }
      if (access.rowFilter !== null || access.decision.rowFilterDigest !== null) { profiles.push({ table: full(r, table), dataset, rows: null, columns: [], skipped: 'row_filter' }); continue; }
      const allowed = new Set(access.decision.allowedColumns), masked = access.governance?.maskedColumns ?? new Set<string>();
      const detected = new Set((await s.query<{ column_name: string }>('SELECT DISTINCT column_name FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 AND NOT excluded', [s.tenantId, dataset.workspaceId, dataset.id])).rows.map(x => x.column_name));
      const columns = access.schema.columns.filter(c => allowed.has(c.name)) as LogicalColumn[];
      if (columns.length > MAX_COLUMNS) { profiles.push({ table: full(r, table), dataset, rows: null, columns: [], skipped: 'too_wide' }); continue; }
      profiles.push({ table: full(r, table), dataset, rows: null, columns: columns.map(c => ({ column: c, nonNull: null, distinct: null, sensitive: masked.has(c.name) || detected.has(c.name) })) });
      const counts = ['count(*) AS "rows"', ...columns.flatMap((c, n) => [`count(${q(c.name)}) AS "n${n}"`, `count(DISTINCT ${q(c.name)}) AS "d${n}"`])].join(', ');
      runs.push(queued('counts', `SELECT ${counts} FROM ${fqn(r, table)}`, `counts\n${table}`, { table: full(r, table) }));
      const unmasked = columns.filter(c => !masked.has(c.name) && c.type === 'string');
      if (unmasked.length) runs.push(queued('sample', `SELECT ${unmasked.map(c => q(c.name)).join(', ')} FROM ${fqn(r, table)} LIMIT ${SAMPLE_ROWS}`, `sample\n${table}`, { table: full(r, table) }));
    }
    await s.query(`INSERT INTO ontologia.ontology_suggestions (tenant_id, workspace_id, suggestion_id, owner_subject_id, state, phase, request, runs, profiles) VALUES ($1,$2,$3,$4,'running','measure',$5,$6,$7)`,
      [s.tenantId, i.principal.workspaceId, id, i.principal.subjectId, JSON.stringify(r), JSON.stringify(runs), JSON.stringify(profiles)]);
    const row = await load(s, i, id, true);
    const readable = profiles.filter(p => !p.skipped);
    const typed = readable.length ? await typedTables(s, i, profiles, ctx) : new Map();
    if (runs.length === 0) fail(row, 'nothing_to_read', 'None of the chosen tables can be read with your permissions.');
    // All the legible tables already have type: warns now, without measuring (measure would only serve to connect new tables to them).
    else if (readable.every(p => typed.has(p.table))) { row.runs = []; fail(row, 'nothing_to_suggest', 'Every chosen table already has an object type in the ontology. Choose tables that do not have one yet.'); }
    else await pump(s, i, row, ctx);
    await save(s, i, row);
    return view(row);
  }

  /** Tables of the request that are already a source of a published type: table → type and key. */
  async function typedTables(s: TenantSession, i: ResolvedIdentity, profiles: StoredProfile[], ctx: Ctx) {
    const existing = new Map<string, { typeId: string; key: string }>();
    const types = await ports.ontology.listTypes(s, i, {}, ctx);
    for (const t of types.items) {
      const v = t.publishedVersion as unknown as { ref: ResourceRef; identifierProperty: string; projection: { source: { resource: ResourceRef } } };
      const p = profiles.find(x => x.dataset.id === v.projection?.source?.resource?.id);
      if (p) existing.set(p.table, { typeId: v.ref.id, key: v.identifierProperty });
    }
    return existing;
  }

  /** Read the request and if the phase executions are over, move on to the next. */
  async function get(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx) {
    const row = await load(s, i, id, true);
    if (row.state !== 'running') return view(row);
    try {
      let failure: string | null = null;
      for (const run of row.runs) {
        if (!run.runId || run.state) continue;
        const read = await ports.runs.getRun(s, i, run.runId, ctx);
        const st = read.ok ? read.value.state : 'failed';
        if (!finalRun.has(st)) continue;
        const code = read.ok ? read.value.failure?.code ?? st : 'not_found';
        // The commit refused the result because workspace permissions changed between sending and ending (runs closed failure):
        // the same query is sent again and goes through admission again, with permissions now.
        if (code === 'policy_revoked' && run.sql && (run.resubmits ?? 0) < MAX_RESUBMITS) { run.runId = ''; run.resubmits = (run.resubmits ?? 0) + 1; continue; }
        run.state = st;
        if (st !== 'succeeded') failure ??= code;
      }
      if (failure !== null) { fail(row, 'run_failed', runFailure(failure)); await save(s, i, row); return view(row); }
      if (row.runs.some(r => !r.state)) { await pump(s, i, row, ctx); await save(s, i, row); return view(row); }
      if (row.phase === 'measure') await afterMeasure(s, i, row, ctx);
      else if (row.phase === 'link') await afterLink(s, i, row, ctx);
    } catch (error) {
      if (!(error instanceof Refusal) || error.status >= 500) throw error;
      fail(row, error.code, error.status === 404 ? 'A table or result is no longer readable with your permissions.' : 'Datacube refused one step of the suggestion.');
    }
    await save(s, i, row);
    return view(row);
  }

  async function afterMeasure(s: TenantSession, i: ResolvedIdentity, row: Row, ctx: Ctx) {
    const profiles = row.profiles ?? [];
    const samples = new Map<string, Map<string, string[]>>();
    for (const run of row.runs) {
      const profile = profiles.find(p => p.table === run.table)!;
      const { names, rows } = await readAll(s, i, run.runId, ctx);
      const at = (name: string) => names.indexOf(name);
      if (run.purpose === 'counts') {
        const first = rows[0] ?? [];
        profile.rows = num(first[at('rows')]);
        profile.columns.forEach((c, n) => { c.nonNull = num(first[at(`n${n}`)]); c.distinct = num(first[at(`d${n}`)]); });
      } else {
        const byColumn = new Map<string, string[]>();
        for (const name of names) byColumn.set(name, [...new Set(rows.map(r => text(r[at(name)])).filter((v): v is string => v !== null))]);
        samples.set(run.table!, byColumn);
      }
    }
    // The sample only serves here: the classifier marks the sensitive column by value; nothing of the sample is recorded.
    for (const p of profiles) for (const c of p.columns) {
      const values = samples.get(p.table)?.get(c.column.name) ?? [];
      const hit = !c.sensitive && values.length ? classifyColumn({ name: c.column.name, type: c.column.type } as never, values) : null;
      if (hit && !structuralClasses.has(hit.classKey)) c.sensitive = true;
    }
    const input = engineInput(profiles);
    const plan = planProbes(input);
    const runs: PendingRun[] = [];
    for (let n = 0; n < plan.candidates.length; n += PROBES_PER_RUN) {
      const batch = plan.candidates.slice(n, n + PROBES_PER_RUN);
      const parts = batch.map((c, k) => `SELECT ${k} AS "k", count(DISTINCT c.${q(c.child.column)}) AS "child_distinct", count(DISTINCT CASE WHEN p.${q(c.parent.column)} IS NOT NULL THEN c.${q(c.child.column)} END) AS "matched" FROM ${quoted(c.child.table)} c LEFT JOIN (SELECT DISTINCT ${q(c.parent.column)} FROM ${quoted(c.parent.table)}) p ON c.${q(c.child.column)} = p.${q(c.parent.column)}`);
      runs.push(queued('probes', parts.join(' UNION ALL '), `probes\n${n}`, { probes: batch.map(c => ({ child: c.child, parent: c.parent })) }));
    }
    row.profiles = profiles;
    const sampleRuns = row.request.sendSamples ? row.runs.filter(r => r.purpose === 'sample' && r.table).map(r => ({ runId: r.runId, table: r.table! })) : [];
    row.plan = { keys: [...plan.keys], skipped: plan.skipped, candidates: plan.candidates, overlaps: [], sampleRuns };
    row.runs = runs;
    row.phase = 'link';
    if (runs.length === 0) await afterLink(s, i, row, ctx);
    else await pump(s, i, row, ctx);
  }

  /** Proven links: guard the measurements and move to the Tess step (names and choices), which the route does outside of the transaction. */
  async function afterLink(s: TenantSession, i: ResolvedIdentity, row: Row, ctx: Ctx) {
    const overlaps: Overlap[] = [];
    for (const run of row.runs) {
      if (run.purpose !== 'probes') continue;
      const { names, rows } = await readAll(s, i, run.runId, ctx);
      for (const r of rows) {
        const probe = run.probes![num(r[names.indexOf('k')])];
        if (probe) overlaps.push({ ...probe, childDistinct: num(r[names.indexOf('child_distinct')]), matched: num(r[names.indexOf('matched')]) });
      }
    }
    row.plan = { ...row.plan!, overlaps };
    row.runs = [];
    row.phase = 'write';
    const draft = await suggestionOf(s, i, row, ctx, null);
    if (draft.types.length === 0) {
      row.result = draft;
      const typed = draft.skipped.filter(x => x.reason === 'existing_type').length;
      fail(row, 'nothing_to_suggest', typed && draft.skipped.every(x => x.reason === 'existing_type' || x.reason === 'no_access')
        ? 'Every chosen table already has an object type in the ontology. Choose tables that do not have one yet.'
        : typed ? `${typed} of the chosen tables already have object types, and the others have no complete, unique key that is not sensitive.`
        : 'Tess did not find a table with a complete, unique key that is not sensitive.');
    }
  }

  async function suggestionOf(s: TenantSession, i: ResolvedIdentity, row: Row, ctx: Ctx, naming: Naming | null): Promise<Suggestion> {
    const stored = row.plan!;
    const plan: ProbePlan = { keys: new Map(stored.keys), skipped: stored.skipped, candidates: stored.candidates };
    const profiles = row.profiles ?? [];
    const existing = await typedTables(s, i, profiles, ctx);
    const suggestion = buildSuggestion(engineInput(profiles), plan, stored.overlaps, { existingTypes: existing, ...(row.request.groups?.length ? { groups: row.request.groups } : {}), ...(naming?.choices.size ? { choices: naming.choices } : {}) });
    suggestion.skipped.push(...profiles.filter(p => p.skipped).map(p => ({ table: p.table, reason: p.skipped! })));
    if (naming) for (const t of suggestion.types) {
      const names = naming.types.get(t.typeId);
      if (!names) continue;
      const req = t.request as { displayName?: string; description?: string; properties: Array<{ column: { name: string }; displayName?: string }> };
      if (names.displayName) req.displayName = names.displayName;
      if (names.description) req.description = names.description;
      for (const p of req.properties) { const n = names.properties.get(p.column.name); if (n) p.displayName = n; }
    }
    return suggestion;
  }

  /** Which goes to Tess, if it's her turn and no one's asking for it, samples of nonsensitive columns, reread now, not recorded. */
  async function namingInput(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx): Promise<NamingInput | null> {
    const row = await load(s, i, id, true);
    if (row.state !== 'running' || row.phase !== 'write' || !row.plan) return null;
    if (row.plan.namingSince && Date.now() - Date.parse(row.plan.namingSince) < NAMING_LEASE_MS) return null;
    row.plan = { ...row.plan, namingSince: new Date().toISOString() };
    await save(s, i, row);
    const draft = await suggestionOf(s, i, row, ctx, null);
    const profiles = new Map((row.profiles ?? []).map(p => [p.table, p]));
    const samples = new Map<string, Map<string, string[]>>();
    for (const run of row.plan.sampleRuns ?? []) {
      try {
        const { names, rows } = await readAll(s, i, run.runId, ctx);
        const safe = new Set((profiles.get(run.table)?.columns ?? []).filter(c => !c.sensitive).map(c => c.column.name));
        const byColumn = new Map<string, string[]>();
        names.forEach((name, n) => { if (safe.has(name)) byColumn.set(name, [...new Set(rows.map(r => text(r[n])).filter((v): v is string => v !== null))].slice(0, SAMPLES_PER_COLUMN)); });
        samples.set(run.table, byColumn);
      } catch (error) { if (!(error instanceof Refusal)) throw error; }
    }
    const choices = draft.links.filter(l => !l.via && l.alternatives.length).map(l => {
      const child = `${l.from.table}.${l.from.column}`;
      const pct = (parent: { table: string; column: string }) => { const o = row.plan!.overlaps.find(x => x.child.table === l.from.table && x.child.column === l.from.column && x.parent.table === parent.table && x.parent.column === parent.column); return o && o.childDistinct ? Math.round(o.matched / o.childDistinct * 1000) / 10 : 0; };
      return { column: child, options: [{ table: l.to.table, column: l.to.column }, ...l.alternatives].map(o => ({ table: o.table, column: o.column, matchedPct: pct(o) })) };
    });
    return {
      tenantId: s.tenantId, workspaceId: i.principal.workspaceId, suggestionId: row.suggestion_id, samples: row.request.sendSamples,
      types: draft.types.map(t => ({ typeId: t.typeId, table: t.table, key: t.key.column, title: t.titleProperty,
        columns: (t.request as { properties: Array<{ column: { name: string; type: string } }> }).properties.map(p => { const v = samples.get(t.table)?.get(p.column.name); return { name: p.column.name, type: p.column.type, ...(v?.length ? { samples: v } : {}) }; }) })),
      choices,
    };
  }

  /** Save the branch with the names of Tess (or without them, with the names of tables and columns). Another reading that is already finished wins: nothing repeats. */
  async function finish(s: TenantSession, i: ResolvedIdentity, id: string, named: NamingOutcome, ctx: Ctx) {
    const row = await load(s, i, id, true);
    if (row.state !== 'running' || row.phase !== 'write') return view(row);
    try {
      const suggestion = await suggestionOf(s, i, row, ctx, named.naming);
      row.plan = { ...row.plan!, naming: named.outcome };
      delete row.plan.namingSince;
      const branch = await ports.ontology.createBranch(s, i, { name: row.request.branchName.trim(), description: `Suggested by Tess from ${row.request.catalog}.${row.request.schema}.` }, ctx);
      if (branch instanceof Denied) throw new Refusal(403, 'forbidden');
      for (const t of suggestion.types) {
        const put = await ports.ontology.putBranchResource(s, i, branch.ref.id, 'object-type', t.typeId, t.request, ctx);
        if (put instanceof Denied) throw new Refusal(403, 'forbidden');
      }
      row.branch_id = branch.ref.id;
      row.result = suggestion;
      row.phase = 'done';
      row.state = 'ready';
    } catch (error) {
      if (!(error instanceof Refusal) || error.status >= 500) throw error;
      fail(row, error.code, error.status === 409 ? 'The branch could not be created. Start again with another branch name.' : 'Datacube refused one step of the suggestion.');
    }
    await save(s, i, row);
    return view(row);
  }

  async function cancel(s: TenantSession, i: ResolvedIdentity, id: string) {
    const row = await load(s, i, id, true);
    if (row.state === 'running') { row.state = 'canceled'; row.runs = []; await save(s, i, row); }
    return view(row);
  }

  return { start, get, cancel, namingInput, finish };
}

const quoted = (table: string) => table.split('.').map(q).join('.');

function engineInput(profiles: StoredProfile[]): { tables: TableProfile[] } {
  return { tables: profiles.filter(p => !p.skipped && p.rows !== null).map(p => ({ table: p.table, dataset: p.dataset, rows: p.rows!, columns: p.columns.map(c => ({ column: c.column, nonNull: c.nonNull ?? 0, distinct: c.distinct ?? 0, sensitive: c.sensitive })) satisfies ColumnProfile[] })) };
}

const stepKeys = ['read', 'measure', 'link', 'name', 'write'] as const;
const namingText = { tess: 'Tess named the types and properties from their names and the samples you allowed', unavailable: 'Tess was not available, so names come from the table and column names', rejected: 'Tess answered outside the expected format, so names come from the table and column names' } as const;
function view(row: Row) {
  const r = row.request, profiles = row.profiles ?? [];
  const order = { measure: 1, link: 2, write: 3, done: 5 }[row.phase];
  const failedAt = row.state === 'failed' || row.state === 'canceled' ? order : -1;
  const columns = profiles.reduce((n, p) => n + p.columns.length, 0);
  const steps = stepKeys.map((key, n) => ({
    key, detail: key === 'read' ? `${profiles.filter(p => !p.skipped).length} tables, ${columns} columns, with your permissions` : key === 'name' ? (row.plan?.naming ? namingText[row.plan.naming] : null) : key === 'write' && row.branch_id ? r.branchName : null,
    state: (row.state === 'ready' || n < order ? 'done' : n === failedAt ? 'failed' : n === order && row.state === 'running' ? 'running' : 'pending') as 'pending' | 'running' | 'done' | 'failed' | 'skipped',
  }));
  const res = row.result;
  return {
    id: row.suggestion_id, state: row.state, catalog: r.catalog, schema: r.schema, tables: r.tables, branchName: r.branchName, branchId: row.branch_id, createdBy: row.owner_subject_id,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), steps,
    counts: { tables: profiles.filter(p => !p.skipped).length, columns, probes: row.plan?.candidates.length ?? 0 },
    result: res ? {
      types: res.types.map(t => ({ typeId: t.typeId, displayName: (t.request as { displayName?: string }).displayName || t.typeId, table: t.table, rows: t.rows, key: t.key.column, keyDeclared: t.key.declared, titleProperty: t.titleProperty, properties: t.request.properties.length, sensitiveColumns: t.sensitiveColumns, omittedColumns: t.omittedColumns })),
      links: res.links.map(l => ({ id: l.id, kind: l.kind, from: l.from, to: l.to, relationName: l.relationName, via: l.via, confidence: l.confidence, evidence: { matched: l.evidence.matched, childDistinct: l.evidence.childDistinct, matchedPct: l.evidence.matchedPct, declared: l.evidence.declared, queries: l.evidence.queries, nameScore: l.evidence.nameScore }, alternatives: l.alternatives.slice(0, 5), excluded: l.excluded })),
      skipped: res.skipped,
    } : null,
    error: row.error_code ? { code: row.error_code, message: row.error_message ?? row.error_code } : null,
  };
}
export type SuggestionService = ReturnType<typeof createSuggestionService>;
