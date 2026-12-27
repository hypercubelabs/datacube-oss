// Publish query results at run commit (DAT-39). The dispatcher attaches the DuckDB result in process.
// Validate it and ask Catalog to write dados.results in the transaction that marks the run succeeded.
// A run cannot succeed without its result. Delegate other engines to the base publisher.
// Verify that the commit belongs to this run with no publication and that the spec declares no output table.
// Check the compact result's column types, text, boolean and null values and validatedOutputDigest.
// Catalog rechecks input access using the ExecutionSpec principal and policy version.
import { Refusal, digest } from '@datacube/contracts-ts';
import type { LogicalColumn, LogicalSchema, ResourceRef, TypedValue } from '@datacube/contracts-ts';
import type { CatalogService } from '@datacube/catalog';
import { Denied } from '@datacube/catalog';
import { executionIdentity, getArtifactByDigest, parseSqlQuery } from '@datacube/runs';
import type { CommitPublisher } from '@datacube/runs';
import { queryDialect } from './model.ts';
import { activateCacheCandidate, candidateEnvelopeStillCurrent } from './cache.ts';
import { validateMetricDependencies } from './metric-guard.ts';
import type { DecideOptions } from '@datacube/policy';

/** What the worker returns: columns and lines in compact form. */
export interface CompactResult {
  columns: Array<Pick<LogicalColumn, 'name' | 'type' | 'nullable' | 'precision' | 'scale' | 'timezone'>>;
  rows: Array<Array<string | boolean | null>>;
}

export const maxResultColumns = 1000;
const kinds = new Set(['string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp', 'binary']);
const schemaMismatch = (): Refusal => new Refusal(422, 'invalid_schema', [{ field: 'run.outputs', reason: 'invalid' }]);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Compact result -> logical schema and typed lines of the contract. Any form divergence is refusal (the result is from the engine, but the engine is a sandbox). */
export function expandResult(value: unknown): { schema: LogicalSchema; rows: TypedValue[][] } {
  if (!isRecord(value) || Object.keys(value).sort().join() !== 'columns,rows' || !Array.isArray(value.columns) || !Array.isArray(value.rows)) throw schemaMismatch();
  if (value.columns.length < 1 || value.columns.length > maxResultColumns) throw schemaMismatch();
  const columns: LogicalColumn[] = value.columns.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.type !== 'string' || !kinds.has(entry.type)) throw schemaMismatch();
    const { name, type, nullable, precision, scale, timezone, ...rest } = entry as Record<string, unknown>;
    if (Object.keys(rest).length > 0) throw schemaMismatch();
    return { name, type, nullable, ...(precision !== undefined ? { precision } : {}), ...(scale !== undefined ? { scale } : {}), ...(timezone !== undefined ? { timezone } : {}) } as LogicalColumn;
  });
  const rows: TypedValue[][] = value.rows.map((row: unknown) => {
    if (!Array.isArray(row) || row.length !== columns.length) throw schemaMismatch();
    return row.map((cell: unknown, index): TypedValue => {
      const column = columns[index]!;
      if (cell === null) return { type: 'null', value: null };
      if (column.type === 'boolean') {
        if (typeof cell !== 'boolean') throw schemaMismatch();
        return { type: 'boolean', value: cell };
      }
      if (typeof cell !== 'string') throw schemaMismatch();
      switch (column.type) {
        case 'string': return { type: 'string', value: cell };
        case 'integer': return { type: 'integer', value: cell };
        case 'decimal': return { type: 'decimal', value: cell };
        case 'double': return { type: 'double', value: cell };
        case 'date': return { type: 'date', value: cell };
        case 'timestamp': return { type: 'timestamp', value: cell, timezone: column.timezone ?? 'UTC' };
        case 'binary': return { type: 'binary', encoding: 'base64', value: cell };
        default: throw schemaMismatch();
      }
    });
  });
  // Each cell is a valid TypedValue and column type (date and instant that PostgreSQL converts) is checked by the catalog when recording.
  return { schema: { columns, schemaVersion: 'v1' }, rows };
}

export interface QueryResultPublisherOptions {
  /** Logical catalogue: result owner (`storeDerivedResult`). */
  catalog: Pick<CatalogService, 'storeDerivedResult' | 'datasetAccess'>;
  /** Current policy: the commit again authorizes semantic dependencies. */
  policy: DecideOptions;
  /** How long the result is readable in seconds. Standard 3600. */
  ttlSeconds?: number;
}

export function createQueryResultPublisher(base: CommitPublisher, options: QueryResultPublisherOptions): CommitPublisher {
  return {
    ...base,
    async publish(session, input) {
      const { run, commit, attachment } = input;
      // The base publisher validates the commit "without publication" (the commit dataset is the run itself, without basis) and returns the blank receipt.
      const published = await base.publish(session, input);
      if (run.spec.engineCapability !== queryDialect) return published;
      if (run.spec.outputs.length > 0) throw schemaMismatch();
      if (attachment === undefined || digest(attachment) !== commit.validatedOutputDigest) throw new Refusal(403, 'forbidden', [{ field: 'staging', reason: 'denied' }]);
      const { schema, rows } = expandResult(attachment);
      const runRef: ResourceRef = { tenantId: session.tenantId, workspaceId: run.workspace_id, kind: 'run', id: run.run_id, version: '1' };
      // With delegated service (Tess) is worth the intersection of the policy, as in admission; delegate that no longer solves = refused commit (closed failure).
      const identity = await executionIdentity(session, run.spec.principal);
      if (identity === null) throw new Refusal(403, 'policy_revoked', [{ field: 'run.outputs', reason: 'denied' }]);
      // Only cache candidates win additional envelope revalidation. If a membership,
      // group, mask/filter or snapshot has changed since admission, the
      // entire commit closed failure and leaves no result under old authorization.
      if (!await candidateEnvelopeStillCurrent(options.catalog, session, identity, run.workspace_id, run.run_id, run.spec, { requestId: input.requestId })) {
        throw new Refusal(403, 'policy_revoked', [{ field: 'run.outputs', reason: 'denied' }]);
      }
      const artifact = await getArtifactByDigest(session, run.workspace_id, run.spec.definitionDigest);
      const query = artifact?.kind === 'query' ? parseSqlQuery(artifact.content) : null;
      if (query?.metricDependencies?.length && !await validateMetricDependencies(session, identity, query.metricDependencies, options.policy, { requestId: input.requestId })) {
        // No result is published that is already unreadable for the executable. It does
        // not contain id/nome of the metric to not reveal the revoked resource.
        throw new Refusal(404, 'not_found');
      }
      let stored;
      try {
        stored = await options.catalog.storeDerivedResult(session, identity, {
          resultId: run.run_id, run: runRef, sources: run.spec.inputs, schema, rows, policyVersion: run.spec.policyVersion, ttlSeconds: options.ttlSeconds ?? 3600,
        }, { requestId: input.requestId });
      } catch (error) {
        // Value that the catalog does not record (text with NUL, nonexistent date...) is a result outside the contract form: user error, not commit.
        if (error instanceof Refusal && error.status === 400) throw schemaMismatch();
        throw error;
      }
      if (stored instanceof Denied) throw stored.refusal;
      // Only now can the candidate appear: there is no copy of row_data in the
      // cache table and a refused commit never creates hit. The result is due.
      await activateCacheCandidate(session, run.workspace_id, run.run_id, commit.validatedOutputDigest,
        Buffer.byteLength(JSON.stringify(rows)), stored.expiresAt, input.now);
      return { outputs: [], outputChecksums: [commit.validatedOutputDigest] };
    },
  };
}
