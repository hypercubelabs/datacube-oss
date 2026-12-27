import { Denied } from '@datacube/catalog';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { executionIdentity, selectRun, selectAttempts } from '@datacube/runs';
import { access } from './declarative.ts';
import { cleanupDeclarative } from './declarative-cleanup.ts';
import { loadPipeline, loadUpdate, event, saveUpdate, inputSnapshot } from './declarative-store.ts';
import type { PipelineRow, UpdateRow } from './declarative-store.ts';
import { ensureSql, fileName, implementationDigest, isPython, ordered, pythonDefinition, resolveSqlInputs, sqlDefinition } from './declarative-definition.ts';
import { authorize } from './runtime.ts';
import { refusalMessage, runFailureMessage } from './declarative-failures.ts';
import type { Runtime, Context } from './runtime.ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { ref } from './store.ts';

/** One step by tick; the database serializes stop, editing and competing coordinators. */
async function progress(rt: Runtime, s: TenantSession, i: ResolvedIdentity, p: PipelineRow, u: UpdateRow, c: Context, admit=true): Promise<boolean> {
  const ws = i.principal.workspaceId;
  for (const source of ordered(u.definition)) {
    const node = u.nodes.find(n => n.name === source.name)!;
    if (['completed', 'skipped'].includes(node.state)) continue;
    if (!node.datasetId) throw new Refusal(409, 'invalid_transition');
    if (node.runId) {
      const allowed = await rt.runs.getRun(s, i, node.runId, c); if (!allowed.ok) throw allowed.refusal;
      const run = await selectRun(s, ws, node.runId);
      if (!run) throw new Refusal(404, 'not_found');
      if (u.state === 'stopping' && !['succeeded', 'failed', 'canceled', 'expired', 'committing', 'cancel_requested'].includes(run.state)) {
        const stopped = await rt.runs.cancel(s, i, node.runId, { expectedRevision: run.revision, reason: 'user' }, { ...c, key: `dp-stop-${u.update_id}-${node.name}`, ifMatch: run.revision });
        if (!stopped.ok) throw stopped.refusal;
        return false;
      }
      if (!['succeeded', 'failed', 'canceled', 'expired'].includes(run.state)) return false;
      const attempts = await selectAttempts(s, ws, node.runId);
      const first = attempts.map(a => a.started_at).filter((v): v is Date => v !== null).sort((a, b) => a.getTime() - b.getTime())[0];
      node.durationMs = run.finished_at && first ? Math.max(0, run.finished_at.getTime() - first.getTime()) : null;
      if (run.state !== 'succeeded') {
        node.state = run.state === 'canceled' ? 'canceled' : 'failed';
        u.state = u.state === 'stopping' ? 'canceled' : 'failed';
        u.failure_code = u.state === 'failed' ? (allowed.value.failure?.code??'execution_failed') : null;
        // The reason the runner returned (SQL, like, time) is worth more than the run code, which in this case is just "did not record the output".
        u.failure_message = u.state === 'failed' ? runFailureMessage(node.name, allowed.value.failure, u.definition.budget, node.observed?.error, fileName(source)) : null;
        u.finished_at = rt.now(); event(u, rt.now(), node.state, node.name); return true;
      }
      const snapshot = run.receipt?.outputs.find(o => o.resource.id === node.datasetId);
      if (!snapshot || run.receipt!.outputs.length !== 1) throw new Refusal(409, 'invalid_transition');
      const output = await rt.catalog.getDatasetVersion(s, i, snapshot.resource.id, snapshot.resource.version, c);
      if (output instanceof Denied) throw output.refusal;
      if (digest(output.snapshot) !== digest(snapshot)) throw new Refusal(409, 'snapshot_conflict');
      node.snapshot = snapshot; node.state = 'completed';
      // The measurement is only public after the receipt confirms exactly the observed attempt.
      node.rowsWritten = node.observed?.attemptId === run.receipt!.attemptId ? node.observed.rowsWritten ?? null : null;
      p.checkpoints[source.name] = { fingerprint: node.fingerprint!, snapshot };
      await s.query('UPDATE transformacao.declarative_pipelines SET checkpoints=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND pipeline_id=$3', [s.tenantId, ws, p.pipeline_id, JSON.stringify(p.checkpoints)]);
      event(u, rt.now(), 'completed', node.name, 'recompute_replace');
      if(admit)return true;
      continue;
    }
    if (u.state === 'stopping') { node.state = 'canceled'; continue; }
    if(!admit)return true; // Consolidated receipts, without admitting the next knot after deadline.
    const snapshots = [...source.inputs.map(input => ({ alias: input.alias, snapshot: inputSnapshot(u, source.name, input) })), ...source.dependsOn.map(name => {
      const dependency = u.nodes.find(n => n.name === name);
      if (!dependency?.snapshot) throw new Refusal(409, 'invalid_transition');
      return { alias: name, snapshot: dependency.snapshot };
    })];
    const inputs = await resolveSqlInputs(rt, s, i, snapshots, c);
    const outputAccess = await authorize(rt, s, i, ref(s, ws, 'dataset', node.datasetId), 'replace_snapshot', c); if (!outputAccess.ok) throw outputAccess.refusal;
    const fingerprint = digest({ source, implementation: implementationDigest(source), inputs: inputs.map(v => ({ alias: v.alias, snapshot: v.snapshot })), runtime: u.definition.runtime });
    node.fingerprint = fingerprint;
    const previous = p.checkpoints[source.name];
    if (!u.full_refresh && previous?.fingerprint === fingerprint) {
      const head = await rt.catalog.datasetHead(s, ws, node.datasetId);
      if (head?.snapshotId === previous.snapshot.snapshotId) {
        const output = await rt.catalog.getDatasetVersion(s, i, previous.snapshot.resource.id, previous.snapshot.resource.version, c);
        if (output instanceof Denied) throw output.refusal;
        if (digest(output.snapshot) !== digest(previous.snapshot)) throw new Refusal(409, 'snapshot_conflict');
        node.state = 'skipped'; node.snapshot = previous.snapshot; node.rowsWritten = 0; node.durationMs = 0;
        event(u, rt.now(), 'skipped', node.name, 'unchanged_skip'); return true;
      }
    }
    const content = isPython(source) ? pythonDefinition(source, node.datasetId, source.outputSchema, inputs, u.definition.budget.timeoutSeconds) : sqlDefinition(source, u.definition.catalog, node.datasetId, source.outputSchema, inputs, u.definition.budget.timeoutSeconds);
    const definition = await ensureSql(s, i.principal, c, p.pipeline_id, content);
    const byDataset = new Map<string, typeof inputs[number]['snapshot']>();
    for (const input of inputs) {
      const prior = byDataset.get(input.dataset);
      if (prior && digest(prior) !== digest(input.snapshot)) throw new Refusal(409, 'snapshot_conflict');
      byDataset.set(input.dataset, input.snapshot);
    }
    const unique = [...byDataset.values()];
    // In continuous the same file runs again with each new data: the run key takes the read versions.
    const submitted = await rt.runs.submit(s, i, { definition, runtime: u.definition.runtime, inputs: unique, parameters: {}, budget: u.definition.budget }, { ...c, computePoolId: u.compute_pool_id ?? undefined, key: `dp-${u.update_id}-${source.name}${continuous(u) ? `-${digest(unique).slice(7, 31)}` : ''}` });
    if (!submitted.ok) throw submitted.refusal;
    node.runId = submitted.value.run.ref.id; node.state = 'running';
    event(u, rt.now(), 'running', node.name, 'recompute_replace'); return true;
  }
  // Continuous mode (JOB-22): the update does not end; it waits for new data in the entries following the table until someone stops.
  if (u.state === 'running' && continuous(u)) return admit ? newData(rt, s, i, u, c) : false;
  u.state = u.state === 'stopping' ? 'canceled' : 'completed'; u.finished_at = rt.now(); event(u, rt.now(), u.state); return true;
}

