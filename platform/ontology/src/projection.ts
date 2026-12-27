import { lockWritebackTargets,reconcileWriteback } from './writeback-queue.ts';
import { pages } from './cursor.ts';
// Dataset projection -> objects. Shot by the `dataset.snapshot_committed` outbox event (which the run commit saves in the same snapshot
// transaction) or explicitly requested. It is DETERMINISTIC and IDEMPOTENTE:
//  - the object is `<tipo>:<chave>`; repeat the projection updates the same line, never creates another;
//  - the projection always starts from the CORRENTE snapshot of the dataset (the event only says "look again"): repeated, delayed or out of order event gives the
//    same state, and the pair (event, type) is recorded in projection_runs with UNIQUE restriction, so it is never processed twice;
//  - object whose original properties have not changed is not re-recorded; operational properties survive the re-projection;
//    the derivatives are recomputed.
// What is missing from snapshot is removed according to the relations that point to the object: `restrict` prevents (the object stays `inconsistent` until the reference
// exits), `unlink` erases the relation and `tombstone` keeps it as a historical. The freshness (fresh/stale) and the watermark come from the last run (freshness.ts).
// The projection runs as platform code (reads the entire snapshot); the policy is in the LEITURA of the object. A projection is a transaction only, so nobody sees
// an intermediate state; error (repeat key, invalid line, schema that changed) undoes everything and the event remains pending.
import { reconcileJoin } from './join-projection.ts';
import { SnapshotReadMemo } from './snapshot-read-memo.ts';
import { randomUUID } from 'node:crypto';
import { NO_POLICY, record } from '@datacube/audit';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { Principal, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { indexRemoveMany, indexUpsertMany } from '@datacube/search';
import type { IndexEntry } from '@datacube/search';
import { objectIndexEntry } from './search.ts';
import { derive, nullValue } from './derive.ts';
import { latestRun } from './freshness.ts';
import { objectIdOf, relationIdOf } from './ids.ts';
import { loadHeads, loadType, propertiesOf, relationsOf, sourceRefs } from './model.ts';
import type { PropertyInfo, TypeRow } from './model.ts';
import type { Runtime, SnapshotReader } from './runtime.ts';
import { acceptsValue, keyOf } from './typed.ts';
import {decodeSource,propertyConstraints,assertRules,mediaScopeMatches} from './rich-schema.ts';
import {convertibleSource,convertSourceValue} from './source-conversion.ts';
import {lockTypeShape} from './shape-lock.ts';
import { KeySet } from './key-set.ts';
import type {ValueTypeConstraint} from '@datacube/contracts-ts';
import { phaseTimer } from './timing.ts';
import type { OntologyTimingObserver } from './timing.ts';

export const maxProjectedRows = 500_000;
const batchSize = 500;
const lockWaitMs = 20_000;
const maxPublishObjects = 50_000;
/** Switching the key or base type rewrites all objects and search: 5 thousand takes 5 seconds, so they fit less in the request. */
export const maxRewrittenObjects = 10_000;
/** Junction table lines that publish a concilia version in the request; above that links stay for the worker (DAT-360). */
const maxPublishJoinRows = 20_000;

export type ProjectionErrorCode = 'unknown_type' | 'no_reader' | 'schema_mismatch' | 'invalid_row' | 'duplicate_key' | 'too_large';

export class ProjectionError extends Error {
  readonly code: ProjectionErrorCode;
  constructor(code: ProjectionErrorCode) {
    super(`Projection refused: ${code}`);
    this.name = 'ProjectionError';
    this.code = code;
  }
}

/** Safe operating state to expose to the type editor, without internal error of the reader. */
export interface ProjectionFailure {
  code: ProjectionErrorCode | 'unexpected';
  attempts: number;
  failedAt: Date;
  nextAttemptAt: Date;
}

export async function projectionFailure(session: TenantSession, workspaceId: string, typeId: string): Promise<ProjectionFailure | null> {
  const { rows } = await session.query<{ last_code: ProjectionFailure['code']; attempts: number; last_failed_at: Date; next_attempt_at: Date }>(
    `SELECT last_code, attempts, last_failed_at, next_attempt_at FROM ontologia.projection_failures
      WHERE tenant_id = $1 AND workspace_id = $2 AND type_id = $3`,
    [session.tenantId, workspaceId, typeId],
  );
  const row = rows[0];
  return row ? { code: row.last_code, attempts: row.attempts, failedAt: row.last_failed_at, nextAttemptAt: row.next_attempt_at } : null;
}

export interface ProjectionOptions {
  requestId: string;
  traceId?: string;
  /** Outbox event that triggered the projection; null/ausente = requested without event. */
  eventId?: string | null;
}

export interface ProjectionResult {
  runId: string | null;
  typeId: string;
  outcome: 'projected' | 'unchanged' | 'source_deleted' | 'duplicate_event';
  rowsRead: number;
  created: number;
  updated: number;
  unchanged: number;
  removed: number;
  blocked: number;
  snapshotId: string | null;
  watermark: string | null;
}

const empty = (typeId: string, outcome: ProjectionResult['outcome']): ProjectionResult => ({ runId: null, typeId, outcome, rowsRead: 0, created: 0, updated: 0, unchanged: 0, removed: 0, blocked: 0, snapshotId: null, watermark: null });

/** The Main that signs the projection trail: the system itself, never a user. */
function systemPrincipal(tenantId: string, workspaceId: string): Principal {
  return { tenantId, workspaceId, subjectId: 'system-ontology', subjectKind: 'service', groups: [], purpose: 'projection', sessionExpiresAt: '2099-12-31T23:59:59.000Z' };
}

interface Prepared {
  objectId: string;
  key: string;
  source: Record<string, TypedValue>;
  sourceDigest: string;
}

interface ExistingRow {
  object_id: string;
  revision: number;
  properties: Record<string, TypedValue>;
  source_digest: string;
  source_dataset_id: string;
  source_version_no: number;
  source_snapshot_id: string;
  source_snapshot_digest: string;
  action_origin: 'projection' | 'created' | 'deleted';
  /** Source properties with user editing (Action): the edited value is above the table. */
  edited_properties: string[];
  type_version_no: number;
  lifecycle: 'live' | 'inconsistent' | 'tombstone';
}

/**
 * * The properties of the object in the order of definition: source of snapshot, inherited operational (or null) and reputable derivative.
 * Origin property with user editing keeps the edited value (patantir standard rule, "Apply user edits"): the change table does not undo the edit.
 */
function assemble(properties: PropertyInfo[], source: Record<string, TypedValue>, previous: Record<string, TypedValue> | null, edited: readonly string[] = []): Record<string, TypedValue> {
  const result: Record<string, TypedValue> = {};
  for (const property of properties) {
    if (property.owner === 'source') {
      const kept = edited.includes(property.name) ? previous?.[property.name] : undefined;
      result[property.name] = kept !== undefined && acceptsValue(property.column, kept) ? kept : source[property.name]!;
    }
    else if (property.owner === 'operational') {
      // The inherited operational value is only valid if the ATUAL column accepts it (type and nullibility): given from an old version of the type never drops the projection.
      const inherited = previous?.[property.name];
      result[property.name] = inherited !== undefined && acceptsValue(property.column, inherited) ? inherited : nullValue;
    }
  }
  for (const property of properties) if (property.owner === 'derived') result[property.name] = property.derivation ? derive(property.derivation, result) : nullValue;
  return result;
}

interface Counts {
  rowsRead: number;
  created: number;
  updated: number;
  unchanged: number;
  removed: number;
  blocked: number;
}

/** Designs the current dataset of the type of source. */
export async function projectType(rt: Runtime, session: TenantSession, workspaceId: string, typeId: string, options: ProjectionOptions): Promise<ProjectionResult> {
  await lockJoinWorkspace(session,workspaceId);
  await lockTypeShape(session,workspaceId,typeId);
  const scope = await lockWritebackTargets(session,workspaceId,[typeId]);
  // It serialises projections of the same type (two workers, or an event and an explicit request) until the end of the transaction.
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ontology-projection\n${session.tenantId}\n${workspaceId}\n${typeId}`]);
  const head = await loadType(session, workspaceId, typeId);
  if (!head) throw new ProjectionError('unknown_type');
  const eventId = options.eventId ?? null;
  if (eventId !== null) {
    const done = await session.query('SELECT 1 FROM ontologia.projection_runs WHERE tenant_id = $1 AND workspace_id = $2 AND event_id = $3 AND type_id = $4', [session.tenantId, workspaceId, eventId, typeId]);
    if (done.rowCount) return empty(typeId, 'duplicate_event');
  }
  const started = rt.now();
  const runId = randomUUID();
  const properties = propertiesOf(head);
  const references=sourceRefs(head);
  const datasets=await Promise.all(references.map(ref=>rt.catalog.datasetHeadDetail(session,workspaceId,ref.id)));
  const vector=references.map((ref,index)=>({datasetId:ref.id,snapshot:datasets[index]?.snapshot??null}));
  const available=datasets.filter((v):v is NonNullable<typeof v>=>v!==null), dataset=datasets[0]??available[0]??null;
  const counts: Counts = { rowsRead: 0, created: 0, updated: 0, unchanged: 0, removed: 0, blocked: 0 };
  let outcome: 'projected' | 'unchanged' | 'source_deleted';
  const last=await latestRun(session,workspaceId,typeId);
  const previous=last?.source_vector??(last?.snapshot_id&&last.snapshot_digest&&last.source_version_no?[{datasetId:last.dataset_id,snapshot:{resource:{tenantId:session.tenantId,workspaceId,kind:'dataset',id:last.dataset_id,version:`v${last.source_version_no}`},snapshotId:last.snapshot_id,digest:last.snapshot_digest}}]:null);
  if(available.length>0 && last && last.type_version_no===head.version_no && previous && digest(previous)===digest(vector)) outcome='unchanged';
  else if(available.length===0){outcome='source_deleted';await removeUnseen(session,workspaceId,typeId,new KeySet(),counts,rt.now());}
  else {
    if(!rt.reader)throw new ProjectionError('no_reader');
    outcome='projected';const seen=new KeySet();
    for(const current of available)await projectRows(rt,session,workspaceId,head,properties,current,runId,counts,seen);
    await removeUnseen(session,workspaceId,typeId,seen,counts,rt.now());
  }

  // The merge can change without changing the snapshot of the type: reconcile before releasing blocked objects.
  await settleRelations(rt, session, workspaceId, runId, new Set([typeId]), scope, counts, rt.now());
  await reconcileWriteback(session,workspaceId,scope,rt.now(),options.requestId);
  counts.blocked = (await session.query<{ n: number }>("SELECT count(*)::int AS n FROM ontologia.objects WHERE tenant_id = $1 AND workspace_id = $2 AND type_id = $3 AND lifecycle = 'inconsistent'", [session.tenantId, workspaceId, typeId])).rows[0]!.n;
  const watermark = available.length ? new Date(Math.max(...available.map(item=>item.committedAt.getTime()))) : rt.now();
  // No event and no change there is nothing to record (run only exists to make the event count once); with event, run "unchanged" consumes it.
  const persist = outcome !== 'unchanged' || eventId !== null || counts.removed > 0;
  if (persist) {
    await session.query(
      `INSERT INTO ontologia.projection_runs (tenant_id, workspace_id, run_id, type_id, type_version_no, dataset_id, source_version_no, snapshot_id, snapshot_digest, event_id, outcome, rows_read, created, updated, unchanged, removed, blocked, watermark, started_at, source_vector)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
      [session.tenantId, workspaceId, runId, typeId, head.version_no, dataset?.snapshot.resource.id ?? head.source_dataset_id, dataset?.versionNo ?? null, dataset?.snapshot.snapshotId ?? null, dataset?.snapshot.digest ?? null, eventId, outcome,
        counts.rowsRead, counts.created, counts.updated, counts.unchanged, counts.removed, counts.blocked, watermark, started, JSON.stringify(vector)],
    );
  }
  if (outcome !== 'unchanged' || counts.removed > 0) {
    await record(session, {
      principal: systemPrincipal(session.tenantId, workspaceId),
      operation: 'ontology.projection.run',
      resource: { kind: 'object-type', id: typeId, version: `v${head.version_no}` },
      decision: 'allowed',
      policyVersion: NO_POLICY,
      requestId: options.requestId,
      ...(options.traceId ? { traceId: options.traceId } : {}),
      payload: { runId, outcome, dataset: head.source_dataset_id, snapshotId: dataset?.snapshot.snapshotId ?? null, eventId, ...counts },
    });
  }
  // A success ends the retreat of the type (the current failure, if there was, ceases to be valid).
  await session.query('DELETE FROM ontologia.projection_failures WHERE tenant_id = $1 AND workspace_id = $2 AND type_id = $3', [session.tenantId, workspaceId, typeId]);
  return { runId: persist ? runId : null, typeId, outcome, ...counts, snapshotId: dataset?.snapshot.snapshotId ?? null, watermark: watermark.toISOString() };
}

