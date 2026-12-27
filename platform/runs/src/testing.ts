// For testing only (package runs, API and dispatcher): mounts the minimum world of execution with the actual descriptor of the
// python-sandbox (adapters/engines/python-sandbox/adapter.json) adapter, runtime and functions published as artifacts.
import { readFileSync } from 'node:fs';
import type { TenantSession } from '@datacube/db';
import type { ArtifactManifest, Budget, ExecutionRequest, InputContract, LogicalSchema, Principal, ResourceRef, SecretRef } from '@datacube/contracts-ts';
import { digest } from '@datacube/contracts-ts';
import { noParametersColumn } from './profiles.ts';
import { publishPolicy } from '@datacube/policy';
import { contentDigest, registerArtifact, registerComputePool, registerEngine } from './registry.ts';
import type { AdminContext, EngineDescriptor, PoolRecord } from './registry.ts';
import { runtimeCatalog, runtimeOfRegistered } from './runtime-catalog.ts';
import { registerRuntimeVersion } from './runtimes.ts';

export interface PythonSandboxAdapter {
  schema: 1;
  engine: Omit<EngineDescriptor, never>;
  runtime: { image: string; platform: string; workerDir: string; mountPoint: string; command: string[]; user: string };
  sandbox: { pidsLimit: number; tmpfsBytes: number; maxMemoryBytes: number; nanoCpus: number; stdinMaxBytes: number; stderrTailBytes: number };
}

export const adapterDir = new URL('../../../adapters/engines/python-sandbox/', import.meta.url);
export const loadPythonAdapter = (): PythonSandboxAdapter => JSON.parse(readFileSync(new URL('adapter.json', adapterDir), 'utf8')) as PythonSandboxAdapter;

export interface DuckdbAdapter {
  schema: 1;
  engine: Omit<EngineDescriptor, never>;
  runtime: { image: string; platform: string; workerDir: string; mountPoint: string; command: string[]; user: string; libs: { package: string; version: string; dir: string; mountPoint: string; lock: string; treeDigest: string } };
  sandbox: { pidsLimit: number; tmpfsBytes: number; maxMemoryBytes: number; nanoCpus: number; stdinMaxBytes: number; stderrTailBytes: number; minMemoryBytes?: number };
}
export const duckdbAdapterDir = new URL('../../../adapters/engines/duckdb/', import.meta.url);
export const loadDuckdbAdapter = (): DuckdbAdapter => JSON.parse(readFileSync(new URL('adapter.json', duckdbAdapterDir), 'utf8')) as DuckdbAdapter;

export const testBudget: Budget = { cpuMillis: 2000, memoryBytes: 128 * 1024 ** 2, timeoutSeconds: 10, inputBytes: 16_384, outputBytes: 16_384, egressHosts: [], maxCalls: 0 };
// 16 MiB output as the compact installation pool (compact-pools.ts): the intake load requires the entire worker tmpfs.
export const poolCeiling: Budget = { cpuMillis: 60_000, memoryBytes: 512 * 1024 ** 2, timeoutSeconds: 120, inputBytes: 1_048_576, outputBytes: 16 * 1024 ** 2, egressHosts: [], maxCalls: 0 };

export const refOf = (tenantId: string, workspaceId: string, kind: string, id: string, version = '1'): ResourceRef => ({ tenantId, workspaceId, kind, id, version });

export function manifestFor(ref: ResourceRef, kind: ArtifactManifest['kind'], digest: string): ArtifactManifest {
  return {
    ref: { ...ref, kind: 'artifact' }, kind, semver: '1.0.0', state: 'published', digest, schemaVersion: '1',
    apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [],
    sbomDigest: digest, provenanceDigest: digest, signature: { keyId: 'test-key', algorithm: 'ed25519', value: 'assinatura-de-teste-sem-valor-criptografico' },
  };
}

export interface SeededEngine {
  engineId: string;
  poolId: string;
  runtime: ResourceRef;
  pool: PoolRecord;
}

