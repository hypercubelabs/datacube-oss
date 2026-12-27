// Query model saves (SavedQuery) and the executable body that it publishes as `query` artifact (DAT-39).
import type { TenantSession } from '@datacube/db';
import type { MetricDependency } from './metric-guard.ts';
import { assertValid, isValid, Refusal } from '@datacube/contracts-ts';
import type { ArtifactManifest, InputContract, ParameterValues, ResourceRef, SavedQuery, SavedQueryRequest } from '@datacube/contracts-ts';
import { contentDigest, noParametersColumn, parameterValueMatches, parametersContractIsValid } from '@datacube/runs';
import { digest } from '@datacube/contracts-ts';

/** SQL dialect that the engine runs (the `duckdb` adapter). */
export const queryDialect = 'duckdb';
/** Reserved prefix of internal queries (catalog sample): only the server saves them; they have not seen Workspace file nor appear on lists, Recents or search. */
export const internalQueryPrefix = 'sample-';
/** Consultations derived from private conversations: nor wide read of query shares Tess history. */
export const privateTessQueryPrefix = `${internalQueryPrefix}tess-`;
export const privateGatewayQueryPrefix = `${internalQueryPrefix}gateway-`;
export const privateHostedQueryPrefix = `${internalQueryPrefix}app-`;
/** SQL Editor Excerpt (Run selected, Run all states): one per person, query, version and snippet; only the one who rotated it executes it again. */
export const editorStatementPrefix = `${internalQueryPrefix}editor-`;
export const metricDraftQueryPrefix = `${internalQueryPrefix}metric-preview-`;
export const isPrivateQuery = (id:string):boolean => id.startsWith(privateTessQueryPrefix) || id.startsWith(privateGatewayQueryPrefix) || id.startsWith(privateHostedQueryPrefix) || id.startsWith(editorStatementPrefix) || id.startsWith(metricDraftQueryPrefix);
export const isInternalQuery = (queryId: string): boolean => queryId.startsWith(internalQueryPrefix);
/** SQL of the own alert (rev. setting and preview): internal as the others, but their executions appear in Query History, as in the reference. */
export const alertQueryPrefix = `${internalQueryPrefix}alert-`;
/** Refer to the Sample Catalog Date tab (one per table and person; the middle part is the workspace, dataset and person digest). Reading the sample is not lineage. */
export const tableSampleQueryId = (digestHex: string): string => `${internalQueryPrefix}${digestHex.slice(0, 32)}-r3`;
export const isTableSampleQuery = (queryId: string): boolean => /^sample-[0-9a-f]{32}-r[0-9]+$/.test(queryId);
export const maxSqlChars = 100_000;

export interface QueryRow {
  query_id: string;
  version_no: number;
  sql_text: string;
  sql_context?: SavedQuery['context'] | null;
  dialect: string;
  parameters: InputContract;
  parameter_defaults: ParameterValues | null;
  parameter_labels?: Record<string,string>;
  visualizations?: SavedQuery['visualizations'];
  datasets: ResourceRef[];
  state: SavedQuery['state'];
  artifact_digest: string;
  created_by: string;
  created_at: Date;
  /** SQL Editor (SQL-04) Excerpt: Saved query and version from where it came out; null in others. */
  origin_query_id?: string | null;
  origin_version_no?: number | null;
}

/** Current of each workspace query, latest first; the position is (creation of current version, id). */
export async function listCurrentQueries(session: TenantSession, workspaceId: string, after: { createdAt: Date; id: string } | null, size: number): Promise<QueryRow[]> {
  const { rows } = await session.query<QueryRow>(
    `SELECT ${queryColumns} FROM (SELECT DISTINCT ON (query_id) ${queryColumns} FROM transformacao.queries WHERE tenant_id = $1 AND workspace_id = $2 AND left(query_id, ${internalQueryPrefix.length}) <> '${internalQueryPrefix}' ORDER BY query_id, version_no DESC) current
      WHERE ($3::timestamptz IS NULL OR (created_at, query_id) < ($3, $4)) ORDER BY created_at DESC, query_id DESC LIMIT $5`,
    [session.tenantId, workspaceId, after?.createdAt ?? null, after?.id ?? null, size]);
  return rows;
}