async function projectRows(rt: Runtime, session: TenantSession, workspaceId: string, head: TypeRow, properties: PropertyInfo[], dataset: NonNullable<Awaited<ReturnType<Runtime['catalog']['datasetHeadDetail']>>>, runId: string, counts: Counts, seen: KeySet): Promise<void> {
  const typeId = head.type_id;
  const sources = properties.filter(property => property.owner === 'source');
  const position = new Map(dataset.schema.columns.map((column, index) => [column.name, index]));
  // Snapshot schema still needs to have the columns mapped, with the same type or one that converts to the base type of property (DAT-248, ONT-04).
  for (const property of sources) {
    const column = dataset.schema.columns[position.get(property.name) ?? -1];
    if (!column || (property.sourceEncoding==='json'?column.type!=='string':!convertibleSource(column,property.column))) throw new ProjectionError('schema_mismatch');
  }
  const now = rt.now();
  for await (const batch of rt.reader!.read({ tenantId: session.tenantId, workspaceId, dataset: dataset.snapshot.resource, snapshot: dataset.snapshot, schema: dataset.schema })) {
    const prepared: Prepared[] = [];
    for (const cells of batch) {
      counts.rowsRead += 1;
      if (counts.rowsRead > maxProjectedRows) throw new ProjectionError('too_large');
      if (cells.length !== dataset.schema.columns.length) throw new ProjectionError('invalid_row');
      const source: Record<string, TypedValue> = {};
      for (const property of sources) {
        let cell = cells[position.get(property.name)!];
        if(property.sourceEncoding==='json'&&cell){try{cell=decodeSource(property.column,cell);}catch{throw new ProjectionError('invalid_row');}}
        else if(cell&&property.sourceEncoding!=='json'){const converted=convertSourceValue(dataset.schema.columns[position.get(property.name)!]!,property.column,cell);if(!converted)throw new ProjectionError('invalid_row');cell=converted;}
        if (!acceptsValue(property.column, cell)) throw new ProjectionError('invalid_row');
        if(!mediaScopeMatches(cell,session.tenantId,workspaceId))throw new ProjectionError('invalid_row');
        source[property.name] = cell as TypedValue;
      }
      const key = keyOf(source[head.definition.identifierProperty]);
      if (key === null) throw new ProjectionError('invalid_row');
      const objectId = objectIdOf(typeId, key);
      if (!seen.add(objectId)) throw new ProjectionError('duplicate_key');
      prepared.push({ objectId, key, source, sourceDigest: digest(source) });
    }
    if (prepared.length === 0) continue;
    for (let at = 0; at < prepared.length; at += batchSize) await applyBatch(rt, session, workspaceId, head, properties, dataset, runId, prepared.slice(at, at + batchSize), counts, now);
  }
}

