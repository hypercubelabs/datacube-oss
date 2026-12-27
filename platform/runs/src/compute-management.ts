import { createHash } from 'node:crypto';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, publishPolicy, operationsFor } from '@datacube/policy';
import type { PermissionTarget } from '@datacube/policy';
import { record } from '@datacube/audit';
import { digest, uid, Refusal, isValid } from '@datacube/contracts-ts';
import type { ComputePoolCreateRequest, ComputePoolOwnerRequest, ComputePoolUpdateRequest } from '@datacube/contracts-ts';
import { workspaceAdminIdentity } from '@datacube/identity';
import { apiPrincipalExists } from '../../identity/src/api-principals.ts';
import { authorize } from './access.ts';
import { accept, refuse } from './deps.ts';
import type { Deps, Outcome, RequestContext } from './deps.ts';
import { lockTenant, replayOrConflict, storeReceipt } from './idempotency.ts';
import { getArtifact, getEngine, poolColumns, poolDisplayName, poolOwner, previewWarehouseEngine, registerComputePool, toPool, warehouseChannel } from './registry.ts';
import type { PoolRow, PoolRecord } from './registry.ts';
import { reconcileComputePools } from './compute-lifecycle.ts';
import { validateComputeSize } from './compute-limits.ts';
import { getRuntimeVersion } from './runtimes.ts';
export type ComputeWriteContext = RequestContext & {
    key: string;
    ifMatch?: number;
};
export type ComputeAction = 'create' | 'update' | 'start' | 'stop' | 'delete';
export async function computePermissionTarget(s: TenantSession, ws: string, id: string): Promise<PermissionTarget | null> {
    let row = (await s.query<PoolRow>(`SELECT ${poolColumns} FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 AND deleted_at IS NULL`, [s.tenantId, ws, id])).rows[0];
    if (!row) {
        // Serverless list engines. Only an unequivocally associated pool can be your alias;
        // Never record a policy in the engine or arbitrarily choose the first pool.
        const candidates = (await s.query<PoolRow>(`SELECT ${poolColumns} FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND engine_id=$3 AND deleted_at IS NULL ORDER BY pool_id LIMIT 2`, [s.tenantId,ws,id])).rows;
        if (candidates.length !== 1) return null;
        row = candidates[0];
    }
    const owner = row ? poolOwner(row) : null;
    return row ? { id: row.pool_id, ownerSubjectId: owner?.id ?? row.created_by, ownerKind: owner?.kind ?? row.created_by_kind, resourceKind: 'compute_pool', revision: String(row.revision), columns: [] } : null;
}
/** Serialized management with admission/claim; only policy grants power, including to the creator. */
export async function manageComputePool(deps: Deps, s: TenantSession, identity: ResolvedIdentity, action: ComputeAction, id: string | null, body: unknown, ctx: ComputeWriteContext): Promise<Outcome<PoolRecord>> {
    const p = identity.principal, ws = p.workspaceId, now = deps.now();
    if (action === 'create' && !isValid('ComputePoolCreateRequest', body) || action === 'update' && !isValid('ComputePoolUpdateRequest', body))
        return refuse(400, 'invalid_schema');
    // Reference tags: a key appears only once.
    const tags = (body as { tags?: { key: string }[] } | null)?.tags;
    if (tags && new Set(tags.map(tag => tag.key)).size !== tags.length)
        return refuse(400, 'invalid_schema', [{ field: 'tags', reason: 'conflict' }]);
    await lockTenant(s, 'admission');
    await lockTenant(s, 'claim');
    await reconcileComputePools(s, ws, now);
    const operation = `compute.${action}.${createHash('sha256').update(ws + '\n' + (id ?? '')).digest('hex')}`;
    const payloadDigest = digest({ action, id, body: body ?? null, match: ctx.ifMatch ?? null });
    // Exclusion receipt can only be repeated by those who still have the policy of the excluded resource.
    let row = id ? (await s.query<PoolRow>(`SELECT ${poolColumns} FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 FOR UPDATE`, [s.tenantId, ws, id])).rows[0] : undefined;
    let ref = { tenantId: s.tenantId, workspaceId: ws, kind: 'compute_pool', id: id ?? 'create', version: String(row?.revision ?? 1) };
    if (action !== 'create' && (!row || !await authorize(deps, s, identity, ref, 'read', ctx)))
        return refuse(404, 'not_found');
    if (!await authorize(deps, s, identity, ref, action === 'create' ? 'create' : action === 'delete' ? 'delete' : action === 'start' ? 'execute' : 'write', ctx))
        return refuse(403, 'forbidden');
    const previous = await replayOrConflict(s, p.subjectId, operation, ctx.key, payloadDigest, now);
    if (previous) {
        const previousId = String(previous.receipt.poolId);
        const stored = (await s.query<PoolRow>(`SELECT ${poolColumns} FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3`, [s.tenantId, ws, previousId])).rows[0];
        if (!stored || stored.deleted_at && action !== 'delete')
            return refuse(404, 'not_found');
        ref = { ...ref, id: previousId, version: String(stored.revision) };
        if (!await authorize(deps, s, identity, ref, 'read', ctx))
            return refuse(404, 'not_found');
        if (!await authorize(deps, s, identity, ref, action === 'delete' ? 'delete' : action === 'start' ? 'execute' : 'write', ctx))
            return refuse(403, 'forbidden');
        const result = previous.receipt.result as unknown as PoolRecord;
        return accept({ ...result, pool: { ...result.pool, channel: warehouseChannel(result.pool.engine.id) } });
    }
    if (row?.deleted_at)
        return refuse(404, 'not_found');
    if (action !== 'create' && ctx.ifMatch !== row!.revision)
        return refuse(409, 'revision_conflict');
    const input = action === 'create' ? body as ComputePoolCreateRequest : row ? {
        engineId: row.engine_id, name: poolDisplayName(row), profile: { memoryBytes: row.budget.memoryBytes, cpuMillis: row.budget.cpuMillis, timeoutSeconds: row.budget.timeoutSeconds },
        maxConcurrentRuns: row.max_concurrent_runs, maxQueuedRuns: row.max_queued_runs, autoStopMinutes: row.auto_stop_minutes,minProcesses:row.min_processes, tags: row.tags, channel: warehouseChannel(row.engine_id), ...(action === 'update' ? body as ComputePoolUpdateRequest : {})
    } : null;
    if (!input)
        return refuse(404, 'not_found');
    const wantsPreview = input.channel === 'CHANNEL_NAME_PREVIEW';
    const standardSql = input.engineId === 'duckdb' || input.engineId === previewWarehouseEngine;
    if (wantsPreview && !standardSql || action === 'create' && input.engineId === previewWarehouseEngine)
        return refuse(422, 'capability_unsupported', [{ field: 'channel', reason: 'unsupported' }]);
    const engineId = standardSql ? (wantsPreview ? previewWarehouseEngine : 'duckdb') : input.engineId;
    const engineChanged = row !== undefined && row.engine_id !== engineId;
    if (action === 'create' || action === 'update' || action === 'start') {
        const engine = await getEngine(s, ws, engineId);
        if (!engine && wantsPreview)
            return refuse(422, 'capability_unsupported', [{ field: 'channel', reason: 'unsupported' }]);
        if (!engine || !await authorize(deps, s, identity, engine.engine.ref, 'read', ctx))
            return refuse(404, 'not_found');
        if (engine.state !== 'enabled')
            return refuse(409, 'invalid_transition', [{ field: 'engine.state', reason: 'denied' }]);
        if (row?.state === 'draining')
            return refuse(409, 'invalid_transition', [{ field: 'computePool.state', reason: 'denied' }]);
        if (wantsPreview) {
            const selection = { name: previewWarehouseEngine, version: '1' };
            const runtime = await getRuntimeVersion(s, ws, selection);
            const artifact = await getArtifact(s, ws, 'runtime', selection.name, selection.version);
            if (engine.engine.dialect !== 'duckdb' || runtime?.language !== 'sql' || runtime.engineId !== engineId ||
                runtime.digest !== engine.engine.runtimeDigest || artifact?.manifest.state !== 'published' ||
                artifact.manifest.digest !== runtime.digest || !artifact.manifest.signature)
                return refuse(422, 'capability_unsupported', [{ field: 'channel', reason: 'unsupported' }]);
        }
        if (engineChanged && row) {
            if (row.state !== 'stopped')
                return refuse(409, 'invalid_transition', [{ field: 'channel', reason: 'conflict' }]);
            const processes = await s.query("SELECT 1 FROM fundacao.compute_processes WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 AND state<>'removed' LIMIT 1", [s.tenantId, ws, id]);
            if (processes.rowCount)
                return refuse(409, 'invalid_transition', [{ field: 'channel', reason: 'conflict' }]);
        }
        // Changing budget with admitted runs would make the reservation less than real work.
        if (action === 'update' && (engineChanged || (body as ComputePoolUpdateRequest).profile || (body as ComputePoolUpdateRequest).maxConcurrentRuns !== undefined)) {
            const pending = await s.query("SELECT 1 FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 AND state NOT IN ('succeeded','failed','canceled','expired') LIMIT 1", [s.tenantId, ws, id]);
            if (pending.rowCount)
                return refuse(409, 'invalid_transition', [{ field: 'computePool.runningRuns', reason: 'conflict' }]);
        }
        try {
            await validateComputeSize(deps, s, ws, id, { ...input, engineId }, engine.engine.dialect, action === 'start' || row?.state === 'ready');
        }
        catch (error) {
            if (error instanceof Refusal)
                return { ok: false, refusal: error };
            throw error;
        }
    }
    const admin = { actor: p, requestId: ctx.requestId };
    if (action === 'create') {
        id = uid();
        await registerComputePool(s, admin, ws, { poolId: id, engineId, state: 'stopped', maxConcurrentRuns: input.maxConcurrentRuns, maxQueuedRuns: input.maxQueuedRuns, budget: { ...deps.config.budgetCeiling, ...input.profile, egressHosts: [] } });
        await publishPolicy(s, admin, { policyId: `compute-manager-${id}`, workspaceId: ws, subject: { kind: p.subjectKind, id: p.subjectId }, resource: { kind: 'compute_pool', id }, operations: operationsFor('compute_pool', 'manage') });
        await s.query('UPDATE fundacao.compute_pools SET name=$4,auto_stop_minutes=$5,min_processes=$6,tags=$7,channel=$8 WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3', [s.tenantId, ws, id, input.name, input.autoStopMinutes,input.minProcesses??1, JSON.stringify(input.tags ?? []), input.channel ?? 'CHANNEL_NAME_CURRENT']);
    }
    else if (action === 'update') {
        await s.query(`UPDATE fundacao.compute_pools SET name=$4,budget=$5,max_concurrent_runs=$6,max_queued_runs=$7,auto_stop_minutes=$8,min_processes=$9,tags=$10,channel=$11,engine_id=$12,revision=revision+1
      WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3`, [s.tenantId, ws, id, input.name, JSON.stringify({ ...row!.budget, ...input.profile }), input.maxConcurrentRuns, input.maxQueuedRuns, input.autoStopMinutes,input.minProcesses??1, JSON.stringify(input.tags ?? []), warehouseChannel(engineId), engineId]);
    }
    else if (action === 'start') {
        if (row!.state !== 'stopped' && row!.state !== 'ready')
            return refuse(409, 'invalid_transition');
        await s.query("UPDATE fundacao.compute_pools SET state=CASE WHEN runtime_required THEN 'starting' ELSE 'ready' END,started_at=$4,stopped_reason=NULL,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3", [s.tenantId, ws, id, now]);
    }
    else if (action === 'stop') {
        await s.query("UPDATE fundacao.compute_pools SET state='draining',stopped_reason='manual',revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3", [s.tenantId, ws, id]);
        await reconcileComputePools(s, ws, now);
    }
    else {
        const pending = await s.query("SELECT 1 FROM fundacao.runs WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 AND state NOT IN ('succeeded','failed','canceled','expired') LIMIT 1", [s.tenantId, ws, id]);
        if (row!.state !== 'stopped' || pending.rowCount)
            return refuse(409, 'invalid_transition', [{ field: 'computePool.state', reason: 'conflict' }]);
        await s.query('UPDATE fundacao.compute_pools SET deleted_at=$4,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3', [s.tenantId, ws, id, now]);
    }
    row = (await s.query<PoolRow>(`SELECT ${poolColumns} FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3`, [s.tenantId, ws, id])).rows[0]!;
    const result = toPool(s.tenantId, ws, row);
    await record(s, { principal: p, operation: `compute_pool.${action}`, resource: { kind: 'compute_pool', id: id! }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws, deps.policy.versionKey), requestId: ctx.requestId, payload: { revision: row.revision, state: row.state } });
    await storeReceipt(s, p.subjectId, operation, ctx.key, payloadDigest, { poolId: id, result }, now, deps.config.idempotencyHours);
    return accept(result);
}

