import { Refusal } from '@datacube/contracts-ts';
import type { ComputePoolCreateRequest, ComputeSizePage } from '@datacube/contracts-ts';
import { assertValid } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { Deps, Outcome, RequestContext } from './deps.ts';
import { accept, refuse } from './deps.ts';
import { authorize } from './access.ts';
import { profiles } from './profiles.ts';
import type { DefinitionProfile } from './profiles.ts';
import { getEngine } from './registry.ts';
export function computeLimits(env: NodeJS.ProcessEnv = process.env) {
    const memoryBytes = Number(env.DATACUBE_COMPUTE_MEMORY_BYTES), maxConcurrentRuns = Number(env.DATACUBE_COMPUTE_MAX_CONCURRENT_RUNS);
    if (!Number.isSafeInteger(memoryBytes) || memoryBytes < 1 || !Number.isSafeInteger(maxConcurrentRuns) || maxConcurrentRuns < 1 || maxConcurrentRuns > 10000)
        throw new Refusal(503, 'dependency_unavailable', [{ field: 'compute.capacity', reason: 'required' }]);
    const dispatcherParallel = Number(env.DATACUBE_MAX_PARALLEL);
    if (!Number.isSafeInteger(dispatcherParallel) || dispatcherParallel !== maxConcurrentRuns)
        throw new Refusal(503, 'dependency_unavailable', [{ field: 'compute.dispatcherCapacity', reason: 'required' }]);
    return { memoryBytes, maxConcurrentRuns };
}
/** Memory of a consultation that the engine and installation accept: engine floor, engine limit (runtime profile and general limit) and part of a consultation in the capacity. */
export function runMemoryBounds(deps: Pick<Deps, 'config'>, profile: DefinitionProfile, limits: { memoryBytes: number; maxConcurrentRuns: number }) {
    const floor = deps.config.budgetFloor, ceiling = deps.config.budgetCeiling;
    return { min: Math.max(floor.memoryBytes, profile.minMemoryBytes ?? 0), engineMax: Math.min(ceiling.memoryBytes, profile.maxMemoryBytes ?? ceiling.memoryBytes), installationMax: Math.floor(limits.memoryBytes / limits.maxConcurrentRuns) };
}
const MiB = 1024 ** 2;
/**
 * * DAT-279 (CMP-07): the SQL warehouse form sizes (reference names) and the memory of a query in each. The scale is the one
 * that the form already used (2X-Small = 256 MiB, each size doubles the previous). The server is the only source: the screen reads from here.
 */
export const computeSizes: ReadonlyArray<readonly [ComputeSizePage['items'][number]['name'], number]> = [
    ['2X-Small', 256 * MiB], ['X-Small', 512 * MiB], ['Small', 1024 * MiB], ['Medium', 2048 * MiB], ['Large', 4096 * MiB],
    ['X-Large', 8192 * MiB], ['2X-Large', 16384 * MiB], ['3X-Large', 32768 * MiB], ['4X-Large', 65536 * MiB], ['5X-Large', 131072 * MiB],
];
/** GET /v1/engines/{id}/sizes: each size with memory and if this installation accepts it for the engine; when not, which limit bar (the engine or installation). */
export async function listComputeSizes(deps: Deps, s: TenantSession, identity: ResolvedIdentity, engineId: string, ctx: RequestContext): Promise<Outcome<ComputeSizePage>> {
    const record = await getEngine(s, identity.principal.workspaceId, engineId);
    if (!record) return refuse(404, 'not_found');
    if (!await authorize(deps, s, identity, record.engine.ref, 'read', ctx)) return refuse(404, 'not_found');
    const profile = profiles[record.engine.dialect];
    if (!profile) return refuse(422, 'capability_unsupported', [{ field: 'engineId', reason: 'unsupported' }]);
    const bounds = runMemoryBounds(deps, profile, computeLimits());
    const max = Math.min(bounds.engineMax, bounds.installationMax);
    return accept(assertValid<ComputeSizePage>('ComputeSizePage', {
        engineId, minMemoryBytes: bounds.min, maxMemoryBytes: Math.max(max, 1),
        items: computeSizes.map(([name, memoryBytes]) => {
            const limit = memoryBytes < bounds.min || memoryBytes > bounds.engineMax ? 'engine' : memoryBytes > bounds.installationMax ? 'installation' : null;
            return { name, memoryBytes, available: limit === null, limit };
        }),
    }));
}
export async function validateComputeSize(deps: Deps, s: TenantSession, workspace: string, id: string | null, input: ComputePoolCreateRequest, dialect: string, reserve: boolean, afterDrain = false) {
    const limits = computeLimits(), profile = profiles[dialect];
    if (!profile)
        throw new Refusal(422, 'capability_unsupported', [{ field: 'engineId', reason: 'unsupported' }]);
    const b = input.profile, floor = deps.config.budgetFloor, ceiling = deps.config.budgetCeiling, bounds = runMemoryBounds(deps, profile, limits);
    if ((input.minProcesses??1)>input.maxConcurrentRuns || b.memoryBytes < bounds.min || b.memoryBytes > bounds.engineMax
        || b.cpuMillis < floor.cpuMillis || b.cpuMillis > ceiling.cpuMillis || b.timeoutSeconds < floor.timeoutSeconds || b.timeoutSeconds > ceiling.timeoutSeconds
        || b.memoryBytes > bounds.installationMax || b.memoryBytes * input.maxConcurrentRuns > limits.memoryBytes || input.maxConcurrentRuns > Math.min(limits.maxConcurrentRuns, deps.config.tenantMaxActiveRuns)
        || input.maxQueuedRuns > deps.config.tenantMaxPendingRuns)
        throw new Refusal(422, 'quota_exceeded', [{ field: 'profile', reason: 'denied' }]);
    if (!reserve)
        return;
    // Includes all the workspaces of this tenant; reserved budgets, not machine-free RAM.
    // `afterDrain`: How does it look when the idle pools that are already draining out (no run in progress).
    const used = (await s.query<{
        memory: string;
        concurrency: string;
    }>(`SELECT coalesce(sum((budget->>'memoryBytes')::numeric*max_concurrent_runs),0)::text AS memory,
    coalesce(sum(max_concurrent_runs),0)::text AS concurrency FROM fundacao.compute_pools p
    WHERE tenant_id=$1 AND state IN ('ready','draining','starting') AND deleted_at IS NULL AND NOT(workspace_id=$2 AND pool_id=$3)
      AND NOT($4 AND state='draining' AND stopped_reason='auto_stop' AND NOT EXISTS(SELECT 1 FROM fundacao.runs r WHERE r.tenant_id=p.tenant_id AND r.workspace_id=p.workspace_id AND r.pool_id=p.pool_id AND r.state NOT IN ('succeeded','failed','canceled','expired')))`, [s.tenantId, workspace, id ?? '', afterDrain])).rows[0]!;
    if (Number(used.memory) + b.memoryBytes * input.maxConcurrentRuns > limits.memoryBytes || Number(used.concurrency) + input.maxConcurrentRuns > limits.maxConcurrentRuns)
        throw new Refusal(429, 'quota_exceeded', [{ field: 'compute.capacity', reason: 'denied' }]);
}