/** The live object, of this version of the type and this dataset: with the same line in the source, there is nothing to record. */
const upToDate = (row: Pick<ExistingRow, 'lifecycle' | 'type_version_no' | 'source_dataset_id'>, head: TypeRow, datasetId: string): boolean =>
  row.lifecycle === 'live' && row.type_version_no === head.version_no && row.source_dataset_id === datasetId;

async function applyBatch(_rt: Runtime, session: TenantSession, workspaceId: string, head: TypeRow, properties: PropertyInfo[], dataset: NonNullable<Awaited<ReturnType<Runtime['catalog']['datasetHeadDetail']>>>, runId: string, all: Prepared[], counts: Counts, now: Date): Promise<void> {
  const typeId = head.type_id;
  // The object that is already as the source commands is not locked or rerecorded: in a large table almost all are like this, and re-recording them to each update would hold user
  // editions on these objects until the entire projection ends (DAT-339).
  // Only by the primary key, with the rest checked here: in the first load the table has no statistics, and with more conditions the planner read the whole type to each batch.
  const { rows: heads } = await session.query<Pick<ExistingRow, 'object_id' | 'source_digest' | 'source_dataset_id' | 'type_version_no' | 'lifecycle' | 'action_origin'>>(
    'SELECT object_id, source_digest, source_dataset_id, type_version_no, lifecycle, action_origin FROM ontologia.objects WHERE tenant_id = $1 AND workspace_id = $2 AND object_id = ANY($3::text[])',
    [session.tenantId, workspaceId, all.map(entry => entry.objectId)],
  );
  const digests = new Map(heads.filter(row => row.action_origin === 'projection' && upToDate(row, head, dataset.snapshot.resource.id)).map(row => [row.object_id, row.source_digest]));
  const batch = all.filter(entry => digests.get(entry.objectId) !== entry.sourceDigest);
  counts.unchanged += all.length - batch.length;
  if (batch.length === 0) return;
  const { rows } = await session.query<ExistingRow>(
    // FOR UPDATE: a concurrent operating writing locks the line; waiting for it avoids overwriting the new operating value with what this reading has seen before.
    'SELECT object_id, revision, properties, source_digest, source_dataset_id, source_version_no, source_snapshot_id, source_snapshot_digest, type_version_no, lifecycle, action_origin, edited_properties FROM ontologia.objects WHERE tenant_id = $1 AND workspace_id = $2 AND object_id = ANY($3::text[]) ORDER BY object_id FOR UPDATE',
    [session.tenantId, workspaceId, batch.map(entry => entry.objectId)],
  );
  const existing = new Map(rows.map(row => [row.object_id, row]));
  const inserts: Array<{ prepared: Prepared; properties: Record<string, TypedValue> }> = [];
  const updates: Array<{ prepared: Prepared; properties: Record<string, TypedValue>; revision: number }> = [];
  const rules=new Map<string,ValueTypeConstraint[]>();
  for(const spec of head.definition.properties)rules.set(spec.column.name,await propertyConstraints(session,workspaceId,spec));
  // DAT-248 (ONT-09): line of the unvalued source in a mandatory property is refused (the whole failure projection and the objects of the last good stay).
  const required=head.definition.properties.filter(spec=>spec.required===true&&spec.owner==='source').map(spec=>spec.column.name);
  const assembleChecked=(source:Record<string,TypedValue>,previous:Record<string,TypedValue>|null,edited:readonly string[]=[])=>{
    const result=assemble(properties,source,previous,edited);
    for(const property of properties)assertRules(result[property.name]!,property.column,rules.get(property.name)!);
    if(required.some(name=>(result[name]?.type??'null')==='null'))throw new ProjectionError('invalid_row');
    return result;
  };
  for (const entry of batch) {
    const current = existing.get(entry.objectId);
    if (current && current.action_origin !== 'projection') { counts.unchanged += 1; continue; }
    if (!current) inserts.push({ prepared: entry, properties: assembleChecked(entry.source, null) });
    else if (current.source_digest === entry.sourceDigest && upToDate(current, head, dataset.snapshot.resource.id)) counts.unchanged += 1;
    else updates.push({ prepared: entry, properties: assembleChecked(entry.source, current.properties, current.edited_properties), revision: current.revision + 1 });
  }
  const common = [session.tenantId, workspaceId, typeId, head.version_no, dataset.snapshot.resource.id, dataset.versionNo, dataset.snapshot.snapshotId, dataset.snapshot.digest, runId, now];
  if (inserts.length) {
    await session.query(
      `INSERT INTO ontologia.objects (tenant_id, workspace_id, object_id, type_id, type_version_no, key_text, revision, properties, source_digest, source_dataset_id, source_version_no, source_snapshot_id, source_snapshot_digest, lifecycle, last_seen_run, created_at, updated_at)
       SELECT $1, $2, u.object_id, $3, $4, u.key_text, 1, u.properties::jsonb, u.source_digest, $5, $6, $7, $8, 'live', $9::uuid, $10, $10
         FROM unnest($11::text[], $12::text[], $13::text[], $14::text[]) AS u(object_id, key_text, properties, source_digest)`,
      [...common, inserts.map(entry => entry.prepared.objectId), inserts.map(entry => entry.prepared.key), inserts.map(entry => JSON.stringify(entry.properties)), inserts.map(entry => entry.prepared.sourceDigest)],
    );
    counts.created += inserts.length;
  }
  if (updates.length) {
    await session.query(
      `UPDATE ontologia.objects o SET type_version_no = $4, revision = o.revision + 1, properties = u.properties::jsonb, source_digest = u.source_digest, source_dataset_id = $5, source_version_no = $6,
              source_snapshot_id = $7, source_snapshot_digest = $8, lifecycle = 'live', last_seen_run = $9::uuid, updated_at = $10
         FROM unnest($11::text[], $12::text[], $13::text[]) AS u(object_id, properties, source_digest)
        WHERE o.tenant_id = $1 AND o.workspace_id = $2 AND o.type_id = $3 AND o.object_id = u.object_id`,
      [...common, updates.map(entry => entry.prepared.objectId), updates.map(entry => JSON.stringify(entry.properties)), updates.map(entry => entry.prepared.sourceDigest)],
    );
    counts.updated += updates.length;
  }
  const entries: IndexEntry[] = [
    ...inserts.map(entry => objectIndexEntry({ workspaceId, typeId, definition: head.definition, objectId: entry.prepared.objectId, key: entry.prepared.key, revision: 1, properties: entry.properties })),
    ...updates.map(entry => objectIndexEntry({ workspaceId, typeId, definition: head.definition, objectId: entry.prepared.objectId, key: entry.prepared.key, revision: entry.revision, properties: entry.properties })),
  ];
  await indexUpsertMany(session, entries);
}