/**
 * * DAT-279 (CMP-09): "Assign new owner" of SQL warehouse permissions dialog (PUT /v1/compute-pools/{id}/owner). Only the
 * current owner or the workspace administrator changes the owner; the new owner is a workingspace active service person or account. The
 * rules of the owner (read and manage pool) pass to the new owner; the other permissions do not change ("No other sharing settings will change"). Whoever
 * created it continues in created_by ("Created by").
 */
export async function transferComputePoolOwner(deps: Deps, s: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, ctx: ComputeWriteContext): Promise<Outcome<PoolRecord>> {
    const p = identity.principal, ws = p.workspaceId, now = deps.now();
    if (!isValid('ComputePoolOwnerRequest', body))
        return refuse(400, 'invalid_schema');
    const next = (body as ComputePoolOwnerRequest).owner;
    await lockTenant(s, 'admission');
    const operation = `compute.owner.${createHash('sha256').update(ws + '\n' + id).digest('hex')}`;
    const payloadDigest = digest({ id, owner: next, match: ctx.ifMatch ?? null });
    let row = (await s.query<PoolRow>(`SELECT ${poolColumns} FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3 FOR UPDATE`, [s.tenantId, ws, id])).rows[0];
    const ref = { tenantId: s.tenantId, workspaceId: ws, kind: 'compute_pool', id, version: String(row?.revision ?? 1) };
    if (!row || row.deleted_at || !await authorize(deps, s, identity, ref, 'read', ctx))
        return refuse(404, 'not_found');
    // The exchange takes management from the person who made it: the repetition of the same key returns the receipt to those who still read the warehouse, without requiring that it continue to owner.
    const previous = await replayOrConflict(s, p.subjectId, operation, ctx.key, payloadDigest, now);
    if (previous)
        return accept(previous.receipt.result as unknown as PoolRecord);
    const current = poolOwner(row);
    const owns = !identity.delegate && current !== null && current.id === p.subjectId && current.kind === p.subjectKind;
    if (!owns && !await workspaceAdminIdentity(s, identity, ws)) {
        await record(s, { principal: p, operation: 'compute_pool.owner', resource: { kind: 'compute_pool', id }, decision: 'denied', policyVersion: await currentPolicyVersion(s, ws, deps.policy.versionKey), requestId: ctx.requestId, payload: {} });
        return refuse(403, 'forbidden');
    }
    if (ctx.ifMatch !== row.revision)
        return refuse(409, 'revision_conflict');
    if (!await apiPrincipalExists(s, ws, next.kind, next.id))
        return refuse(400, 'invalid_schema', [{ field: 'owner', reason: 'invalid' }]);
    if (current?.id !== next.id || current?.kind !== next.kind) {
        await s.query('UPDATE fundacao.compute_pools SET owner_subject_id=$4,owner_kind=$5,revision=revision+1 WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3', [s.tenantId, ws, id, next.id, next.kind]);
        const admin = { actor: p, requestId: ctx.requestId }, resource = { kind: 'compute_pool', id };
        // The two rules that the product gives to the owner (registerComputePool and screen creation) change subject; no other rules change.
        const ownerPolicies = (await s.query<{ policy_id: string; operations: string[] }>(`SELECT policy_id,operations FROM fundacao.effective_policies
          WHERE tenant_id=$1 AND workspace_id=$2 AND resource_kind='compute_pool' AND resource_id=$3 AND policy_id=ANY($4::text[]) AND (expires_at IS NULL OR expires_at>clock_timestamp())`,
          [s.tenantId, ws, id, [`owner-read-pool-${createHash('sha256').update(id).digest('hex').slice(0, 32)}`, `owner-read-pool-${createHash('md5').update(id).digest('hex')}`, `compute-manager-${id}`]])).rows;
        for (const rule of ownerPolicies)
            await publishPolicy(s, admin, { policyId: rule.policy_id, workspaceId: ws, subject: next, resource, operations: rule.operations });
        // Pool without an owner management rule (created by the installer): the new owner receives the management, like who creates it on the screen.
        if (!ownerPolicies.some(rule => rule.policy_id === `compute-manager-${id}`))
            await publishPolicy(s, admin, { policyId: `compute-manager-${id}`, workspaceId: ws, subject: next, resource, operations: operationsFor('compute_pool', 'manage') });
    }
    row = (await s.query<PoolRow>(`SELECT ${poolColumns} FROM fundacao.compute_pools WHERE tenant_id=$1 AND workspace_id=$2 AND pool_id=$3`, [s.tenantId, ws, id])).rows[0]!;
    const result = toPool(s.tenantId, ws, row);
    await record(s, { principal: p, operation: 'compute_pool.owner', resource: { kind: 'compute_pool', id }, decision: 'allowed', policyVersion: await currentPolicyVersion(s, ws, deps.policy.versionKey), requestId: ctx.requestId, payload: { before: current, after: next, revision: row.revision } });
    await storeReceipt(s, p.subjectId, operation, ctx.key, payloadDigest, { poolId: id, result }, now, deps.config.idempotencyHours);
    return accept(result);
}
