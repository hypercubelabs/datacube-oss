// CAT-08 (slice 3b): The run of a Clean Room notebook is a common run of fundacao.runs in the EXECUTOR tenant and workspace. This adapter publishes the
// definition (immutable gear per digest), guarantees the `system-clean-room` system service account in workspace and submits run for normal admission (budget,
// pool, execution policy of the executor).The main of the spec takes the delegation to the service (delegatedSubjectId, as in identity.ts run): if the service is revoked,
// the run is cancelled by the usual path. The entries do NOT go in spec.inputs (they are from other tenants): the dispatcher reads them from the closed run list
// (clean_room_run_assets) by the reader himself, in the owner session of each asset.
import { digest } from '@datacube/contracts-ts';
import type { CleanRoomExecutor } from '@datacube/catalog';
import { findMemberships, grantMembership } from '@datacube/identity';
import { publishPolicy } from '@datacube/policy';
import { contentDigest, duckdbMinMemoryBytes, findEngineByRuntimeDigest, getArtifact, listReadyPools, noParametersColumn, registerArtifact, selectRun, systemPrincipal } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { Refusal } from '@datacube/contracts-ts';

export const cleanRoomService = 'system-clean-room';
const MiB = 1024 ** 2;

/** notebook Python: code runs in its own scope with read_dataset/write_parquet; returns `main()` if it exists, except the variable `result`. `write_output(nome, linhas)` saves an output table (slice 3c); the table scheme returns in the result in `__outputs__`. */
export function pythonDefinition(content: string): string {
  const encoded = Buffer.from(content, 'utf8').toString('base64');
  const source = [
    'import base64',
    `_NOTEBOOK = base64.b64decode("${encoded}").decode("utf-8")`,
    'import re',
    '_TYPES = ((bool, "boolean"), (int, "integer"), (str, "string"), (bytes, "binary"))',
    'def _kind(values):',
    '    kinds = {label for value in values if value is not None for kind, label in _TYPES if type(value) is kind}',
    '    if len(kinds) != 1 or sum(1 for value in values if value is not None) != sum(1 for value in values if value is not None and type(value) in (bool, int, str, bytes)):',
    '        raise ValueError("tipo de coluna não suportado na saída (use texto, inteiro, booleano ou bytes, sem misturar)")',
    '    return next(iter(kinds))',
    'def clean_room_main(parameters, secrets):',
    '    scope = dict(globals())',
    '    written = {}',
    '    def write_output(name, rows):',
    '        """Grava uma tabela de saída (lista de dicionários com as mesmas chaves). Só tabela; nome minúsculo de até 40 caracteres; até 10 por run."""',
    '        if not isinstance(name, str) or not re.match(r"^[a-z][a-z0-9_]{0,39}$", name) or name in written or len(written) >= 10:',
    '            raise ValueError("nome de saída inválido ou repetido, ou mais de 10 tabelas")',
    '        rows = list(rows)',
    '        if not rows or any(not isinstance(row, dict) for row in rows) or any(list(row) != list(rows[0]) for row in rows):',
    '            raise ValueError("a saída precisa de ao menos uma linha, todas dicionários com as mesmas chaves")',
    '        columns = [{"name": key, "type": _kind([row[key] for row in rows]), "nullable": any(row[key] is None for row in rows)} for key in rows[0]]',
    '        write_parquet(name, columns, [[row[key] for key in rows[0]] for row in rows])',
    '        written[name] = {"columns": columns, "rows": len(rows)}',
    '        return len(rows)',
    '    scope["write_output"] = write_output',
    '    exec(compile(_NOTEBOOK, "notebook", "exec"), scope)',
    '    entry = scope.get("main")',
    '    value = entry() if callable(entry) else scope.get("result")',
    '    value = value if isinstance(value, dict) else {"result": value}',
    '    if written:',
    '        value = dict(value)',
    '        value["__outputs__"] = written',
    '    return value',
    '',
  ].join('\n');
  return JSON.stringify({ language: 'python', entrypoint: 'clean_room_main', source, secrets: [], outputs: [] });
}

export function sqlDefinition(content: string): string {
  const schema = { columns: [{ name: noParametersColumn, type: 'boolean', nullable: true }], schemaVersion: 'v1' };
  return JSON.stringify({ language: 'sql', dialect: 'duckdb', sql: content, datasets: [], parameters: { schema, schemaDigest: digest(schema) } });
}

const legacyPoolRule = 'clean-room-service-pool';
const poolRule = (poolId: string): string => 'clean-room-service-pool-' + poolId.slice(0, 80);

/**
 * * Ensures that the `ruleId` rule of the service over the `poolId` pool is in effect (`poolId` null = ensures that it is revoked). It checks the recorded rule even if the service link already
 * exists: absent, expired rule, from another sujeito/recurso or with operations mais/menos is republished; equal to the expected one does not generate new version.
 */