/**
 * * Objects of the type that this run did not see at origin (`seen` has those that saw). With `restrict` ratio pointing to them (live), they stay `inconsistent`
 * (the removal is barred); the others turn tombstone and exit the search index. The relationships that pointed to the removed are treated in settleRelations.
 * In pages: the entire changed table removes hundreds of thousands of objects, which in a command would only pass from statement_timeout (DAT-339).
 */
async function removeUnseen(session: TenantSession, workspaceId: string, typeId: string, seen: KeySet, counts: Counts, now: Date): Promise<void> {
  const live = pages<{ object_id: string; lifecycle: 'live' | 'inconsistent' }>(session, 'ontology_unseen',
    "SELECT object_id, lifecycle FROM ontologia.objects WHERE tenant_id = $1 AND workspace_id = $2 AND type_id = $3 AND lifecycle <> 'tombstone' AND action_origin = 'projection'",
    [session.tenantId, workspaceId, typeId]);
  for await (const page of live) {
    const rows = page.filter(row => !seen.has(row.object_id));
    if (rows.length) await removeObjects(session, workspaceId, rows, counts, now);
  }
}

async function removeObjects(session: TenantSession, workspaceId: string, rows: Array<{ object_id: string; lifecycle: 'live' | 'inconsistent' }>, counts: Counts, now: Date): Promise<void> {
  const blocking = await session.query<{ target_object_id: string }>(
    "SELECT DISTINCT target_object_id FROM ontologia.relations WHERE tenant_id = $1 AND workspace_id = $2 AND target_object_id = ANY($3::text[]) AND on_delete = 'restrict' AND NOT tombstone",
    [session.tenantId, workspaceId, rows.map(row => row.object_id)],
  );
  const blocked = new Set(blocking.rows.map(row => row.target_object_id));
  const barred = rows.filter(row => blocked.has(row.object_id));
  const gone = rows.filter(row => !blocked.has(row.object_id));
  const fresh = barred.filter(row => row.lifecycle !== 'inconsistent').map(row => row.object_id);
  if (fresh.length) await session.query("UPDATE ontologia.objects SET lifecycle = 'inconsistent', revision = revision + 1, updated_at = $4 WHERE tenant_id = $1 AND workspace_id = $2 AND object_id = ANY($3::text[])", [session.tenantId, workspaceId, fresh, now]);
  if (gone.length) {
    const ids = gone.map(row => row.object_id);
    await session.query("UPDATE ontologia.objects SET lifecycle = 'tombstone', revision = revision + 1, updated_at = $4 WHERE tenant_id = $1 AND workspace_id = $2 AND object_id = ANY($3::text[])", [session.tenantId, workspaceId, ids, now]);
    await indexRemoveMany(session, { workspaceId, kind: 'object', ids });
    counts.removed += ids.length;
  }
}

