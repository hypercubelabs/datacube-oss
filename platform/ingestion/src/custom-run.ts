import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, Denied, finishIdempotent, hidden, schemaResourceId, unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { assertValid, canonical, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { CustomIngestionRequest, CustomOperation, CustomSourceDescription, CustomSourceRequest, ExecutionSpec, SnapshotRef } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { currentPolicyVersion, ensureOwnerRead } from '@datacube/policy';
import { contentDigest, selectAttempts, selectRun, terminalRunStates } from '@datacube/runs';
import type { RunsService } from '@datacube/runs';
import { FHIR_R4_PRESET, FHIR_R4_SOURCE_NAME } from './fhir-preset.ts';
import { isDicomwebPreset } from './dicomweb-preset.ts';
import { isKafkaPreset } from './kafka-preset.ts';
import { isHl7Preset } from './hl7-preset.ts';
import { customDefinition, ensureCustomDefinition } from './custom-definition.ts';
import type { CustomOutput } from './custom-definition.ts';
import { customRef } from './custom-service.ts';
import type { CustomConnectorService } from './custom-service.ts';
import { customOperationOfRun, customSecretRefs } from './custom-store.ts';
import type { CustomOperationRow, CustomWorkerConfig } from './custom-store.ts';
import { destinationFor } from './database-egress.ts';
import { isManagedOAuth, managedCredentialMissing, managedDestination, managedFailureCode, managedRuntimeConfig, managedSpecOf } from './managed-rest.ts';
import { validatedRequest } from './model.ts';
import type { IngestionContext } from './runtime.ts';

const tableNames = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 1000 &&
  value.every(name => typeof name === 'string' && name.length >= 1 && name.length <= 256 && !name.includes('\u0000')) &&
  new Set(value).size === value.length;
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const offsetValid = (offset: unknown): offset is Record<string, unknown> =>
  object(offset) && Buffer.byteLength(canonical(offset)) <= 16_384;
const operationById = async (s: TenantSession,w: string,id: string) =>
  (await s.query<CustomOperationRow>('SELECT * FROM dados.custom_operations WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3',[s.tenantId,w,id])).rows[0] ?? null;

export async function acceptCustomResult(s: TenantSession, w: string, runId: string, attemptId: string, spec: ExecutionSpec, value: unknown) {
  const row = await customOperationOfRun(s,w,runId);
  if (!row || row.definition_digest !== spec.definitionDigest) throw new Refusal(403,'forbidden');
  if (!object(value)) throw new Refusal(400,'invalid_schema');
  if (row.kind === 'list') {
    if (Object.keys(value).join() !== 'tables' || !tableNames(value.tables)) throw new Refusal(400,'invalid_schema');
  } else if (row.kind === 'describe') {
    if (!isValid('CustomSourceDescription',value) || value.name !== row.config.table) throw new Refusal(400,'invalid_schema');
  } else {
    if (Object.keys(value).sort().join() !== 'offset,rows' || !Number.isSafeInteger(value.rows) ||
        Number(value.rows) < 0 || Number(value.rows) > 100_000 || !offsetValid(value.offset)) throw new Refusal(400,'invalid_schema');
    if (row.config.description?.ingestionType === 'append' && Number(value.rows) > 0 &&
        canonical(value.offset) === canonical(row.config.offset ?? {})) throw new Refusal(409,'revision_conflict');
    if (row.config.description?.ingestionType === 'snapshot' && Object.keys(value.offset).length) throw new Refusal(400,'invalid_schema');
  }
  const run = await selectRun(s,w,runId);
  if (!run || run.state !== 'running' || !(await selectAttempts(s,w,runId)).some(attempt =>
    attempt.attempt_id === attemptId && attempt.fencing_token === run.fencing_counter && attempt.state === 'running'))
    throw new Refusal(409,'fence_stale');
  await s.query('UPDATE dados.custom_operations SET report=$4::jsonb,report_attempt_id=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND operation_id=$3',
    [s.tenantId,w,row.operation_id,JSON.stringify(value),attemptId]);
}

export function createCustomRunService(connectors: CustomConnectorService, catalog: CatalogService, runs: RunsService) {
  const { now, options } = connectors, policy = options.policy;
  async function view(s: TenantSession,w: string,row: CustomOperationRow): Promise<CustomOperation> {
    const run = await selectRun(s,w,row.run_id);
    let state: CustomOperation['state'] = 'queued', failureCode: CustomOperation['failureCode'] = null, snapshot: SnapshotRef | null = null;
    if (run && terminalRunStates.has(run.state)) {
      state = run.state === 'succeeded' ? 'succeeded' : 'failed';
      // Managed runtime closed code (exception class, no message); any other failure is execution_failed.
      failureCode = state === 'failed' ? managedFailureCode(run.failure) ?? 'execution_failed' : null;
      if (state === 'succeeded' && row.dataset_id) {
        const receipt = await catalog.receiptOfRun(s,w,row.dataset_id,row.run_id);
        if (receipt?.attemptId === row.report_attempt_id) snapshot = receipt.outputs[0] ?? null;
      }
      if (state === 'succeeded' && (!row.report || run.receipt?.attemptId !== row.report_attempt_id || row.dataset_id && !snapshot)) {
        state = 'failed';
        failureCode = 'snapshot_unconfirmed';
      }
    } else if (run && !['accepted','queued'].includes(run.state)) state = 'running';
    const report = state === 'succeeded' ? row.report : null;
    return assertValid<CustomOperation>('CustomOperation',{
      ref: customRef(s,w,'custom-ingestion',row.operation_id),
      connection: customRef(s,w,'custom-connection',row.connection_id,String(row.connection_revision)),
      kind: row.kind,state,run: customRef(s,w,'run',row.run_id),
      tables: row.kind === 'list' && tableNames(report?.tables) ? report.tables : null,
      description: row.kind === 'describe' && report ? report as unknown as CustomSourceDescription : null,
      target: row.dataset_id ? customRef(s,w,'dataset',row.dataset_id) : null,
      snapshot: state === 'succeeded' ? snapshot : null,
      rows: row.kind === 'ingest' && typeof report?.rows === 'number' ? report.rows : null,
      failureCode,createdAt: row.created_at.toISOString(),
    });
  }
  async function get(s: TenantSession,i: ResolvedIdentity,id: string,ctx: IngestionContext) {
    const w = i.principal.workspaceId,row = await operationById(s,w,id);
    if (!row || (await connectors.requireConnection(s,i,row.connection_id,ctx)) instanceof Denied ||
        !(await runs.getRun(s,i,row.run_id,ctx)).ok) return hidden();
    if (row.dataset_id && (await catalog.getAsset(s,i,row.dataset_id,ctx)) instanceof Denied) return hidden();
    return view(s,w,row);
  }
  return {
    get, view,
    /** OAuth U2M (slice 4): renews access token close to winning before the operation, in a transaction itself, for refresh (and refresh token
     * rotated by the provider) are recorded even if submission fails. Refresh refused = connection expired (422), without run. */
    async refreshOAuth(s: TenantSession,i: ResolvedIdentity,id: string,ctx: IngestionContext) {
      const connection = await connectors.requireConnection(s,i,id,ctx,'execute');
      if (connection instanceof Denied) return connection;
      const declaration = await connectors.requireConnector(s,i,connection.connector_id,ctx);
      if (declaration instanceof Denied) return declaration;
      const managed = managedSpecOf(declaration);
      if (!managed || !isManagedOAuth(managed)) return null;
      if (!options.oauth) throw new Refusal(503,'dependency_unavailable');
      const fresh = await options.oauth.refreshForRun(s,i,connection,managed,ctx);
      return fresh instanceof Denied ? fresh : null;
    },
    async submit(s: TenantSession,i: ResolvedIdentity,id: string,kind: CustomWorkerConfig['operation'],request: unknown,key: string,revision: number,ctx: IngestionContext) {
      connectors.requireEnabled();
      const connection = await connectors.requireConnection(s,i,id,ctx,'execute');
      if (connection instanceof Denied) return connection;
      if (connection.revision !== revision) throw new Refusal(409,'revision_conflict');
      const declaration = await connectors.requireConnector(s,i,connection.connector_id,ctx);
      if (declaration instanceof Denied) return declaration;
      const managed = managedSpecOf(declaration);
      if (managed) {
        // Managed rest: destination derived from the spec reassigned; without the mandatory credentials the connection is stopped (422 credential_missing), without run.
        if (canonical(connection.destination) !== canonical(managedDestination(managed,connection.options))) throw new Refusal(503,'dependency_unavailable');
        if (managedCredentialMissing(managed,Object.keys(connection.secret_options))) throw new Refusal(422,'credential_missing',[{field:'secrets',reason:'required'}]);
      } else if (connection.destination && destinationFor(options.destinations,connection.destination.host,connection.destination.port)?.tls !== connection.destination.tls)
        throw new Refusal(503,'dependency_unavailable');
      const body = kind === 'ingest' ? validatedRequest<CustomIngestionRequest>('CustomIngestionRequest',request)
        : kind === 'describe' ? validatedRequest<CustomSourceRequest>('CustomSourceRequest',request)
        : validatedRequest<Record<string,never>>('ODataTestRequest',request);
      const p = i.principal,w = p.workspaceId,operation = `custom.${kind}.submit`,hash = digest({workspaceId:w,id,revision,body});
      const prior = await beginIdempotent<CustomOperation>(s,p.subjectId,operation,key,hash);
      if (prior.replay) return get(s,i,prior.replay.ref.id,ctx);
      const source = kind === 'describe' ? body as CustomSourceRequest : kind === 'ingest' ? (body as CustomIngestionRequest).source : null;
      if (source && Object.keys(source.tableOptions).some(option=>!declaration.declaration.externalOptions.includes(option)))
        throw new Refusal(400,'invalid_schema',[{field:'tableOptions',reason:'invalid'}]);
      const config: CustomWorkerConfig = {
        ...(isKafkaPreset(declaration) ? {kafkaBroker:true as const} : {}),
        ...(isHl7Preset(declaration) ? {hl7Volume:true as const} : {}),
        ...(managed ? {managed:managedRuntimeConfig(managed,connection.options)} : {}),
        operation:kind,destination:connection.destination,options:connection.options,libraryCount:declaration.libraries.length,
        secretOptions:Object.fromEntries(Object.entries(connection.secret_options).map(([name,ref])=>[name,ref.id])),
        ...(source ? {table:source.table,tableOptions:source.tableOptions} : {}),
      };
      let output: CustomOutput | undefined, stream: string | null = null;
      if (kind === 'ingest') {
        const input = body as CustomIngestionRequest,checked = await operationById(s,w,input.discovery);
        if (!checked || checked.kind !== 'describe' || checked.connection_id !== id || checked.connection_revision !== revision ||
            checked.source_digest !== declaration.source_digest || checked.config.table !== input.source.table ||
            canonical(checked.config.tableOptions) !== canonical(input.source.tableOptions) || (await get(s,i,input.discovery,ctx)) instanceof Denied)
          throw new Refusal(404,'not_found');
        const discovery = await view(s,w,checked), description = discovery.description;
        if (discovery.state !== 'succeeded' || !description) throw new Refusal(409,'invalid_transition');
        if (!['append','snapshot'].includes(description.ingestionType))
          throw new Refusal(422,'capability_unsupported',[{field:'ingestionType',reason:'unsupported'}]);
        const append = description.ingestionType === 'append', target = input.target;
        const targetKey = digest(target);
        stream = digest({id,revision,source:input.source,target,sourceDigest:declaration.source_digest});
        await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`custom-target:${s.tenantId}:${w}:${targetKey}`]);
        const previous = (await s.query<CustomOperationRow>(
          "SELECT * FROM dados.custom_operations WHERE tenant_id=$1 AND workspace_id=$2 AND kind='ingest' AND config->>'targetKey'=$3 AND EXISTS (SELECT 1 FROM fundacao.runs r WHERE r.tenant_id=custom_operations.tenant_id AND r.workspace_id=custom_operations.workspace_id AND r.run_id=custom_operations.run_id AND r.state NOT IN ('failed','canceled','expired')) ORDER BY sequence DESC LIMIT 2",
          [s.tenantId,w,targetKey],
        )).rows;
        let previousSuccess: {row:CustomOperationRow;snapshot:SnapshotRef} | null = null;
        for (const operation of previous) {
          const status = await view(s,w,operation);
          if (status.state === 'running' || status.state === 'queued') throw new Refusal(409,'invalid_transition');
          if (!previousSuccess && status.state === 'succeeded' && status.snapshot) previousSuccess = {row:operation,snapshot:status.snapshot};
        }
        const restricted = isHl7Preset(declaration) || isDicomwebPreset(declaration) ||
          declaration.source_name === FHIR_R4_SOURCE_NAME && declaration.source_digest === contentDigest(FHIR_R4_PRESET.source);
        let dataset: string;
        if (await catalog.tableExists(s,w,target)) {
          dataset=unwrap(await catalog.tableDataset(s,i,target,append?'write':'replace_snapshot',ctx)).datasetId;
          if(restricted&&unwrap(await catalog.getAsset(s,i,dataset,ctx)).classification!=='restricted')
            throw new Refusal(422,'capability_unsupported',[{field:'target.classification',reason:'unsupported'}]);
        }
        else {
          if (!await catalog.schemaExists(s,w,target.catalog,target.schema)) throw new Refusal(404,'not_found');
          if (!(await connectors.access(s,i,'schema',schemaResourceId(target.catalog,target.schema),'create',ctx)).allow) return new Denied(403,'forbidden');
          dataset = unwrap(await catalog.createAsset(s,i,{parent:null,kind:'dataset',name:target.table,classification:restricted?'restricted':'internal'},`custom-dataset-${hash.slice(7,39)}`,ctx)).ref.id;
          await catalog.registerTable(s,w,{...target,datasetId:dataset,createdBy:p.subjectId,now:now(),ownershipActor:p,requestId:ctx.requestId});
          await ensureOwnerRead(s,{actor:p,requestId:ctx.requestId},{workspaceId:w,datasetId:dataset,subject:{kind:p.subjectKind,id:p.subjectId},columns:description.columns.map(c=>c.name)});
        }
        const head = await catalog.datasetHeadDetail(s,w,dataset);
        if (head && canonical(head.schema.columns) !== canonical(description.columns)) throw new Refusal(409,'revision_conflict');
        if ((append || restricted) && head && (!previousSuccess || previousSuccess.row.stream_key !== stream || previousSuccess.snapshot.snapshotId !== head.snapshot.snapshotId))
          throw new Refusal(409,'revision_conflict',[{field:'offset',reason:'conflict'}]);
        const offset = append && head ? previousSuccess?.row.report?.offset : {};
        if (!offsetValid(offset)) throw new Refusal(409,'revision_conflict');
        output = {dataset,schema:{columns:description.columns,schemaVersion:head?.schema.schemaVersion??'1.0'},operation:append?'append':'replace_snapshot'};
        Object.assign(config,{targetKey,dataset,description,offset});
      }
      const secrets = customSecretRefs(connection), content = customDefinition(secrets,output);
      const definition = await ensureCustomDefinition(s,p,ctx.requestId,content);
      const result = await runs.submit(s,i,{
        definition,runtime:customRef(s,w,'runtime','custom-python','2'),inputs:[],
        parameters:{config:{type:'string',value:canonical(config)},source:{type:'string',value:declaration.source}},
        budget:{cpuMillis:30_000,memoryBytes:256*1024**2,timeoutSeconds:60,inputBytes:1_048_576,outputBytes:1_048_576,egressHosts:[],maxCalls:0},
      },{key:`custom-${randomUUID()}`,requestId:ctx.requestId});
      if (!result.ok) throw result.refusal;
      const runId = result.value.run.ref.id, opId = randomUUID();
      const admitted = await selectRun(s,w,runId);
      if (!admitted) throw new Error('custom connector run is missing');
      await s.query('INSERT INTO dados.custom_operations(tenant_id,workspace_id,operation_id,connection_id,connection_revision,kind,request,config,principal,run_id,definition_digest,source_digest,dataset_id,stream_key) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14)',
        [s.tenantId,w,opId,id,revision,kind,JSON.stringify(body),JSON.stringify(config),JSON.stringify(admitted.spec.principal),runId,contentDigest(content),declaration.source_digest,output?.dataset??null,stream]);
      await record(s,{principal:p,operation,resource:{kind:'custom-ingestion',id:opId},decision:'allowed',policyVersion:await currentPolicyVersion(s,w,policy.versionKey),requestId:ctx.requestId,payload:{connection:id,run:runId}});
      const created = await view(s,w,(await customOperationOfRun(s,w,runId))!);
      await finishIdempotent(s,p.subjectId,operation,key,hash,created);
      return created;
    },
  };
}
export type CustomRunService = ReturnType<typeof createCustomRunService>;
