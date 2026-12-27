// ExecutionSpec mounted on the server. The client only sends ExecutionRequest (references, parameters and budget); image,
// command, mounts, container flags, main, policy and retention never come from it. Here is only contract v1: the map
// runtimeDigest -> image and command line belong to the dispatcher (closed list), not this package.
import { assertValid, canonical, digest, Refusal, uid } from '@datacube/contracts-ts';
import type { Budget, ExecutionRequest, ExecutionSpec, Principal, SecretRef } from '@datacube/contracts-ts';
import type { RunsConfig } from './config.ts';

type NumericBudget = 'cpuMillis' | 'memoryBytes' | 'timeoutSeconds' | 'inputBytes' | 'outputBytes' | 'maxCalls';
const numericFields: readonly NumericBudget[] = ['cpuMillis', 'memoryBytes', 'timeoutSeconds', 'inputBytes', 'outputBytes', 'maxCalls'];

const field = (name: string) => [{ field: `body.budget.${name}`, reason: 'invalid' as const }];

/**
 * * Budget request x limit (configuration and pool, worth the smallest) and
 * floor. Above the limit: 429 `quota_exceeded`. Below the floor: 400 (worker would not go up).Egress request: 422, the engine has no net.
 */
export function checkBudget(requested: Budget, config: RunsConfig, pool: Budget, allowsEgress: boolean, memoryFloorBytes = 0, engineMemoryCeilingBytes = Number.MAX_SAFE_INTEGER): void {
  if (requested.egressHosts.length > 0 && (!allowsEgress || requested.egressHosts.some(host => !pool.egressHosts.includes(host)))) {
    throw new Refusal(422, 'capability_unsupported', [{ field: 'body.budget.egressHosts', reason: 'unsupported' }]);
  }
  const { memoryBytes, timeoutSeconds, cpuMillis } = config.budgetFloor;
  if (requested.memoryBytes < Math.max(memoryBytes, memoryFloorBytes)) throw new Refusal(400, 'invalid_schema', field('memoryBytes'));
  if (requested.timeoutSeconds < timeoutSeconds) throw new Refusal(400, 'invalid_schema', field('timeoutSeconds'));
  if (requested.cpuMillis < cpuMillis) throw new Refusal(400, 'invalid_schema', field('cpuMillis'));
  for (const name of numericFields) {
    // The memory limit is also that of MOTOR (Docker proxy refuses container above the profile limit): without this, an application accepted here would return as infrastructure failure (x3).
    const ceiling = name === 'memoryBytes' ? Math.min(config.budgetCeiling[name], pool[name], engineMemoryCeilingBytes) : Math.min(config.budgetCeiling[name], pool[name]);
    if (requested[name] > ceiling) throw new Refusal(429, 'quota_exceeded', [{ field: `body.budget.${name}`, reason: 'denied' }]);
  }
}

/** The parameters need to fit in inputBytes (canonical form): the worker receives them integers by default input. */
export function checkParameters(request: ExecutionRequest): void {
  if (Buffer.byteLength(canonical(request.parameters), 'utf8') > request.budget.inputBytes) throw new Refusal(429, 'quota_exceeded', [{ field: 'body.parameters', reason: 'denied' }]);
}

export interface SpecInput {
  tenantId: string;
  workspaceId: string;
  request: ExecutionRequest;
  definitionDigest: string;
  runtimeDigest: string;
  engineCapability: string;
  principal: Principal;
  policyVersion: string;
  secrets: SecretRef[];
  /** Datasets that run can write (solved on admission from the definition); empty = run without publication. */
  outputs?: ExecutionSpec['outputs'];
  idempotencyKey: string;
  now: Date;
  config: RunsConfig;
}

export function buildExecutionSpec(input: SpecInput): { spec: ExecutionSpec; specDigest: string } {
  const { request, now, config } = input;
  const spec = assertValid<ExecutionSpec>('ExecutionSpec', {
    ref: { tenantId: input.tenantId, workspaceId: input.workspaceId, kind: 'execution-spec', id: uid(), version: '1' },
    definitionDigest: input.definitionDigest,
    runtime: request.runtime,
    runtimeDigest: input.runtimeDigest,
    engineCapability: input.engineCapability,
    inputs: request.inputs,
    outputs: input.outputs ?? [],
    parameters: request.parameters,
    principal: input.principal,
    policyVersion: input.policyVersion,
    budget: request.budget,
    secrets: input.secrets,
    retention: { class: 'operational', retainUntil: new Date(now.getTime() + config.retentionDays * 86_400_000).toISOString(), legalHold: false, deletionLedgerRequired: true },
    idempotencyKey: input.idempotencyKey,
    externalEffects: 'forbidden',
  });
  return { spec, specDigest: digest(spec) };
}

/** Fields that the server decides on its own: do not enter the internal submit comparison with the mounted spec. */
const serverOwned = ['ref', 'retention'] as const;

/** The spec sent to the internal submission needs to be what the server would mount for the same request. */
export function sameSpec(sent: ExecutionSpec, built: ExecutionSpec): boolean {
  const strip = (spec: ExecutionSpec): string => {
    const copy: Record<string, unknown> = { ...spec };
    for (const key of serverOwned) delete copy[key];
    return canonical(copy);
  };
  return strip(sent) === strip(built);
}

/**
 * * MAXIMUM job size that the dispatcher will send to the worker for this order (even sandbox.ts envelope): source, entry point
 * and parameters by real size, limits with the highest possible values and each secret in the worst case of escape JSON (6
 * bytes per byte). It serves to refuse on admission what the worker would never accept before creating run or container.
 */
export function estimateJobBytes(input: { source: string; entrypoint: string; parameters: ExecutionRequest['parameters']; secrets: Array<{ id: string; bytes: number }> }): number {
  const envelope = JSON.stringify({
    v: 1, source: input.source, entrypoint: input.entrypoint, parameters: input.parameters, secrets: {},
    limits: { cpuSeconds: 2_147_483_647, outputBytes: Number.MAX_SAFE_INTEGER, fileBytes: Number.MAX_SAFE_INTEGER, memoryBytes: Number.MAX_SAFE_INTEGER, threads: 1024, maxRows: 2_147_483_647 },
  });
  const secrets = input.secrets.reduce((sum, secret) => sum + 6 * Buffer.byteLength(secret.id) + 6 * secret.bytes + 8, 0);
  return Buffer.byteLength(envelope) + secrets;
}