/**
 * * Reconciliates the projected relationships (propriedade-chave -> objeto-alvo) of the types played and, at fixed point, resolves the removals that were
 * barred: desired relationship is created (or revived), which is no longer desired to disappear or become historical as `onDelete`, and the
 * `inconsistent` object without any further reference `restrict` alive is finally removed (which can release others).
 */
async function settleRelations(rt: Runtime, session: TenantSession, workspaceId: string, runId: string, touched: Set<string>, scope: ReadonlySet<string>, counts: Counts, now: Date, onTiming?: OntologyTimingObserver): Promise<void> {
  await lockJoinWorkspace(session, workspaceId);
  const heads = await loadHeads(session, workspaceId);
  const memo = rt.reader ? new SnapshotReadMemo(rt.reader) : null;
  const joinRuntime: Runtime = { ...rt, reader: memo };
  try {
  let types = touched;
  for (let round = 0; round < 6; round++) {
    for (const head of heads) {
      for (const relation of relationsOf(head)) {
        if (!relation.projected || !(types.has(head.type_id) || types.has(relation.targetType.id))) continue;
        if (relation.backing) await reconcileJoin(joinRuntime,session,workspaceId,head,relation,onTiming);
        else await reconcileOne(session, workspaceId, runId, head.type_id, relation, now);
      }
    }
    const settled = await session.query<{ object_id: string; type_id: string }>(
      `UPDATE ontologia.objects o SET lifecycle = 'tombstone', revision = o.revision + 1, updated_at = $3
        WHERE o.tenant_id = $1 AND o.workspace_id = $2 AND o.lifecycle = 'inconsistent' AND o.type_id = ANY($4::text[])
          AND NOT EXISTS (SELECT 1 FROM ontologia.relations r WHERE r.tenant_id = o.tenant_id AND r.workspace_id = o.workspace_id AND r.target_object_id = o.object_id AND r.on_delete = 'restrict' AND NOT r.tombstone)
        RETURNING o.object_id, o.type_id`,
      [session.tenantId, workspaceId, now, [...scope]],
    );
    if (settled.rowCount === 0) return;
    await indexRemoveMany(session, { workspaceId, kind: 'object', ids: settled.rows.map(row => row.object_id) });
    counts.removed += settled.rowCount ?? 0;
    types = new Set(settled.rows.map(row => row.type_id));
  }
  } finally {
    memo?.dispose();
  }
}