export const continuous = (u: Pick<UpdateRow, 'definition' | 'validate_only'>): boolean => u.definition.mode === 'continuous' && !u.validate_only;
/**
 * * Idle continuous update: gives the newest version of each entry following the table (followLatest). With new data (and reading still allowed
 * to those who run), the input starts pointing at it and the file and those who depend on it return to hanging; the next tick wheel.
 * No new data saves nothing. Tables outside the selection (Run with table selection) continue out.
 */
async function newData(rt: Runtime, s: TenantSession, i: ResolvedIdentity, u: UpdateRow, c: Context): Promise<boolean> {
  const ws = i.principal.workspaceId;
  const changed = new Set<string>();
  for (const source of u.definition.sources) {
    const node = u.nodes.find(n => n.name === source.name);
    if (!node?.datasetId || (u.refresh_selection && !u.refresh_selection.includes(source.name))) continue;
    for (const input of source.inputs) {
      if (!input.followLatest) continue;
      const current = inputSnapshot(u, source.name, input);
      const head = await rt.catalog.datasetHeadDetail(s, ws, current.resource.id);
      if (!head) throw new Refusal(404, 'not_found');
      if (head.snapshot.snapshotId === current.snapshotId) continue;
      const permitted = await rt.catalog.getDatasetVersion(s, i, current.resource.id, head.snapshot.resource.version, c);
      if (permitted instanceof Denied) throw permitted.refusal;
      (u.input_snapshots ??= {})[`${source.name}/${input.alias}`] = permitted.snapshot; changed.add(source.name);
    }
  }
  if (!changed.size) return false;
  // The file with new data and all those who read from it (directly or indirectly) reput; the others keep the table they have already published.
  for (const source of ordered(u.definition)) if (source.dependsOn.some(name => changed.has(name))) changed.add(source.name);
  for (const node of u.nodes) {
    if (!changed.has(node.name) || (u.refresh_selection && !u.refresh_selection.includes(node.name))) continue;
    Object.assign(node, { state: 'pending', runId: null, rowsWritten: null, durationMs: null, snapshot: null });
    delete node.observed; delete node.fingerprint;
    event(u, rt.now(), 'pending', node.name, 'new_data');
  }
  // The frozen definition does not change: the new version of each entry is in input_snapshots; the receipt of each node continues pointing to the one he read.
  await s.query('UPDATE transformacao.declarative_updates SET input_snapshots=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND update_id=$3', [s.tenantId, ws, u.update_id, JSON.stringify(u.input_snapshots)]);
  return true;
}