/** Can use the user group in a pool, as migration 0017 does in existing pools (DAT-79). */
export async function grantUsersUse(session: TenantSession, ctx: AdminContext, workspaceId: string, poolId: string): Promise<void> {
  await publishPolicy(session, ctx, { policyId: `users-use-pool-${poolId}`, workspaceId, subject: { kind: 'group', id: 'users' }, resource: { kind: 'compute_pool', id: poolId }, operations: ['read', 'execute'] });
}

/** python-sandbox engine, a pool ready and runtime published (adapter image digest). */
export async function seedPythonEngine(session: TenantSession, ctx: AdminContext, workspaceId: string, options: { poolId?: string; maxConcurrentRuns?: number; maxQueuedRuns?: number; usersCanUse?: boolean } = {}): Promise<SeededEngine> {
  const adapter = loadPythonAdapter();
  const { engine } = await registerEngine(session, ctx, workspaceId, adapter.engine);
  const poolId = options.poolId ?? 'pool-default';
  const pool = await registerComputePool(session, ctx, workspaceId, { poolId, engineId: engine.ref.id, state: 'ready', maxConcurrentRuns: options.maxConcurrentRuns ?? 2, maxQueuedRuns: options.maxQueuedRuns ?? 5, budget: poolCeiling });
  if (options.usersCanUse !== false) await grantUsersUse(session, ctx, workspaceId, poolId);
  const runtime = refOf(session.tenantId, workspaceId, 'runtime', 'python-3.12');
  await registerArtifact(session, ctx, { manifest: manifestFor(runtime, 'runtime', adapter.engine.runtimeDigest) });
  return { engineId: engine.ref.id, poolId, runtime, pool };
}

/** Motor duckdb, a pool ready and runtime published (digest of the image composition + adaptive libraries). Runtime is `runtime/duckdb@1`, where the query module seeks it. */
export async function seedDuckdbEngine(session: TenantSession, ctx: AdminContext, workspaceId: string, options: { poolId?: string; maxConcurrentRuns?: number; maxQueuedRuns?: number; usersCanUse?: boolean } = {}): Promise<SeededEngine> {
  const adapter = loadDuckdbAdapter();
  const { engine } = await registerEngine(session, ctx, workspaceId, adapter.engine);
  const poolId = options.poolId ?? 'pool-duckdb';
  const pool = await registerComputePool(session, ctx, workspaceId, { poolId, engineId: engine.ref.id, state: 'ready', maxConcurrentRuns: options.maxConcurrentRuns ?? 2, maxQueuedRuns: options.maxQueuedRuns ?? 5, budget: { ...poolCeiling, memoryBytes: adapter.sandbox.maxMemoryBytes } });
  if (options.usersCanUse !== false) await grantUsersUse(session, ctx, workspaceId, poolId);
  const runtime = refOf(session.tenantId, workspaceId, 'runtime', 'duckdb');
  await registerArtifact(session, ctx, { manifest: manifestFor(runtime, 'runtime', adapter.engine.runtimeDigest) });
  return { engineId: engine.ref.id, poolId, runtime, pool };
}

/** Contract of parameters of a query from columns (or "no parameters" when there are none). */
export function parametersContract(columns: LogicalSchema['columns'] = []): InputContract {
  const schema: LogicalSchema = { columns: columns.length > 0 ? columns : [{ name: noParametersColumn, type: 'boolean', nullable: true }], schemaVersion: 'v1' };
  return { schema, schemaDigest: digest(schema) };
}

/** Posts an SQL query as `query` artifact and returns the reference to ExecutionRequest. */
export async function publishQuery(session: TenantSession, ctx: AdminContext, workspaceId: string, input: { id: string; sql: string; datasets: string[]; parameters?: LogicalSchema['columns']; version?: string }): Promise<ResourceRef> {
  const content = JSON.stringify({ language: 'sql', dialect: 'duckdb', sql: input.sql, datasets: input.datasets, parameters: parametersContract(input.parameters) });
  const ref = refOf(session.tenantId, workspaceId, 'query', input.id, input.version ?? '1');
  await registerArtifact(session, ctx, { manifest: manifestFor(ref, 'query', contentDigest(content)), content });
  return ref;
}