/** Serializes, in workspace, everything that moves the form of the types and the connections; it is worth until the end of the transaction. */
export async function lockJoinWorkspace(session: TenantSession, workspaceId: string): Promise<void> {
  try {
    // The update of a large table holds the lock for minutes (DAT-339): whoever waits gives up before statement_timeout and the person reads the reason.
    await session.query("SELECT set_config('lock_timeout', $2, true), pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`ontology-join-workspace\n${session.tenantId}\n${workspaceId}`, `${lockWaitMs}ms`]);
    // Back to connection: API has hers.
    await session.query('SET LOCAL lock_timeout TO DEFAULT');
  } catch (error) {
    if ((error as { code?: string }).code !== '55P03') throw error;
    throw new Refusal(503, 'dependency_unavailable', [], { message: 'The ontology of this workspace is updating the objects of a table. Nothing was changed. Try again in a few minutes.' });
  }
}

const relationInputs = (row: TypeRow) => ({
  identifierProperty: row.definition.identifierProperty,
  projection: row.definition.projection,
  relations: row.definition.relations.map(({ displayName: _displayName, inverseDisplayName: _inverseDisplayName, ...relation }) => relation),
  // Labels and property value formatting are metadata; type, nullity, derivation and
  // shared bonds can change the projection and maintain the backfill.
  // DAT-248: visibility, editing by Action, search, mandatory and sensitivity also do not change the links.
  properties: row.definition.properties.map(({ displayName: _displayName, description: _description, valueFormatting: _valueFormatting, visibility: _visibility, editable: _editable, searchable: _searchable, required: _required, sensitive: _sensitive, ...property }) => property),
});

/** Each physical junction of the type has already been reconciled against the current snapshot of your backing (no new snapshot since). */
async function backingsSettled(rt: Runtime, session: TenantSession, workspaceId: string, head: TypeRow): Promise<boolean> {
  for (const relation of relationsOf(head)) {
    if (!relation.projected || !relation.backing) continue;
    const current = await rt.catalog.datasetHeadDetail(session, workspaceId, relation.backing.dataset.id);
    const { rows } = await session.query<{ snapshot_id: string | null }>(
      `SELECT DISTINCT backing_snapshot->>'snapshotId' AS snapshot_id FROM ontologia.relations
        WHERE tenant_id=$1 AND workspace_id=$2 AND source_type_id=$3 AND relation_type=$4 AND backing_dataset_id IS NOT NULL AND NOT tombstone`,
      [session.tenantId, workspaceId, head.type_id, relation.name]);
    const stored = rows.map(row => row.snapshot_id);
    if (!current ? stored.length > 0 : stored.length !== 1 || stored[0] !== current.snapshot.snapshotId) return false;
  }
  return true;
}

/**
 * * Publishing a version retraces links and searches in the request itself only while the types involved (this and those pointing to it) have few objects: with hundreds of thousands, it
 * would pass the time of the gateway (35 s). Above the limit the worker remakes is the worker, who receives `ontology.type_definition_changed` and projects the new version (DAT-339).
 */
export async function leftToWorker(rt: Runtime, session: TenantSession, workspaceId: string, typeId: string, limit = rt.publishObjects ?? maxPublishObjects): Promise<boolean> {
  const sources = (await loadHeads(session, workspaceId)).filter(head => relationsOf(head).some(relation => relation.projected && relation.targetType.id === typeId)).map(head => head.type_id);
  const { rows } = await session.query(
    "SELECT 1 FROM ontologia.objects WHERE tenant_id = $1 AND workspace_id = $2 AND type_id = ANY($3::text[]) AND lifecycle <> 'tombstone' OFFSET $4 LIMIT 1",
    [session.tenantId, workspaceId, [typeId, ...sources], limit]);
  return rows.length > 0;
}

class JoinLeftToWorker extends Error {}

/** Reading of the junctions when publishing: for when they go from `limit` lines, added, or when the API reader, smaller than that of the worker, does not open them. */
function publishReader(source: SnapshotReader, limit: number): SnapshotReader {
  let rows = 0;
  return {
    async *read(request) {
      try {
        for await (const batch of source.read(request)) {
          if ((rows += batch.length) > limit) throw new JoinLeftToWorker();
          yield batch;
        }
      } catch (error) {
        throw error instanceof Error && error.message === 'snapshot_read_unavailable' ? new JoinLeftToWorker() : error;
      }
    },
  };
}

/**
 * * Publishing a key link also reaches the objects already materialized, even without another snapshot event. It uses the
 * same reconciliation of the projection, in the tenant/workspace of the publication and in the same transaction as the version.
 * The projection lock prevents a run with the previous definition from undoing the backfill after publication. `left`:
 * there are objects or junction lines too much for the request, nothing has been reconciled here and the worker does everything.
 */
export async function backfillProjectedRelations(rt: Runtime, session: TenantSession, workspaceId: string, head: TypeRow, now: Date, previous?: TypeRow, onTiming?: OntologyTimingObserver): Promise<'done' | 'left'> {
  const timing = phaseTimer(onTiming, 'backfill.locks');
  try {
  await lockJoinWorkspace(session, workspaceId);
  const scope = await lockWritebackTargets(session,workspaceId,[head.type_id]);
  timing.next('backfill.prepare');
  // In only metadata change, insertVersion has already revalidated ACL and snapshots.
  // The above locks prevent concurrent tip change; there is no reason to reread
  // physical backup that has already materialized this same relationship.
  // Backing may have received new snapshot after last conciliation (append, replace): there the same definition is not enough and
  // the relationship needs to be reread, otherwise the new snapshot pairs never appear.
  if (previous && digest(relationInputs(previous)) === digest(relationInputs(head)) && await backingsSettled(rt, session, workspaceId, head)) return 'done';
  const projected = relationsOf(head).filter(relation => relation.projected);
  const joins = projected.filter(relation => relation.backing).map(relation => relation.name);
  await session.query('DELETE FROM ontologia.relations WHERE tenant_id=$1 AND workspace_id=$2 AND source_type_id=$3 AND backing_dataset_id IS NOT NULL AND NOT (relation_type=ANY($4::text[]))', [session.tenantId,workspaceId,head.type_id,joins]);
  if (await leftToWorker(rt, session, workspaceId, head.type_id)) return 'left';
  timing.next('backfill.projection_lock');
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`ontology-projection\n${session.tenantId}\n${workspaceId}\n${head.type_id}`]);
  const counts: Counts = {rowsRead:0,created:0,updated:0,unchanged:0,removed:0,blocked:0};
  timing.next('backfill.relations');
  await session.query('SAVEPOINT ontology_backfill');
  try {
    await settleRelations({ ...rt, reader: rt.reader && publishReader(rt.reader, Math.min(rt.publishObjects ?? maxPublishJoinRows, maxPublishJoinRows)) },session,workspaceId,randomUUID(),new Set([head.type_id]),scope,counts,now,onTiming);
  } catch (error) {
    if (!(error instanceof JoinLeftToWorker)) throw error;
    await session.query('ROLLBACK TO SAVEPOINT ontology_backfill');
    return 'left';
  }
  await session.query('RELEASE SAVEPOINT ontology_backfill');
  timing.next('backfill.writeback');
  await reconcileWriteback(session,workspaceId,scope,now,`type-${head.type_id}`);
  return 'done';
  } finally { timing.finish(); }
}

interface StoredRelation { relation_id: string; source_object_id: string; target_object_id: string; on_delete: string; single: boolean; tombstone: boolean; target_gone: boolean }

/**
 * * Key relations of a type, in pages of objects of origin: with hundreds of thousands of them, the account in a command would only pass from statement_timeout (DAT-339). Target
 * id exits key (`objectIdOf`), so each page only query by primary key, without depending on statistics. Relationship that is already as it should be is not re-recorded.
 */
