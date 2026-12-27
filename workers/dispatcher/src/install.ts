// Record of real infrastructure, no datasets, example functions or human identities.
import { readFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, createHash, sign } from 'node:crypto';
import { createDatabase } from '../../../platform/db/src/index.ts';
import { requireSecret, readSecret } from '../../../platform/installation/src/secrets.ts';
import { backfillInstallationAdmin } from '../../../platform/installation/src/installation-admin.ts';
import { createSecrets, keyringFromEnv, platformVault, connectionVault } from '../../../platform/secrets/src/index.ts';
import { createPlatformConfig } from '../../../platform/settings/src/index.ts';
import { createConnectorRuntime, applyApp } from '../../../platform/ai/tess/src/work-connections.ts';
import { providerIds, providers } from '../../../platform/ai/tess/src/connectors.ts';
import { registerEngine, getComputePool, registerComputePool, registerArtifact, getArtifact, databaseRuntimeVersion, compactPoolBudget, upgradeCompactPool, applyComputeReserve, releaseFixedPool, computeMinReady, registerRuntimeVersion, runtimeOfRegistered, seedWorkspaceCompute, publishInstallerPoolUse } from '../../../platform/runs/src/index.ts';
import { digest as canonicalDigest } from '../../../platform/contracts-ts/src/index.ts';
import { ensureDefinition } from '../../../platform/ingestion/src/index.ts';
import { libsDirsFromEnv, loadProfiles } from './profiles.ts';
import { grantMembership, findMemberships, listWorkspaces } from '../../../platform/identity/src/index.ts';
import {platformEnvironment} from './platform-env.ts';
import { prepareDatabaseRuntimeUpgrade } from './database-runtime.ts';