export const queryColumns = 'query_id, version_no, sql_text, dialect, parameters, parameter_defaults, parameter_labels, visualizations, datasets, state, artifact_digest, created_by, created_at, origin_query_id, origin_version_no, sql_context';

/** A version of the query (current if `versionNo` does not come). */
export async function loadQuery(session: TenantSession, workspaceId: string, queryId: string, versionNo?: number): Promise<QueryRow | null> {
  const { rows } = await session.query<QueryRow>(
    `SELECT ${queryColumns} FROM transformacao.queries WHERE tenant_id = $1 AND workspace_id = $2 AND query_id = $3 ${versionNo === undefined ? '' : 'AND version_no = $4'} ORDER BY version_no DESC LIMIT 1`,
    versionNo === undefined ? [session.tenantId, workspaceId, queryId] : [session.tenantId, workspaceId, queryId, versionNo],
  );
  return rows[0] ?? null;
}

export const queryRef = (tenantId: string, workspaceId: string, queryId: string, versionNo: number | 'current'): ResourceRef => ({ tenantId, workspaceId, kind: 'query', id: queryId, version: String(versionNo) });
export const datasetRefOf = (tenantId: string, workspaceId: string, id: string): ResourceRef => ({ tenantId, workspaceId, kind: 'dataset', id, version: 'current' });

export function toSavedQuery(tenantId: string, workspaceId: string, row: QueryRow): SavedQuery {
  return assertValid<SavedQuery>('SavedQuery', {
    ref: queryRef(tenantId, workspaceId, row.query_id, row.version_no),
    sql: row.sql_text,
    ...(row.sql_context ? {context: row.sql_context} : {}),
    dialect: row.dialect,
    parameters: row.parameters,
    ...(row.parameter_defaults && Object.keys(row.parameter_defaults).length ? { parameterDefaults: row.parameter_defaults } : {}),
    ...(row.parameter_labels&&Object.keys(row.parameter_labels).length?{parameterLabels:row.parameter_labels}:{}),
    ...(row.visualizations?.length?{visualizations:row.visualizations}:{}),
    datasets: row.datasets,
    revision: row.version_no,
    state: row.state,
    lastEditedBy: row.created_by,
    lastEditedAt: row.created_at.toISOString(),
  });
}

/** Contract version label (`"3"`) -> number; null if not a version number. */
export function parseVersion(label: string): number | null {
  return /^[1-9][0-9]{0,9}$/.test(label) && Number(label) <= 2_147_483_647 ? Number(label) : null;
}

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);

/** Contract of parameters without parameters: InputContract requires a column, so it is declared and never connected. */
export function noParameters(): InputContract {
  const schema = { columns: [{ name: noParametersColumn, type: 'boolean' as const, nullable: true }], schemaVersion: 'v1' };
  return { schema, schemaDigest: digest(schema) };
}

export interface NormalizedQuery {
  queryId: string;
  /** Text as the person wrote (with table names): it is what is saved and what the reading returns. */
  sql: string;
  /** Editor context (catalogue and default scheme) to solve tables by name. */
  context: { catalog?: string; schema?: string };
  /** Text that the engine executes: names exchanged by the internal identifier of the dataset. It only exists after resolution (the body of the artifact uses this). */
  execSql?: string;
  parameters: InputContract;
  parameterDefaults: ParameterValues;
  parameterLabels?: Record<string,string>;
  visualizations?: SavedQuery['visualizations'];
  datasets: ResourceRef[];
  /** Semantic dependencies of the compiled definition, also conferred by run. */
  metricDependencies?: MetricDependency[];
}