async function reconcileOne(session: TenantSession, workspaceId: string, runId: string, sourceType: string, relation: ReturnType<typeof relationsOf>[number], now: Date): Promise<void> {
  const targetType = relation.targetType.id, single = relation.cardinality === 'one';
  const sources = pages<{ object_id: string; gone: boolean; key: string | null }>(session, 'ontology_sources',
    `SELECT object_id, lifecycle = 'tombstone' AS gone, CASE WHEN properties -> $4::text ->> 'type' IN ('string', 'integer') THEN properties -> $4::text ->> 'value' END AS key
       FROM ontologia.objects WHERE tenant_id = $1 AND workspace_id = $2 AND type_id = $3`,
    [session.tenantId, workspaceId, sourceType, relation.sourceProperty]);
  let steered = false;
  for await (const page of sources) {
    // Each search below is by key. With the statistics delayed (few different origins) the planner read the entire relationship table for each origin, and compile
    // the query (JIT) cost more than rotate it. It only goes until the end of this function (DAT-364).
    if (!steered) await session.query("SELECT set_config('enable_seqscan', 'off', true), set_config('jit', 'off', true)");
    steered = true;
    const gone = new Set(page.filter(row => row.gone).map(row => row.object_id));
    const wanted = new Map(page.filter(row => !row.gone && row.key).map(row => [row.object_id, objectIdOf(targetType, row.key!)]));
    const stored = await session.query<StoredRelation>(
      // One origin at a time, and the target by the primary key: with the entire list in a ANY and the backward statistics, the planner crossed all relationships with all objects.
      `SELECT r.relation_id, r.source_object_id, r.target_object_id, r.on_delete, r.single, r.tombstone,
              (SELECT t.lifecycle = 'tombstone' FROM ontologia.objects t WHERE t.tenant_id = $1 AND t.workspace_id = $2 AND t.object_id = r.target_object_id) AS target_gone
         FROM unnest($3::text[]) source(id) CROSS JOIN LATERAL (
              SELECT * FROM ontologia.relations s
               WHERE s.tenant_id = $1 AND s.workspace_id = $2 AND s.source_object_id = source.id AND s.relation_type = $4 AND s.source_type_id = $5 AND s.target_type_id = $6 OFFSET 0) r`,
      [session.tenantId, workspaceId, page.map(row => row.object_id), relation.name, sourceType, targetType],
    );
    // Removed source: the relationship turns historical. Removed target: what the relationship tells (unlink deletes, tombstone/restrict saves). Otherwise (key
    // changed or was cleaned): the old relation simply does not exist anymore.
    const history: string[] = [];
    const drop: string[] = [];
    for (const row of stored.rows) {
      if (wanted.get(row.source_object_id) === row.target_object_id && !row.target_gone) {
        if (!row.tombstone && row.on_delete === relation.onDelete && row.single === single) wanted.delete(row.source_object_id);
      } else if (row.tombstone) continue;
      else if (gone.has(row.source_object_id)) history.push(row.relation_id);
      else if (row.target_gone) (relation.onDelete === 'unlink' ? drop : history).push(row.relation_id);
      else drop.push(row.relation_id);
    }
    if (drop.length) await session.query('DELETE FROM ontologia.relations WHERE tenant_id = $1 AND workspace_id = $2 AND relation_id = ANY($3::text[])', [session.tenantId, workspaceId, drop]);
    if (history.length) await session.query('UPDATE ontologia.relations SET tombstone = true, revision = revision + 1, updated_at = $4 WHERE tenant_id = $1 AND workspace_id = $2 AND relation_id = ANY($3::text[])', [session.tenantId, workspaceId, history, now]);
    if (wanted.size === 0) continue;
    // Target that doesn't exist or has already been removed is not related.
    const targets = await session.query<{ object_id: string }>(
      "SELECT object_id FROM ontologia.objects WHERE tenant_id = $1 AND workspace_id = $2 AND object_id = ANY($3::text[]) AND lifecycle <> 'tombstone'",
      [session.tenantId, workspaceId, [...new Set(wanted.values())]],
    );
    const alive = new Set(targets.rows.map(row => row.object_id));
    const desired = [...wanted].filter(([, target]) => alive.has(target));
    if (desired.length === 0) continue;
    await session.query(
      `INSERT INTO ontologia.relations (tenant_id, workspace_id, relation_id, relation_type, source_object_id, target_object_id, source_type_id, target_type_id, on_delete, single, last_seen_run, created_at, updated_at)
       SELECT $1, $2, d.relation_id, $3::text, d.source_id, d.target_id, $5::text, $4::text, $6::text, $7::boolean, $8::uuid, $9::timestamptz, $9::timestamptz FROM unnest($10::text[], $11::text[], $12::text[]) AS d(relation_id, source_id, target_id)
       ON CONFLICT (tenant_id, workspace_id, relation_id) DO UPDATE
         SET tombstone = false, on_delete = EXCLUDED.on_delete, single = EXCLUDED.single, last_seen_run = EXCLUDED.last_seen_run, updated_at = EXCLUDED.updated_at,
             revision = ontologia.relations.revision + 1
         WHERE ontologia.relations.tombstone OR ontologia.relations.on_delete <> EXCLUDED.on_delete OR ontologia.relations.single <> EXCLUDED.single`,
      [session.tenantId, workspaceId, relation.name, targetType, sourceType, relation.onDelete, single, runId, now,
        desired.map(([source, target]) => relationIdOf(relation.name, source, target)), desired.map(([source]) => source), desired.map(([, target]) => target)],
    );
  }
  if (steered) await session.query('SET LOCAL enable_seqscan TO DEFAULT; SET LOCAL jit TO DEFAULT');
}

// --- outbox consumption ---

export interface PendingSummary {
  /** Pairs (event, type) designed or consumed, in order of arrival of the event. */
  processed: Array<{ eventId: string; typeId: string; outcome: ProjectionResult['outcome'] }>;
  /** Pairs who failed (the cause is on the operator's trail, never in the body); the event remains pending. */
  failed: Array<{ eventId: string; typeId: string; code: ProjectionErrorCode | 'unexpected' }>;
}

/** I fall back after a failure: 60 seconds, 120 seconds, 240 seconds... up to 6 hours. */
export const backoffSeconds = (attempts: number): number => Math.min(60 * 2 ** (attempts - 1), 21_600);

/** no_reader is a lack of configuration, not a defect of the data: the indentation is 60 s, so the projection returns as soon as the reader is registered (the long indentation is for bad data). */
export const failureBackoffSeconds = (attempts: number, code: ProjectionErrorCode | 'unexpected'): number => code === 'no_reader' ? 60 : backoffSeconds(attempts);

/**
 * * Consumes the `dataset.snapshot_committed` events not yet designed from the session tenant (all workspaces). For each pair (event, type
 * whose dataset of origin is that of the event) runs projectType in a subtransaction (SAVEPOINT): a type that fails does not prevent others or undoes what
 * has already worked. Record failed types in projection_failures and use increasing backoff. Remove each from the active queue until the next
 * retry because the current snapshot applies to the whole type. They are left out of the queue the type in the exclusion ledger (forever fail) and the
 * dataset in the ledger when the type no longer has live object to take to the tombstone; with live object the pair rotates once and the result
 * `source_deleted` removes them.
 * DAT-248 (ONT-11): Type with manual synchronization (aba Data sources) does not consume new font snapshot; wait for "Sync
 * now" (`ontology.type_sync_requested`) or a new type version, which project current snapshot.
 */
