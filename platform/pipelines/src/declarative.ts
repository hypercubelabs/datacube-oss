import { Denied, beginIdempotent, finishIdempotent, unwrap } from '@datacube/catalog';
import {bindPipelineRuntimes} from './runtimes.ts';
import { Refusal, digest, isValid, uid } from '@datacube/contracts-ts';
import type { DeclarativePipeline, DeclarativeUpdate } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, ensureOwnerRead, publishPolicy } from '@datacube/policy';
import { authorize, audit, pipelineAccess, pipelineOwnerIdentity } from './runtime.ts';
import type { Runtime, Context } from './runtime.ts';
import { validateDefinition, resolveSqlInputs, ordered, refuseWith, fileName } from './declarative-definition.ts';
import { checkSource } from './declarative-sql-check.ts';
import { loadPipeline, loadUpdate, pipelineView, updateView, event, saveUpdate } from './declarative-store.ts';
import type { PipelineRow, UpdateRow } from './declarative-store.ts';
import { requireRevision } from './versions.ts';
import { invalid } from './dag.ts';
import { ref } from './store.ts';

export async function access(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, operation: string, c: Context, lock = false): Promise<PipelineRow> {
  const readable = await pipelineAccess(rt, s, i, id, 'read', c);
  if (!readable.ok) throw readable.refusal;
  if (operation !== 'read') { const allowed = await pipelineAccess(rt, s, i, id, operation, c); if (!allowed.ok) throw allowed.refusal; }
  const row = await loadPipeline(s, i.principal.workspaceId, id, lock);
  if (!row || row.deleted) throw new Refusal(404, 'not_found');
  return row;
}
async function definitionAccess(rt: Runtime, s: TenantSession, i: ResolvedIdentity, definition: PipelineRow['definition'], c: Context): Promise<void> {
  const permitted = await authorize(rt, s, i, ref(s, i.principal.workspaceId, 'schema', `${definition.catalog}.${definition.schema}`), 'write', c);
  if (!permitted.ok) throw permitted.refusal;
  if (!await rt.catalog.schemaExists(s, i.principal.workspaceId, definition.catalog, definition.schema)) throw new Refusal(404, 'not_found');
  const runtime = await authorize(rt, s, i, definition.runtime, 'read', c); if (!runtime.ok) throw runtime.refusal;
  // Pipeline Compute (Settings > Compute, Connect): the pool needs to exist and accept running from those running the pipeline.
  if (definition.compute?.kind === 'pool') {
    const pool = await rt.runs.getComputePool(s, i, definition.compute.poolId, c); if (!pool.ok) throw pool.refusal;
    const allowed = await authorize(rt, s, i, pool.value.pool.ref, 'execute', c); if (!allowed.ok) throw allowed.refusal;
  }
  // Each file: legible entries, names that point to them and SQL that prepares with the columns declared (reason in English on screen).
  for (const source of definition.sources) await checkSource(rt, s, i, definition, source, await resolveSqlInputs(rt, s, i, source.inputs, c), c);
}
export async function createDeclarative(rt: Runtime, s: TenantSession, i: ResolvedIdentity, value: unknown, key: string, c: Context): Promise<DeclarativePipeline> {
  const ws = i.principal.workspaceId;
  const definition = validateDefinition(value, s.tenantId, ws);
  const allowed = await authorize(rt, s, i, ref(s, ws, 'pipeline', ws), 'create', c); if (!allowed.ok) throw allowed.refusal;
  await definitionAccess(rt, s, i, definition, c);
  const hash = digest({ ws, definition });
  const replay = await beginIdempotent<DeclarativePipeline>(s, i.principal.subjectId, 'declarative.create', key, hash);
  if (replay.replay) { await access(rt, s, i, replay.replay.id, 'read', c); return replay.replay; }
  const asset = unwrap(await rt.catalog.createAsset(s, i, { parent: null, kind: 'pipeline', name: definition.name, classification: 'internal' }, `dp-${digest(key).slice(7)}`, c));
  await publishPolicy(s, { actor: i.principal, requestId: c.requestId }, { workspaceId: ws, policyId: `owner-read-pipeline-${asset.ref.id}`, subject: { kind: i.principal.subjectKind, id: i.principal.subjectId }, resource: { kind: 'pipeline', id: asset.ref.id }, operations: ['read'] });
  const now = rt.now();
  const row: PipelineRow = { pipeline_id: asset.ref.id, definition, revision: 1, created_by: i.principal.subjectId, created_at: now, updated_at: now, deleted: false, datasets: {}, checkpoints: {} };
  await s.query('INSERT INTO transformacao.declarative_pipelines (tenant_id,workspace_id,pipeline_id,definition,created_by,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6)', [s.tenantId, ws, row.pipeline_id, JSON.stringify(definition), row.created_by, now]);
  const result = pipelineView(row);
  await bindPipelineRuntimes(s,ws,row.pipeline_id,'d-r1',[definition.runtime]);
  await audit(rt, s, i, row.pipeline_id, 'declarative.create', allowed.value.policyVersion, c, {});
  await finishIdempotent(s, i.principal.subjectId, 'declarative.create', key, hash, result);
  return result;
}
export async function changeDeclarative(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, value: unknown, expected: number, key: string, remove: boolean, c: Context): Promise<DeclarativePipeline | null> {
  const ws = i.principal.workspaceId;
  let row: PipelineRow;
  if (remove) {
    // Tombstone preserves receipt and policy; only authorized replay over the already deleted line.
    const prior = await loadPipeline(s, ws, id, true);
    if (!prior) throw new Refusal(404, 'not_found');
    if (!prior.deleted) for (const operation of ['read', 'delete']) { const a = await authorize(rt, s, i, ref(s, ws, 'pipeline', id), operation, c); if (!a.ok) throw a.refusal; }
    row = prior;
  } else row = await access(rt, s, i, id, 'write', c, true);
  const definition = remove ? row.definition : validateDefinition(value, s.tenantId, ws);
  if (!remove) await definitionAccess(rt, s, i, definition, c);
  const op = remove ? 'declarative.delete' : 'declarative.edit';
  const hash = digest({ ws, id, definition, expected });
  const binding = digest({ groups: [...i.principal.groups].sort(), delegate: i.delegate, purpose: i.principal.purpose });
  const replay = await beginIdempotent<{ result: DeclarativePipeline | null; policyVersion: string; binding: string }>(s, i.principal.subjectId, op, key, hash);
  if (replay.replay) {
    if (row.deleted && (replay.replay.binding !== binding || replay.replay.policyVersion !== await currentPolicyVersion(s, ws, rt.policy.versionKey))) throw new Refusal(404, 'not_found');
    return replay.replay.result;
  }
  if (row.deleted) throw new Refusal(404, 'not_found');
  requireRevision(row.revision, expected);
  if ((await s.query("SELECT 1 FROM transformacao.declarative_updates WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3 AND state IN ('running','stopping')", [s.tenantId, ws, id])).rowCount) throw new Refusal(409, 'invalid_transition');
  if (Object.keys(row.datasets).length && (definition.catalog !== row.definition.catalog || definition.schema !== row.definition.schema)) throw refuseWith(422, 'capability_unsupported', 'catalog', `This pipeline already created tables in ${row.definition.catalog}.${row.definition.schema}; its catalog and schema cannot change.`);
  // The table already created keeps column names (the reader policy lists columns); change only the type is valid in the next update (replace).
  for (const source of definition.sources) if (row.datasets[source.name]) {
    const old = row.definition.sources.find(s => s.name === source.name);
    const names = (schema: typeof source.outputSchema) => schema.columns.map(c => c.name).join(', ');
    if (!old || names(old.outputSchema) !== names(source.outputSchema)) throw refuseWith(422, 'capability_unsupported', 'sources.outputSchema', `Table ${definition.catalog}.${definition.schema}.${source.name} was already created with columns (${old ? names(old.outputSchema) : ''}). Keep the same column names in ${fileName(source)} (types can change), or write the new columns in a new file.`);
  }
  row.definition = definition; row.revision++; row.updated_at = rt.now(); row.deleted = remove;
  if(!remove)await bindPipelineRuntimes(s,ws,id,'d-r'+row.revision,[definition.runtime]);
  await s.query('UPDATE transformacao.declarative_pipelines SET definition=$4, revision=$5, updated_at=$6, deleted=$7 WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3', [s.tenantId, ws, id, JSON.stringify(definition), row.revision, row.updated_at, remove]);
  if (remove) unwrap(await rt.catalog.tombstoneAsset(s, i, id, 'user_request', c));
  else { const asset = unwrap(await rt.catalog.getAsset(s, i, id, c)); unwrap(await rt.catalog.updateAsset(s, i, id, { name: definition.name }, asset.revision!, c)); }
  const decision = await authorize(rt, s, i, ref(s, ws, 'pipeline', id), 'write', c);
  if (decision.ok) await audit(rt, s, i, id, op, decision.value.policyVersion, c, {});
  const result = remove ? null : pipelineView(row);
  await finishIdempotent(s, i.principal.subjectId, op, key, hash, { result, policyVersion: await currentPolicyVersion(s, ws, rt.policy.versionKey), binding }); return result;
}
export async function startDeclarative(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, value: unknown, expected: number, key: string, c: Context): Promise<DeclarativeUpdate> {
  if (!isValid('DeclarativeUpdateRequest', value)) throw invalid('body');
  const body = value as { fullRefresh: boolean; refreshSelection?: string[]; validateOnly?: boolean };
  if (body.validateOnly && (body.fullRefresh || body.refreshSelection)) throw invalid('validateOnly');
  const p = await access(rt, s, i, id, 'execute', c, true);
  if (body.refreshSelection?.some(name => !p.definition.sources.some(source => source.name === name))) throw invalid('refreshSelection');
  const ws = i.principal.workspaceId;
  const executor=await pipelineOwnerIdentity(rt,s,i,id);if(!executor)throw new Refusal(404,'not_found');
  await definitionAccess(rt, s, executor, p.definition, c);
  for (const source of p.definition.sources) if (p.datasets[source.name]) {
    const allowed = await authorize(rt, s, executor, ref(s, ws, 'dataset', p.datasets[source.name]!), 'replace_snapshot', c);
    if (!allowed.ok) throw allowed.refusal;
  }
  const hash = digest({ ws, id, body, expected, ...(c.computePoolId ? {computePoolId:c.computePoolId} : {}) });
  const replay = await beginIdempotent<DeclarativeUpdate>(s, i.principal.subjectId, 'declarative.start', key, hash);
  if (replay.replay) { await readUpdate(rt, s, i, id, replay.replay.id, c); return replay.replay; }
  requireRevision(p.revision, expected);
  if ((await s.query("SELECT 1 FROM transformacao.declarative_updates WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3 AND state IN ('running','stopping')", [s.tenantId, ws, id])).rowCount) throw new Refusal(409, 'invalid_transition');
  if (!c.computePoolId && p.definition.compute?.kind !== 'pool') await rt.runs.requireServerless(s, executor, 'automated', c);
  const now = rt.now();
  const frozen = structuredClone(p.definition);
  for (const source of frozen.sources) for (const input of source.inputs) if (input.followLatest) {
    const head = await rt.catalog.datasetHeadDetail(s, ws, input.snapshot.resource.id);
    if (!head) throw new Refusal(404, 'not_found');
    const permitted = await rt.catalog.getDatasetVersion(s, executor, input.snapshot.resource.id, head.snapshot.resource.version, c);
    if (permitted instanceof Denied) throw permitted.refusal;
    input.snapshot = permitted.snapshot;
  }
  const selected = (name: string) => !body.refreshSelection || body.refreshSelection.includes(name);
  const row: UpdateRow = { validate_only: !!body.validateOnly, refresh_selection: body.refreshSelection ?? null, initiator: i.principal, compute_pool_id: c.computePoolId ?? (p.definition.compute?.kind === 'pool' ? p.definition.compute.poolId : null), update_id: uid(), pipeline_id: id, revision: 1, state: 'running', definition: frozen, principal: executor.principal, full_refresh: body.fullRefresh, nodes: [], events: [], created_at: now, finished_at: null, failure_code: null };
  for (const source of ordered(p.definition)) {
    let datasetId = p.datasets[source.name];
    // Dry run and table out of the selection do not create table: they only check that the name is free.
    if (!datasetId && (body.validateOnly || !selected(source.name))) {
      const name = { catalog: p.definition.catalog, schema: p.definition.schema, table: source.name };
      if (await rt.catalog.tableExists(s, ws, name)) throw refuseWith(409, 'revision_conflict', 'sources.name', `Table ${name.catalog}.${name.schema}.${name.table} already exists and was not created by this pipeline. Rename the file ${fileName(source)} or drop that table.`);
      row.nodes.push({ name: source.name, datasetId: null, runId: null, state: body.validateOnly ? 'completed' : 'skipped', rowsWritten: null, durationMs: null, snapshot: null });
      continue;
    }
    if (!datasetId) {
      const name = { catalog: p.definition.catalog, schema: p.definition.schema, table: source.name };
      if (await rt.catalog.tableExists(s, ws, name)) throw refuseWith(409, 'revision_conflict', 'sources.name', `Table ${name.catalog}.${name.schema}.${name.table} already exists and was not created by this pipeline. Rename the file ${fileName(source)} or drop that table.`);
      const asset = unwrap(await rt.catalog.createAsset(s, executor, { parent: null, kind: 'dataset', name: `${name.catalog}.${name.schema}.${name.table}`, classification: 'internal' }, `dp-table-${id}-${source.name}`, c));
      datasetId = asset.ref.id;
      await ensureOwnerRead(s, { actor: executor.principal, requestId: c.requestId }, { workspaceId: ws, datasetId, subject: { kind: executor.principal.subjectKind, id: executor.principal.subjectId }, columns: source.outputSchema.columns.map(c => c.name) });
      await rt.catalog.registerTable(s, ws, { ...name, datasetId, createdBy: executor.principal.subjectId, now,ownershipActor:executor.principal,requestId:c.requestId });
      p.datasets[source.name] = datasetId;
    }
    const allowed = await authorize(rt, s, executor, ref(s, ws, 'dataset', datasetId), 'replace_snapshot', c); if (!allowed.ok) throw allowed.refusal;
    row.nodes.push({ name: source.name, datasetId, runId: null, state: body.validateOnly ? 'completed' : 'pending', rowsWritten: null, durationMs: null, snapshot: null });
  }
  event(row, now, 'running');
  if (body.validateOnly) {
    // Dry run: definitionAccess has already prepared SQL of each file with columns and entries; nothing is saved.
    for (const node of row.nodes) event(row, now, 'validated', node.name, 'validate');
    row.state = 'completed'; row.finished_at = now; event(row, now, 'completed');
  } else if (body.refreshSelection) {
    // Outside the selection: the table stays as it is and the chosen ones read the version that the pipeline last published.
    for (const node of row.nodes) {
      if (selected(node.name)) continue;
      const checkpoint = node.datasetId ? p.checkpoints[node.name] : undefined;
      if (checkpoint && node.datasetId && (await rt.catalog.datasetHead(s, ws, node.datasetId))?.snapshotId === checkpoint.snapshot.snapshotId) {
        const output = await rt.catalog.getDatasetVersion(s, executor, checkpoint.snapshot.resource.id, checkpoint.snapshot.resource.version, c);
        if (output instanceof Denied) throw output.refusal;
        node.snapshot = checkpoint.snapshot;
      }
      node.state = 'skipped';
      event(row, now, 'skipped', node.name, 'not_selected');
    }
    for (const source of p.definition.sources) if (selected(source.name)) for (const upstream of source.dependsOn) {
      if (!row.nodes.find(n => n.name === upstream)?.snapshot && !selected(upstream)) throw refuseWith(409, 'invalid_schema', 'refreshSelection', `${source.name} reads ${upstream}, which has no data from this pipeline yet. Select ${upstream} too.`);
    }
  }
  await s.query('UPDATE transformacao.declarative_pipelines SET datasets=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3', [s.tenantId, ws, id, JSON.stringify(p.datasets)]);
  await s.query('INSERT INTO transformacao.declarative_updates (tenant_id,workspace_id,update_id,pipeline_id,state,definition,principal,full_refresh,nodes,events,created_at,initiator,compute_pool_id,launch_trigger,finished_at,validate_only,refresh_selection) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)', [s.tenantId, ws, row.update_id, id, row.state, JSON.stringify(row.definition), JSON.stringify(row.principal), row.full_refresh, JSON.stringify(row.nodes), JSON.stringify(row.events), now, JSON.stringify(row.initiator), row.compute_pool_id,c.launchTrigger??null,row.finished_at,row.validate_only,row.refresh_selection?JSON.stringify(row.refresh_selection):null]);
  const result = updateView(row);
  const decision = await authorize(rt, s, i, ref(s, ws, 'pipeline', id), 'execute', c);
  if (decision.ok) await audit(rt, s, i, id, body.validateOnly ? 'declarative.validate' : 'declarative.start', decision.value.policyVersion, c, { updateId: row.update_id, fullRefresh: body.fullRefresh, ...(body.refreshSelection ? { refreshSelection: body.refreshSelection } : {}) });
  await finishIdempotent(s, i.principal.subjectId, 'declarative.start', key, hash, result); return result;
}
export async function readUpdate(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, updateId: string, c: Context): Promise<UpdateRow> {
  await access(rt, s, i, id, 'read', c);
  const row = await loadUpdate(s, i.principal.workspaceId, updateId);
  if (!row || row.pipeline_id !== id) throw new Refusal(404, 'not_found');
  return row;
}
export async function stopDeclarative(rt: Runtime, s: TenantSession, i: ResolvedIdentity, id: string, updateId: string, expected: number, key: string, c: Context): Promise<DeclarativeUpdate> {
  await access(rt, s, i, id, 'execute', c, true);
  await readUpdate(rt, s, i, id, updateId, c);
  const row = (await loadUpdate(s, i.principal.workspaceId, updateId, true))!;
  const hash = digest({ id, updateId, ws: i.principal.workspaceId, expected });
  const replay = await beginIdempotent<DeclarativeUpdate>(s, i.principal.subjectId, 'declarative.stop', key, hash);
  if (replay.replay) return replay.replay;
  requireRevision(row.revision, expected);
  if (row.state !== 'running') throw new Refusal(409, 'invalid_transition');
  row.state = 'stopping'; event(row, rt.now(), 'stopping');
  await saveUpdate(s, i.principal.workspaceId, row);
  const decision = await authorize(rt, s, i, ref(s, i.principal.workspaceId, 'pipeline', id), 'execute', c);
  if (decision.ok) await audit(rt, s, i, id, 'declarative.stop', decision.value.policyVersion, c, { updateId });
  const result = updateView(row); await finishIdempotent(s, i.principal.subjectId, 'declarative.stop', key, hash, result); return result;
}
