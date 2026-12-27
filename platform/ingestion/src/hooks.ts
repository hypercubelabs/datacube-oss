import { zerobusBatchOfRun } from './zerobus.ts';
import { isHl7Preset } from './hl7-preset.ts';
import type { CustomWorkerConfig } from './custom-store.ts';
import {customConnectionRow,customConnectorRow,customOperationOfRun} from './custom-store.ts';
import {executionIdentity} from './runtime.ts';
import {acceptCustomResult} from './custom-run.ts';
import {createODataService} from './odata-service.ts';
import {createDatabaseService} from './database-service.ts';
import {createObjectStorageService} from './object-storage-service.ts';
import {createObjectStorageBatch} from './object-storage-batch.ts';
import { createExternalVolumeFiles } from './external-volume-files.ts';
// The two tips that the dispatcher calls (workers/dispatcher/src/files.ts defines ports; this file implements them without importing the dispatcher):
//   readFiles the upload file, read from the staging with the SHA-256 checked, for its execution. It only delivers the file from an execution that the ingestion itself created
//                (executive id is saved on upload) and that's still the turn of it: single execution, even from who can execute the definition, does not read anyone's file.
//   acceptResult the validation report, checked and stored before the execution commit; in the load, the digest of what has been recorded must be what has been validated.
import type { CustomConnectorLibrary, ExecutionSpec } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import type { Database, TenantSession } from '@datacube/db';
import { IntegrityError } from '@datacube/storage';
import { parseReport, ReportRejected } from './report.ts';
import type { ImportRow } from './model.ts';
import type { IngestionContext, Runtime } from './runtime.ts';
import { storeReport } from './pipeline.ts';
import { importOfRun } from './store.ts';
import { loadConnector } from './store.ts';

/** The input file cannot be delivered: deterministic, execution fails. */
export class FileRefused extends Error {
  readonly reason: 'denied' | 'not_found' | 'too_large' | 'invalid';
  constructor(reason: FileRefused['reason']) {
    super(`Input file refused: ${reason}`);
    this.name = 'FileRefused';
    this.reason = reason;
  }
}

/** The result of the function is not acceptable (format, counts, digest): execution fails instead of repeating. */
export class ResultRejected extends Error {
  constructor() {
    super('function result refused');
    this.name = 'ResultRejected';
  }
}

/** Standardizes a Parquet (confidence code, with PyArrow, outside the sandbox) on the compact lines that the function reads. Launches FileRefused. */
export type ParquetRowsFn = (bytes: Buffer, limits: { maxRows: number; maxBytes: number }) => Promise<Buffer>;

export interface RunScope {
  tenantId: string;
  workspaceId: string;
  runId: string;
  attemptId: string;
}

export interface HookOptions {
  db: Database;
  /** Service account that appears as `subject` of the transaction. */
  subject: string;
  parquetRows?: ParquetRowsFn;
  readHl7Volume?: (session: TenantSession, identity: ResolvedIdentity, config: CustomWorkerConfig, requestId: string) => Promise<Record<string, Buffer>>;
  readCustomLibrary?: (session:TenantSession,identity:ResolvedIdentity,library:CustomConnectorLibrary,requestId:string)=>Promise<Buffer>;
}

export interface IngestionHooks {
  readFiles(scope: RunScope, spec: ExecutionSpec): Promise<Record<string, Buffer> | null>;
  acceptResult(scope: RunScope, spec: ExecutionSpec, value: unknown): Promise<void>;
}

/** The limits applied to the report that returns: the hard maximums of the contract (the configuration of the process that sent may have been another). */
const reportLimits = { maxRows: 200_000, quarantineSample: 200 };

const declaredOf = (row: ImportRow) => ({
  names: new Set(row.config.columns.map(rule => rule.column.name)),
  sensitive: new Set(row.config.columns.filter(rule => rule.sensitive === true).map(rule => rule.column.name)),
});

/** The maximum size of the standard bytes of a Parquet: the same limit as the worker's input files. */
const maxNormalizedBytes = 16 * 1024 * 1024;