export async function projectPending(rt: Runtime, session: TenantSession, options: { requestId: string; traceId?: string; limit?: number }): Promise<PendingSummary> {
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit outside 1.1000');
  const { rows } = await session.query<{ event_id: string; workspace_id: string; type_id: string }>(
    `WITH heads AS (
       SELECT DISTINCT ON (v.workspace_id, v.type_id) v.workspace_id, v.type_id, v.source_dataset_id, v.definition
         FROM ontologia.object_type_versions v
        WHERE v.tenant_id = $1
          AND NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id = v.tenant_id AND l.workspace_id = v.workspace_id AND l.resource_kind = 'object-type' AND l.resource_id = v.type_id)
        ORDER BY v.workspace_id, v.type_id, v.version_no DESC)
     SELECT e.event_id, e.workspace_id, h.type_id
       FROM fundacao.outbox e JOIN heads h ON h.workspace_id = e.workspace_id AND (
         (e.event_type IN ('ontology.type_sources_changed','ontology.type_definition_changed','ontology.type_sync_requested') AND h.type_id=e.aggregate_id)
         OR (e.event_type='dataset.snapshot_committed' AND coalesce(h.definition->>'sourceSync','automatic')<>'manual' AND ((h.source_dataset_id = e.aggregate_id OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(h.definition->'projection'->'sources','[]'::jsonb)) src WHERE src->>'id'=e.aggregate_id)) OR EXISTS (SELECT 1 FROM jsonb_array_elements(h.definition->'relations') rel WHERE rel->'backing'->'dataset'->>'id' = e.aggregate_id))))
      WHERE e.tenant_id = $1 AND e.event_type IN ('dataset.snapshot_committed','ontology.type_sources_changed','ontology.type_definition_changed','ontology.type_sync_requested')
        AND (e.event_type <> 'dataset.snapshot_committed'
          OR NOT EXISTS (SELECT 1 FROM fundacao.deletion_ledger l WHERE l.tenant_id=e.tenant_id AND l.workspace_id=e.workspace_id AND l.resource_kind='dataset' AND l.resource_id=e.aggregate_id)
          OR EXISTS (SELECT 1 FROM ontologia.objects o WHERE o.tenant_id=e.tenant_id AND o.workspace_id=e.workspace_id AND o.type_id=h.type_id AND o.source_dataset_id=e.aggregate_id AND o.lifecycle<>'tombstone')
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(h.definition->'relations') rel WHERE rel->'backing'->'dataset'->>'id'=e.aggregate_id))
        AND NOT EXISTS (SELECT 1 FROM ontologia.projection_runs r WHERE r.tenant_id = e.tenant_id AND r.workspace_id = e.workspace_id AND r.event_id = e.event_id AND r.type_id = h.type_id)
        AND NOT EXISTS (SELECT 1 FROM ontologia.projection_failures f WHERE f.tenant_id = e.tenant_id AND f.workspace_id = e.workspace_id AND f.type_id = h.type_id AND f.next_attempt_at > $3)

      ORDER BY e.sequence, h.type_id LIMIT $2`,
    [session.tenantId, limit, rt.now()],
  );
  const summary: PendingSummary = { processed: [], failed: [] };
  const failedTypes = new Set<string>();
  const locked = new Set<string>();
  for (const [index, pair] of rows.entries()) {
    if (failedTypes.has(`${pair.workspace_id}/${pair.type_id}`)) continue;
    // Survives the rollback of the projection: an edition cannot remove the
    // dependency and clear the diagnosis before recording the old failure.
    await lockJoinWorkspace(session, pair.workspace_id);
    // All the lot destinations before the first line of object, in the same order of editions: one by one, in the middle of the lot, there would be impasse.
    if (!locked.has(pair.workspace_id)) { locked.add(pair.workspace_id); await lockWritebackTargets(session, pair.workspace_id, rows.filter(row => row.workspace_id === pair.workspace_id).map(row => row.type_id)); }
    const savepoint = `ontology_projection_${index}`;
    await session.query(`SAVEPOINT ${savepoint}`);
    try {
      const result = await projectType(rt, session, pair.workspace_id, pair.type_id, { requestId: options.requestId, ...(options.traceId ? { traceId: options.traceId } : {}), eventId: pair.event_id });
      await session.query(`RELEASE SAVEPOINT ${savepoint}`);
      summary.processed.push({ eventId: pair.event_id, typeId: pair.type_id, outcome: result.outcome });
    } catch (error) {
      await session.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await session.query(`RELEASE SAVEPOINT ${savepoint}`);
      const code = error instanceof ProjectionError ? error.code : 'unexpected';
      failedTypes.add(`${pair.workspace_id}/${pair.type_id}`);
      summary.failed.push({ eventId: pair.event_id, typeId: pair.type_id, code });
      await recordFailure(rt, session, pair.workspace_id, pair.type_id, code);
    }
  }
  return summary;
}

/** Saves (or worsens) the current failure of the type: another attempt and the deadline of the next folded. Wheel after ROLLBACK TO SAVEPOINT, in the out transaction. */
async function recordFailure(rt: Runtime, session: TenantSession, workspaceId: string, typeId: string, code: ProjectionErrorCode | 'unexpected'): Promise<void> {
  const previous = await session.query<{ attempts: number }>('SELECT attempts FROM ontologia.projection_failures WHERE tenant_id = $1 AND workspace_id = $2 AND type_id = $3', [session.tenantId, workspaceId, typeId]);
  const attempts = (previous.rows[0]?.attempts ?? 0) + 1;
  const failedAt = rt.now();
  const nextAt = new Date(failedAt.getTime() + failureBackoffSeconds(attempts, code) * 1000);
  await session.query(
    `INSERT INTO ontologia.projection_failures (tenant_id, workspace_id, type_id, attempts, last_code, last_failed_at, next_attempt_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, workspace_id, type_id) DO UPDATE
       SET attempts = EXCLUDED.attempts, last_code = EXCLUDED.last_code, last_failed_at = EXCLUDED.last_failed_at, next_attempt_at = EXCLUDED.next_attempt_at`,
    [session.tenantId, workspaceId, typeId, attempts, code, failedAt, nextAt],
  );
}

/** Design all types whose source dataset is this (explicit request, for example after the dataset is deleted or a new type). */
export async function projectDataset(rt: Runtime, session: TenantSession, workspaceId: string, datasetId: string, options: ProjectionOptions): Promise<ProjectionResult[]> {
  const heads = (await loadHeads(session, workspaceId)).filter(head => sourceRefs(head).some(ref=>ref.id===datasetId) || relationsOf(head).some(r=>r.backing?.dataset.id===datasetId));
  const results: ProjectionResult[] = [];
  if (heads.length > 1) { await lockJoinWorkspace(session, workspaceId); await lockWritebackTargets(session, workspaceId, heads.map(head => head.type_id)); }
  for (const head of heads) results.push(await projectType(rt, session, workspaceId, head.type_id, { ...options, eventId: null }));
  return results;
}