/** Lines that a node can record. It is the MAX_ROWS of the three programs running in the worker (declarative-sql.py, declarative-python.py and visual-prep-runner.py). */
export const MAX_OUTPUT_ROWS = 500_000;

/** The internal door of the ResultSink. The countdown is provisional and linked to the attempt until the commit. */
export async function observeDeclarativeResult(s: TenantSession, ws: string, runId: string, attemptId: string, value: unknown): Promise<void> {
  const found = (await s.query<{ update_id: string }>("SELECT update_id FROM transformacao.declarative_updates WHERE tenant_id=$1 AND workspace_id=$2 AND state IN ('running','stopping') AND EXISTS (SELECT 1 FROM jsonb_array_elements(nodes) n WHERE n->>'runId'=$3)", [s.tenantId, ws, runId])).rows[0];
  if (!found) return;
  const row = (await loadUpdate(s, ws, found.update_id, true))!;
  const run = await selectRun(s, ws, runId);
  const attempt = (await selectAttempts(s, ws, runId)).find(a => a.attempt_id === attemptId && a.state === 'running');
  const result = value as { rowsWritten?: unknown; error?: unknown } | null;
  if (!run || !attempt || !['running', 'committing'].includes(run.state) || !result) throw new Refusal(400, 'invalid_schema');
  const node = row.nodes.find(n => n.runId === runId)!;
  // The runner refused (SQL, like, time): nothing was recorded, run failed due to lack of output and the reason remains for the screen.
  if (typeof result.error === 'string' && result.error.length > 0 && result.error.length <= 500 && Object.keys(result).length === 1) node.observed = { attemptId, error: result.error };
  else if (Number.isSafeInteger(result.rowsWritten) && Number(result.rowsWritten) >= 0 && Number(result.rowsWritten) <= MAX_OUTPUT_ROWS && Object.keys(result).length === 1) node.observed = { attemptId, rowsWritten: Number(result.rowsWritten) };
  else throw new Refusal(400, 'invalid_schema');
  await s.query('UPDATE transformacao.declarative_updates SET nodes=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND update_id=$3', [s.tenantId, ws, row.update_id, JSON.stringify(row.nodes)]);
}

export async function reconcileDeclarative(rt: Runtime, s: TenantSession, ws: string, updateId: string, c: Context, admit=true): Promise<void> {
  const initial = await loadUpdate(s, ws, updateId); if (!initial || !['running', 'stopping'].includes(initial.state)) return;
  const p = await loadPipeline(s, ws, initial.pipeline_id, true);
  const u = await loadUpdate(s, ws, updateId, true); if (!p || !u || !['running', 'stopping'].includes(u.state)) return;
  if (u.state === 'stopping') { await cleanupDeclarative(rt,s,ws,updateId,u.initiator??u.principal,c); return; }
  await s.query('SAVEPOINT declarative_progress');
  try {
    const i = await executionIdentity(s, u.principal, { refreshPrincipal: true });
    if (!i) throw new Refusal(404, 'not_found');
    await access(rt, s, i, p.pipeline_id, 'execute', c);
    if (await progress(rt, s, i, p, u, c,admit)) await saveUpdate(s, ws, u);
    await s.query('RELEASE SAVEPOINT declarative_progress');
  } catch (error) {
    await s.query('ROLLBACK TO SAVEPOINT declarative_progress');
    if (!(error instanceof Refusal)) throw error; // Unknown infrastructure: next round tries again
    const current = (await loadUpdate(s, ws, updateId))!;
    await cleanupDeclarative(rt,s,ws,updateId,current.initiator??current.principal,c,error.code,refusalMessage(error));
    await s.query('RELEASE SAVEPOINT declarative_progress');
  }
}