export function createHooks(rt: Runtime, options: HookOptions): IngestionHooks {
  const odata=createODataService({catalog:rt.catalog,runs:rt.runs,policy:rt.policy,now:rt.now,destinations:[],enabled:false});
  const databases=createDatabaseService({catalog:rt.catalog,runs:rt.runs,policy:rt.policy,now:rt.now,destinations:[],enabled:false});
  const objectStorage=createObjectStorageService({catalog:rt.catalog,runs:rt.runs,policy:rt.policy,now:rt.now,enabled:false,...(rt.gateway?{gateway:rt.gateway}:{})});
  const batches=createObjectStorageBatch(rt,{service:objectStorage});
  // DAT-264 (CAT-26): External volume files use the same Object storage function; the result is checked before commit.
  const externalVolumes=createExternalVolumeFiles({runs:rt.runs,policy:rt.policy,now:rt.now,enabled:false,...(rt.gateway?{gateway:rt.gateway}:{})});
  return {
    async readFiles(scope, spec) {
      if (spec.principal.tenantId !== scope.tenantId || spec.principal.workspaceId !== scope.workspaceId) throw new FileRefused('denied');
      if(spec.runtime.id==='custom-python')return options.db.withTenant(scope.tenantId,async session=>{
        const row=await customOperationOfRun(session,scope.workspaceId,scope.runId);
        if(!row||row.definition_digest!==spec.definitionDigest)throw new FileRefused('denied');
        const connection=await customConnectionRow(session,scope.workspaceId,row.connection_id);
        const definition=connection?await customConnectorRow(session,scope.workspaceId,connection.connector_id):null;
        if(!definition||connection?.revision!==row.connection_revision||definition.source_digest!==row.source_digest)throw new FileRefused('denied');
        if (isHl7Preset(definition)) {
          const identity = await executionIdentity(session, spec.principal, rt.now());
          if (!identity || !options.readHl7Volume) throw new FileRefused('denied');
          return options.readHl7Volume(session, identity, row.config, 'hl7-volume-' + scope.attemptId);
        }
        if(!definition.libraries.length)return null;
        const identity=await executionIdentity(session,spec.principal,rt.now());
        const read=options.readCustomLibrary;
        if(!identity||!read)throw new FileRefused('denied');
        const files:Record<string,Buffer>={};
        let total=0;
        for(const [index,library] of definition.libraries.entries()){
          const bytes=await read(session,identity,library,'custom-library-'+scope.attemptId);
          total+=bytes.byteLength;
          if(total>768*1024)throw new FileRefused('too_large');
          files['wheel-'+index]=bytes;
        }
        return files;
      },{subject:options.subject});
      const batch = await options.db.withTenant(scope.tenantId, session => zerobusBatchOfRun(session,scope.workspaceId,scope.runId),{subject:options.subject});
      if (batch) {
        if (batch.definition_digest !== spec.definitionDigest || spec.outputs.length !== 1 ||
            spec.outputs[0]!.resource.id !== batch.dataset_id || (spec.outputs[0]!.operation ?? 'append') !== 'append')
          throw new FileRefused('denied');
        if (!rt.gateway || !batch.staged_key) throw new FileRefused('not_found');
        try {
          return {file:Buffer.from(await rt.gateway.readStaged({key:batch.staged_key,size:batch.size_bytes,sha256:batch.sha256}))};
        } catch (error) {
          if (error instanceof IntegrityError) throw new FileRefused('invalid');
          throw error;
        }
      }
      const found = await options.db.withTenant(scope.tenantId, session => importOfRun(session, scope.workspaceId, scope.runId), { subject: options.subject });
      if (!found) return null;
      const { row, role } = found;
      if (role === 'load') {
        const connector = await options.db.withTenant(scope.tenantId, session => loadConnector(session, scope.workspaceId, row.connector_id), { subject: options.subject });
        if ((spec.outputs[0]?.operation ?? 'append') !== (connector?.spec.publication ?? 'append')) throw new FileRefused('denied');
      }
      // The step must match the status of the shipment, and the spec with the recorded destination: old or tampered execution does not read the file.
      if (role === 'validate' ? row.state !== 'validating' || spec.outputs.length !== 0 : row.state !== 'publishing' || spec.outputs.length !== 1 || spec.outputs[0]!.resource.id !== (row.target_dataset_id ?? row.dataset_id)) throw new FileRefused('not_found');
      if (row.staged_key === null || !rt.gateway) throw new FileRefused('not_found');
      let bytes: Buffer;
      try {
        bytes = Buffer.from(await rt.gateway.readStaged({ key: row.staged_key, size: Number(row.file_size), sha256: row.file_sha256 }));
      } catch (error) {
        if (error instanceof IntegrityError) throw new FileRefused('invalid');
        throw error;
      }
      if (row.file_format === 'parquet') {
        if (!options.parquetRows) throw new Error('Parquet standard unconfigured');
        bytes = await options.parquetRows(bytes, { maxRows: rt.limits.maxRows, maxBytes: maxNormalizedBytes });
      }
      return { file: bytes };
    },

    async acceptResult(scope, spec, value) {
      const context: IngestionContext = { requestId: `ingest-${scope.attemptId}` };
      await options.db.withTenant(scope.tenantId, async session => {
        if(spec.runtime.id==='custom-python'){await acceptCustomResult(session,scope.workspaceId,scope.runId,scope.attemptId,spec,value);return;}
        await odata.acceptResult(session,scope.workspaceId,scope.runId,scope.attemptId,spec,value);
        await databases.acceptResult(session,scope.workspaceId,scope.runId,scope.attemptId,spec,value);
        if (await batches.acceptResult(session,scope.workspaceId,scope.runId,scope.attemptId,spec,value)) return;
        if (await objectStorage.acceptResult(session,scope.workspaceId,scope.runId,scope.attemptId,spec,value)) return;
        if (await externalVolumes.acceptResult(session,scope.workspaceId,scope.runId,scope.attemptId,spec,value)) return;
        const found = await importOfRun(session, scope.workspaceId, scope.runId);
        if (!found) return;
        if (found.role === 'load') {
          // What the load recorded is exactly what validation approved, or the execution fails before commit.
          const digest = typeof value === 'object' && value !== null ? (value as { acceptedDigest?: unknown }).acceptedDigest : undefined;
          if (digest !== found.row.accepted_digest) throw new ResultRejected();
          return;
        }
        try {
          await storeReport(rt, session, scope.workspaceId, scope.runId, row => parseReport(value, declaredOf(row), reportLimits), context);
        } catch (error) {
          if (error instanceof ReportRejected) throw new ResultRejected();
          throw error;
        }
      }, { subject: options.subject });
      void spec;
    },
  };
}