/** Post a Python function as `action` artifact and return the reference to ExecutionRequest. */
export async function publishFunction(session: TenantSession, ctx: AdminContext, workspaceId: string, input: { id: string; source: string; entrypoint?: string; secrets?: SecretRef[]; outputs?: Array<{ dataset: string|ResourceRef; schema: LogicalSchema }>; kind?: 'action' | 'notebook' | 'pipeline'; version?: string }): Promise<ResourceRef> {
  const content = JSON.stringify({ language: 'python', entrypoint: input.entrypoint ?? 'main', source: input.source, secrets: input.secrets ?? [], ...(input.outputs ? { outputs: input.outputs } : {}) });
  const ref = refOf(session.tenantId, workspaceId, input.kind ?? 'action', input.id, input.version ?? '1');
  await registerArtifact(session, ctx, { manifest: manifestFor(ref, input.kind ?? 'action', contentDigest(content)), content });
  return ref;
}

export const requestFor = (definition: ResourceRef, runtime: ResourceRef, extra: { parameters?: ExecutionRequest['parameters']; budget?: Partial<Budget> } = {}): ExecutionRequest => ({
  definition, runtime, inputs: [], parameters: extra.parameters ?? {}, budget: { ...testBudget, ...extra.budget },
});

export const adminContext = (tenantId: string, workspaceId: string, requestId = 'seed'): AdminContext => ({
  actor: { tenantId, workspaceId, subjectId: 'system-installer', subjectKind: 'service', groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 3_600_000).toISOString() } satisfies Principal,
  requestId,
});

/**
 * * Engine of a versioned runtime (DAT-110) as the installer leaves it: engine, pool ready with Can use for users, `runtime/<id>@1` artifact with
 * the adaptive digest and the environment catalog version (lock library), so that settings can fix it.
 */
export async function seedCatalogEngine(session: TenantSession, ctx: AdminContext, workspaceId: string, engineId: string, options: { poolId?: string; maxConcurrentRuns?: number; maxQueuedRuns?: number; memoryBytes?: number } = {}): Promise<SeededEngine> {
  const adapter = JSON.parse(readFileSync(new URL(`../../../adapters/engines/${engineId}/adapter.json`, import.meta.url), 'utf8')) as DuckdbAdapter;
  const catalogRuntime = runtimeCatalog.find(runtime => Object.values(runtime.engines).some(binding => binding.engineId === engineId));
  const runtimeId = Object.values(catalogRuntime?.engines ?? {}).find(binding => binding.engineId === engineId)?.runtimeId ?? engineId;
  const version = catalogRuntime?.version ?? '1';
  const { engine } = await registerEngine(session, ctx, workspaceId, adapter.engine);
  const poolId = options.poolId ?? `pool-${engineId}`;
  const pool = await registerComputePool(session, ctx, workspaceId, { poolId, engineId: engine.ref.id, state: 'ready', maxConcurrentRuns: options.maxConcurrentRuns ?? 2, maxQueuedRuns: options.maxQueuedRuns ?? 20, budget: { ...poolCeiling, memoryBytes: options.memoryBytes ?? Math.min(adapter.sandbox.maxMemoryBytes, 1024 ** 3) } });
  await grantUsersUse(session, ctx, workspaceId, poolId);
  const runtime = refOf(session.tenantId, workspaceId, 'runtime', runtimeId, version);
  await registerArtifact(session, ctx, { manifest: manifestFor(runtime, 'runtime', adapter.engine.runtimeDigest) });
  const fromCatalog = runtimeOfRegistered(runtimeId, version);
  const libraries = fromCatalog ? fromCatalog.libraries.map(library => ({ name: library.name, version: library.version })) : adapter.runtime.libs ? [{ name: adapter.runtime.libs.package, version: adapter.runtime.libs.version }] : [];
  const language = adapter.engine.dialect === 'duckdb' ? 'sql' : adapter.engine.dialect === 'typescript' ? 'typescript' : 'python';
  await registerRuntimeVersion(session, ctx, { name: runtimeId, version, language, image: adapter.runtime.image, digest: adapter.engine.runtimeDigest, libraries, librariesDigest: digest(libraries), engineId: engine.ref.id });
  return { engineId: engine.ref.id, poolId, runtime, pool };
}