async function ensurePoolRule(s: Parameters<CleanRoomExecutor['launch']>[0], admin: { actor: ReturnType<typeof systemPrincipal>; requestId: string }, ws: string, ruleId: string, poolId: string | null, now: Date): Promise<void> {
  const row = (await s.query<{ subject_kind: string; subject_id: string; resource_kind: string; resource_id: string | null; operations: string[]; expires_at: Date | null }>(
    'SELECT subject_kind,subject_id,resource_kind,resource_id,operations,expires_at FROM fundacao.policies WHERE tenant_id=$1 AND workspace_id=$2 AND policy_id=$3 ORDER BY policy_version DESC LIMIT 1', [s.tenantId, ws, ruleId])).rows[0];
  const live = !!row && (row.expires_at === null || row.expires_at.getTime() > now.getTime());
  if (poolId === null) {
    if (live) await publishPolicy(s, admin, { policyId: ruleId, workspaceId: ws, subject: { kind: 'service', id: cleanRoomService }, resource: { kind: 'compute_pool', ...(row!.resource_id ? { id: row!.resource_id } : {}) }, operations: ['read'], expiresAt: new Date(0) });
    return;
  }
  const ok = live && row!.subject_kind === 'service' && row!.subject_id === cleanRoomService && row!.resource_kind === 'compute_pool' && row!.resource_id === poolId && [...row!.operations].sort().join() === 'execute,read';
  if (!ok) await publishPolicy(s, admin, { policyId: ruleId, workspaceId: ws, subject: { kind: 'service', id: cleanRoomService }, resource: { kind: 'compute_pool', id: poolId }, operations: ['read', 'execute'] });
}

export function createCleanRoomExecutor(runs: RunsService): CleanRoomExecutor {
  return {
    async launch(s, identity, job) {
      const p = identity.principal, ws = p.workspaceId;
      const now = runs.now();
      // Two admissions to the same workspace (different rooms) cannot create the service, pool rule or artifact at the same time.
      await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['clean-room-service\n' + s.tenantId + '\n' + ws]);
      // The clean room system service account, without groups or permissions of its own, exists once per workspace.
      const admin = { actor: systemPrincipal(s.tenantId, ws, cleanRoomService, now), requestId: job.requestId };
      if (!(await findMemberships(s, cleanRoomService, ws)).some(m => m.state === 'active' && m.subjectKind === 'service')) {
        await grantMembership(s, admin, { workspaceId: ws, subjectId: cleanRoomService, subjectKind: 'service', groups: [] });
      }
      // The old rule, for any pool of workspace, is revoked if it still exists.
      await ensurePoolRule(s, admin, ws, legacyPoolRule, null, now);
      const sql = job.language === 'sql';
      const content = sql ? sqlDefinition(job.content) : pythonDefinition(job.content);
      const dig = contentDigest(content), kind = sql ? 'query' : 'pipeline', id = 'cleanroom-' + dig.slice(7, 39);
      const ref = { tenantId: s.tenantId, workspaceId: ws, kind, id, version: '1' };
      if (!(await getArtifact(s, ws, kind, id, '1'))) {
        await registerArtifact(s, { actor: systemPrincipal(s.tenantId, ws, cleanRoomService, now), requestId: job.requestId, owner: 'clean-rooms' }, {
          content, manifest: {
            ref: { ...ref, kind: 'artifact' }, kind, semver: '1.0.0', state: 'published', digest: dig, schemaVersion: '1',
            apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' },
            dependencies: [], permissions: [], sbomDigest: dig, provenanceDigest: dig,
            signature: { keyId: 'datacube-builtin', algorithm: 'ed25519', value: 'artefato-da-plataforma-sem-assinatura' },
          },
        });
      }
      const delegated = { ...identity, principal: { ...p, delegatedSubjectId: cleanRoomService }, delegate: null };
      const runtime = { tenantId: s.tenantId, workspaceId: ws, kind: 'runtime', id: sql ? 'duckdb' : 'python-3.12', version: '1' };
      const request = {
        definition: ref, runtime, inputs: [], parameters: {},
        budget: { cpuMillis: 60_000, memoryBytes: Math.max(256 * MiB, sql ? duckdbMinMemoryBytes : 0), timeoutSeconds: 120, inputBytes: 1 * MiB, outputBytes: 1 * MiB, egressHosts: [], maxCalls: 0 },
      };
      // The pool rule of the service is only for the pool that the run uses: it tries the ready-to-be engine pools one by one; the rule of a refused pool is revoked.
      const installed = await getArtifact(s, ws, 'runtime', runtime.id, runtime.version);
      const engine = installed ? await findEngineByRuntimeDigest(s, ws, installed.manifest.digest) : null;
      const pools = engine ? (await listReadyPools(s, ws, engine.engine.ref.id, now, true)).map(p => p.pool.ref.id) : [];
      let refusal: Refusal | null = null;
      for (const poolId of pools) {
        const ruleId = poolRule(poolId);
        await ensurePoolRule(s, admin, ws, ruleId, poolId, now);
        const outcome = await runs.submit(s, delegated, request, { key: 'clean-room-' + job.runId, requestId: job.requestId, definitionOwner: 'clean-rooms', computePoolId: poolId, platformGrant: async (resource, operation) => resource.kind === ref.kind && resource.id === ref.id && operation === 'execute' });
        // The admission (submit) already repeats once when the refusal is of capacity and ordered idle pools drain (DAT-248).
        if (outcome.ok) return outcome.value.run.ref.id;
        await ensurePoolRule(s, admin, ws, ruleId, null, now);
        refusal = outcome.refusal as Refusal;
        if (![403, 404, 409].includes(outcome.refusal.status)) break;
      }
      throw refusal ?? new Refusal(404, 'not_found');
    },
    async cancel(s, identity, fundacaoRunId, requestId) {
      const row = await selectRun(s, identity.principal.workspaceId, fundacaoRunId);
      if (!row || ['succeeded', 'failed', 'canceled', 'expired', 'committing', 'cancel_requested'].includes(row.state)) return;
      const outcome = await runs.cancel(s, identity, fundacaoRunId, { expectedRevision: row.revision, reason: 'user' }, { key: 'clean-room-cancel-' + fundacaoRunId, requestId, ifMatch: row.revision });
      if (!outcome.ok && outcome.refusal.status >= 500) throw new Refusal(outcome.refusal.status, outcome.refusal.code);
    },
  };
}