const db = createDatabase({ connectionString: requireSecret(process.env, 'DATACUBE_DATABASE_URL') });
try {
  const database=process.env.DATACUBE_DATABASE_CONNECTORS==='on', customConnector=process.env.DATACUBE_CUSTOM_CONNECTORS==='on';
  if(customConnector&&!database)throw new Error('Custom Connector requires gateway connectors');
  const profiles = loadProfiles('/repo', { database,customConnector,libsDirs: libsDirsFromEnv(process.env),stampsDir:process.env.DATACUBE_RUNTIME_STAMPS||undefined });
  if (!profiles.some(profile => profile.engineId === 'duckdb')) throw new Error('runtime DuckDB not checked');
  const previewInstalled = profiles.some(profile => profile.engineId === 'duckdb-preview');
  if (process.env.DATACUBE_DUCKDB_PREVIEW_LIBS && !previewInstalled) throw new Error('runtime DuckDB Preview not checked');
  const tenantId = 'installation', workspaceId = 'default';
  const actor = { tenantId, workspaceId, subjectId: 'installation-cli', subjectKind: 'service' as const, groups: [], purpose: 'bootstrap', sessionExpiresAt: new Date(Date.now() + 60_000).toISOString() };
  await db.withTenant(tenantId, async session => {
    await session.query("SELECT pg_advisory_xact_lock(hashtext('datacube-runtime-install'))");
    const ctx = { actor, requestId: 'install-runtime' };
    const engines:Array<[string,string,string|null]>=[['python-sandbox','python-3.12','compact-python'],['duckdb','duckdb','compact-duckdb']];
    if(previewInstalled)engines.push(['duckdb-preview','duckdb-preview',null]);
    if(process.env.DATACUBE_DATABASE_CONNECTORS==='on'){if(!profiles.some(p=>p.engineId==='database-python'))throw new Error('runtime database not checked');engines.push(['database-python','database-python','compact-database']);}
    if(customConnector){if(!profiles.some(p=>p.engineId==='custom-python'))throw new Error('Runtime Custom Connector not verified');engines.push(['custom-python','custom-python','compact-custom']);}
    // DAT-110: catalog runtimes. Only enter when the engine has been checked (libraries with the treeDigest of the adapter); without the volume, the installation follows as before.
    for (const [engineId, runtimeId, poolId] of [['python-data', 'python-3.12-data', 'compact-python-data'], ['duckdb-data', 'duckdb-python-3.12-data', 'compact-duckdb-data'], ['node-22', 'node-22', 'compact-node-22'], ['python-data-v2','python-3.12-data','compact-python-data-v2'],['python-ml','python-3.12-ml','compact-python-ml']] as const)
      if (profiles.some(p => p.engineId === engineId)) engines.push([engineId, runtimeId, poolId]);
    for (const [engineId, runtimeId, poolId] of engines) {
      const adapter = JSON.parse(readFileSync(`/repo/adapters/engines/${engineId}/adapter.json`, 'utf8'));
      // Runtime of databases: previous revisions with another digest remain recorded; their runs need to end before the new one enters (database-runtime.ts).
      if(engineId==='database-python')await prepareDatabaseRuntimeUpgrade(session,tenantId,workspaceId,adapter.engine.runtimeDigest);
      await registerEngine(session, ctx, workspaceId, adapter.engine);
      if(poolId&&['compact-python','compact-duckdb'].includes(poolId))await upgradeCompactPool(session,ctx,workspaceId,poolId);
      // DAT-110 and DAT-366: installer pools created before with min_processes 1 and without stop stop stop to stop alone (what a person set stays).
      else if(poolId)await releaseFixedPool(session,workspaceId,poolId);
      if (poolId&&!await getComputePool(session, workspaceId, poolId)) {
        await registerComputePool(session, ctx, workspaceId, { poolId: poolId, engineId: adapter.engine.id, state: 'ready', maxConcurrentRuns: 1, maxQueuedRuns: 10, budget: { ...compactPoolBudget, ...(engineId==='python-ml'?{memoryBytes:512*1024**2}:{}), ...(process.env.DATACUBE_COMPACT_OUTPUT_BYTES ? { outputBytes: Number(process.env.DATACUBE_COMPACT_OUTPUT_BYTES) } : {}), ...(process.env.DATACUBE_COMPACT_TIMEOUT_SECONDS ? { timeoutSeconds: Number(process.env.DATACUBE_COMPACT_TIMEOUT_SECONDS) } : {}) } });
        // DAT-79: admission requires read+execut on the pool; compact pools are born with Can use for the users group (as before checking).
        await publishInstallerPoolUse(session, actor, ctx.requestId, workspaceId, poolId);
      }
      // DAT-178: Minimum reserve of compute in the pool that Tess and SQL Editor use (compact-duckdb). DATACUBE_COMPUTE_MIN_READY (default 1; 0 shuts down). admin-adjusted Pool is not overwritten.
      if (poolId === 'compact-duckdb') await applyComputeReserve(session, workspaceId, poolId, computeMinReady(), { maxConcurrent: Number(process.env.DATACUBE_MAX_PARALLEL ?? 2), memoryBytes: Number(process.env.DATACUBE_WORKER_MEMORY_BYTES ?? 536870912) });
      if (!(await findMemberships(session, 'svc-dispatcher', workspaceId)).length) await grantMembership(session, ctx, { workspaceId, subjectId: 'svc-dispatcher', subjectKind: 'service', groups: [] });
      const version = engineId === 'database-python' ? databaseRuntimeVersion : engineId === 'custom-python' ? '2' : adapter.runtime.environment?.split('@')[1] ?? '1';
      const ref = { tenantId, workspaceId, kind: 'runtime', id: runtimeId, version };
      const existing = await getArtifact(session, workspaceId, ref.kind, ref.id, ref.version);
      if (existing && existing.manifest.digest !== adapter.engine.runtimeDigest) throw new Error('installed runtime differs from approved digest');
      if (!existing) {
        // Signature key separate from the vault, generated by CLI and kept in the key file.
        const seed = Buffer.from(requireSecret(process.env, 'DATACUBE_RUNTIME_SIGNING_KEY'), 'base64');
        if (seed.length !== 32) throw new Error('invalid signature key');
        const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), type: 'pkcs8', format: 'der' });
        const keyId = createHash('sha256').update(createPublicKey(privateKey).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 32);
        const digest = adapter.engine.runtimeDigest;
        const fileDigest = (path: string) => `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
        await registerArtifact(session, ctx, { manifest: { ref: { ...ref, kind: 'artifact' }, kind: 'runtime', semver: version + '.0.0', state: 'published', digest, schemaVersion: '1', apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [], sbomDigest: fileDigest(`/repo/adapters/engines/${engineId}/sbom.json`), provenanceDigest: fileDigest(`/repo/adapters/engines/${engineId}/provenance.json`), signature: { keyId, algorithm: 'ed25519', value: sign(null, Buffer.from(digest), privateKey).toString('base64') } } });
      }
      if (!['database-python','custom-python'].includes(engineId)) {
        // Catalogue Runtimes (DAT-110) record the closed list of lock libraries; the ones before, the mounted library (or none).
        const fromCatalog = runtimeOfRegistered(runtimeId, version);
        const libraries = fromCatalog ? fromCatalog.libraries.map(library => ({ name: library.name, version: library.version })) : adapter.runtime.libs ? [{ name: adapter.runtime.libs.package, version: adapter.runtime.libs.version }] : [];
        const language = adapter.engine.dialect === 'duckdb' ? 'sql' : adapter.engine.dialect === 'typescript' ? 'typescript' : 'python';
        await registerRuntimeVersion(session, ctx, { name: runtimeId, version, language, image: adapter.runtime.image, digest: adapter.engine.runtimeDigest, libraries, librariesDigest: canonicalDigest(libraries), engineId });
      }
    }
    // DAT-179 T7: the installation .env goes to the vault and to the platform configuration record (.env value wins and locks the field). Without open safe, nothing is recorded and the up follows.
    {
      const secrets = createSecrets({ keyring: keyringFromEnv({ ...process.env, DATACUBE_SECRET_KEY: readSecret(process.env, 'DATACUBE_SECRET_KEY') }) });
      if (secrets.isOpen) {
        const config = createPlatformConfig({ vault: platformVault(secrets) });
        const rt = createConnectorRuntime({ policy: {} as never, vault: connectionVault(secrets) });
        const report = await config.syncFromEnv(session, actor, 'install-platform-config', platformEnvironment(process.env), async (app, input) => {
          const provider = providerIds.find(id => providers[id].app === app);
          if (provider) await applyApp(session, { principal: actor } as never, provider, input, 'install-platform-config', rt);
        });
        // Just field names, never values.
        console.log(`Configuração da plataforma (.env): aplicados ${report.applied.length}, iguais ${report.unchanged.length}, liberados ${report.released.length}${report.invalid.length ? `, inválidos (ignorados): ${report.invalid.join(', ')}` : ''}.`);
      }
    }
    // DAT-179 T7: old installations win the installation administrator by proving the first administrator's trail (without single proof, no one gets promoted).
    console.log(`Installation administrator: ${await backfillInstallationAdmin(session)}.`);
    await ensureDefinition(session, actor, 'install-ingestion', { prefix: 'ingest-validate', entrypoint: 'validate' });
    // DAT-290: Other workspaces in the account receive the same engines, runtimes and pools (the ones created before this were born without any).
    for (const other of (await listWorkspaces(session)).filter(entry => entry.state === 'active' && entry.workspaceId !== workspaceId)) {
      const databaseEngine = engines.find(([engineId]) => engineId === 'database-python');
      if (databaseEngine) await prepareDatabaseRuntimeUpgrade(session, tenantId, other.workspaceId, JSON.parse(readFileSync('/repo/adapters/engines/database-python/adapter.json', 'utf8')).engine.runtimeDigest);
      const seeded = await seedWorkspaceCompute(session, other.workspaceId, ctx.requestId);
      console.log(`Workspace ${other.workspaceId}: ${seeded.engines} motores em dia, ${seeded.pools.length} pools criados.`);
    }
  });
  console.log('Python/DuckDB engines, compact pools and prepared intake validator. No user data was created.');
} finally { await db.close(); }