/** References can point to the shared catalogue; the service revalidates each address. Tenant and Main do not change. */
export function normalizeRequest(request: unknown, tenantId: string, workspaceId: string): NormalizedQuery {
  if (!isValid('SavedQueryRequest', request)) throw invalid('body');
  const body = request as SavedQueryRequest;
  if (body.dialect !== queryDialect) throw new Refusal(422, 'capability_unsupported', [{ field: 'body.dialect', reason: 'unsupported' }]);
  // Empty SQL is the new query, which is already born saved (as in reference); perform continues requiring SQL (run).
  if (body.sql.length > maxSqlChars || body.sql.includes('\u0000')) throw invalid('body.sql');
  const parameters = body.parameters ?? noParameters();
  if (!parametersContractIsValid(parameters)) throw invalid('body.parameters');
  const parameterDefaults = body.parameterDefaults ?? {};
  if (!validDefaults(parameters, parameterDefaults)) throw invalid('body.parameterDefaults');
  const parameterLabels=body.parameterLabels??{};if(Object.keys(parameterLabels).some(name=>!parameters.schema.columns.some(c=>c.name===name)))throw invalid('body.parameterLabels');
  const visualizations=body.visualizations??[];if(new Set(visualizations.map(v=>v.id)).size!==visualizations.length)throw invalid('body.visualizations');
  const ids = new Set<string>();
  const datasets: ResourceRef[] = [];
  for (const dataset of (body.datasets ?? [])) {
    if (dataset.kind !== 'dataset' || dataset.tenantId !== tenantId || ids.has(dataset.id)) throw invalid('body.datasets');
    ids.add(dataset.id);
    datasets.push(datasetRefOf(tenantId, dataset.workspaceId, dataset.id));
  }
  for (const [name, value] of Object.entries(body.context ?? {})) if (!/^[a-z0-9][a-z0-9_]{0,62}$/.test(value as string)) throw invalid(`body.context.${name}`);
  return { queryId: body.queryId, sql: body.sql, context: { ...(body.context ?? {}) }, parameters, parameterDefaults, parameterLabels, visualizations, datasets };
}

/** Defaults are the same typed values accepted by a run; they may cover only declared parameters. */
export function validDefaults(contract: InputContract, values: ParameterValues): boolean {
  const columns = contract.schema.columns;
  if (columns.length === 1 && columns[0]!.name === noParametersColumn) return Object.keys(values).length === 0;
  const declared = new Map(columns.map(column => [column.name, column]));
  return Object.entries(values).every(([name, value]) => {
    const column = declared.get(name);
    return column !== undefined && parameterValueMatches(column, value);
  });
}

/** Executable body of the `query` artifact: what the `duckdb` profile of the execution record reads (strict keys). */
export function artifactContent(query: NormalizedQuery): string {
  return JSON.stringify({ language: 'sql', dialect: queryDialect, sql: query.execSql ?? query.sql, datasets: query.datasets.map(dataset => dataset.id), datasetRefs:query.datasets,parameters: query.parameters, ...(Object.keys(query.parameterDefaults).length ? { parameterDefaults: query.parameterDefaults } : {}), ...(query.metricDependencies?.length ? { metricDependencies: query.metricDependencies } : {}) });
}

/**
 * * Manifesto of the published artifact. Digest is that of the body (which runs is what was published). User query is not signed: the signature chain is of another task
 * and the record does not verify it; the mandatory fields of the contract carry the body digest (sbon and provenance) and a signature without cryptographic value.
 */
export function artifactManifest(ref: ResourceRef, versionNo: number, content: string, dependencies: ArtifactManifest['dependencies'] = []): { manifest: ArtifactManifest; digest: string } {
  const contentHash = contentDigest(content);
  return {
    digest: contentHash,
    manifest: {
      ref: { ...ref, kind: 'artifact' }, kind: 'query', semver: `${versionNo}.0.0`, state: 'published', digest: contentHash, schemaVersion: '1',
      apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies, permissions: [],
      sbomDigest: contentHash, provenanceDigest: contentHash, signature: { keyId: 'datacube-sem-assinatura', algorithm: 'ed25519', value: 'consulta-de-usuario-sem-assinatura' },
    },
  };
}
