// System tables in SQL (DAT-248, CON-12, slice 2): `system.ai.gateway_usage` is read from the register of AI Gateway (tess.invocations) itself and embedded in the text that the
// DuckDB performs as a sub-consultation of literal lines, in the EXECUTION and with whom it performs (such as the functions of the catalog). There is no dataset behind: RLS by
// tenant and workspace is worth reading, only workspace administrator or metastore admin read (the others get 403) and no prompt, answer or key passes through here.
import { Refusal } from '@datacube/contracts-ts';
import type { AiGatewayUsagePage } from '@datacube/contracts-ts';
import { isMetastoreAdmin } from '@datacube/catalog';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { findTableReferences } from './sqlnames.ts';

export const GATEWAY_USAGE_TABLE = 'system.ai.gateway_usage';
export const GATEWAY_USAGE_ROW_LIMIT = 5000;
// Endpoint table inference (SRV-06): request and reply (up to 8000 characters each, no secrets) of calls with the option connected to Edit AI Gateway.
export const INFERENCE_PAYLOAD_TABLE = 'system.ai.inference_payload';
export const INFERENCE_PAYLOAD_ROW_LIMIT = 500;
export const INFERENCE_PAYLOAD_COLUMNS = [
  { name: 'record_id', type: 'string', comment: 'Invocation id of the request' },
  { name: 'workspace_id', type: 'string', comment: 'Workspace that made the request' },
  { name: 'endpoint_name', type: 'string', comment: 'Serving endpoint that answered' },
  { name: 'model', type: 'string', comment: 'Model that produced the response' },
  { name: 'requester_id', type: 'string', comment: 'Who called' },
  { name: 'request_time', type: 'timestamp', comment: 'When the request was received' },
  { name: 'request', type: 'string', comment: 'Request messages as JSON, cut at 8000 characters, secrets redacted' },
  { name: 'response', type: 'string', comment: 'Response text, cut at 8000 characters, secrets redacted' },
  { name: 'request_truncated', type: 'boolean', comment: 'The request was cut at 8000 characters' },
  { name: 'response_truncated', type: 'boolean', comment: 'The response was cut at 8000 characters' },
  { name: 'input_tokens', type: 'long', comment: 'Input tokens reported by the provider (null when not measured)' },
  { name: 'output_tokens', type: 'long', comment: 'Output tokens reported by the provider (null when not measured)' },
  { name: 'latency_millis', type: 'long', comment: 'Provider latency of the answering attempt, in milliseconds' },
] as const;

export interface InferencePayloadRow { recordId: string; workspaceId: string; endpointName: string; model: string; requesterId: string; requestTime: string; request: string; response: string; requestTruncated: boolean; responseTruncated: boolean; inputTokens: number | null; outputTokens: number | null; latencyMillis: number }
interface InferenceDbRow { record_id: string; workspace_id: string; endpoint_id: string; model_id: string; requester_id: string; request_time: Date; request: string; response: string; request_truncated: boolean; response_truncated: boolean; input_tokens: string | null; output_tokens: string | null; latency_millis: number }

/** Workspace Inference table records, from the youngest to the oldest. */
export async function inferencePayloadPage(session: TenantSession, workspaceId: string, limit: number): Promise<{ rows: InferencePayloadRow[]; truncated: boolean }> {
  const { rows } = await session.query<InferenceDbRow>(
    `SELECT record_id, workspace_id, endpoint_id, model_id, requester_id, request_time, request, response, request_truncated, response_truncated, input_tokens, output_tokens, latency_millis
       FROM tess.inference_payload WHERE tenant_id=$1 AND workspace_id=$2 AND request_time >= now() - interval '30 days' ORDER BY request_time DESC, record_id LIMIT $3`, [session.tenantId, workspaceId, limit + 1]);
  return {
    truncated: rows.length > limit,
    rows: rows.slice(0, limit).map(r => ({ recordId: r.record_id, workspaceId: r.workspace_id, endpointName: r.endpoint_id, model: r.model_id, requesterId: r.requester_id, requestTime: r.request_time.toISOString(), request: r.request, response: r.response, requestTruncated: r.request_truncated, responseTruncated: r.response_truncated, inputTokens: r.input_tokens === null ? null : Number(r.input_tokens), outputTokens: r.output_tokens === null ? null : Number(r.output_tokens), latencyMillis: r.latency_millis })),
  };
}
export const GATEWAY_USAGE_COLUMNS = [
  { name: 'workspace_id', type: 'string', comment: 'Workspace that made the request' },
  { name: 'endpoint_name', type: 'string', comment: 'Gateway endpoint (model service) that served the request' },
  { name: 'provider', type: 'string', comment: 'Model provider' },
  { name: 'model', type: 'string', comment: 'Model' },
  { name: 'input_tokens', type: 'long', comment: 'Input tokens reported by the provider (null when not measured)' },
  { name: 'output_tokens', type: 'long', comment: 'Output tokens reported by the provider (null when not measured)' },
  { name: 'requests', type: 'long', comment: 'Requests counted by the row (always 1)' },
  { name: 'event_time', type: 'timestamp', comment: 'When the request was received' },
  { name: 'status', type: 'string', comment: 'accepted, running, succeeded, failed or canceled' },
  { name: 'requester_id', type: 'string', comment: 'Who called' },
  { name: 'cost_usd', type: 'decimal', comment: 'Cost in USD reported by the provider (null when not measured)' },
] as const;

interface Row { workspace_id: string; endpoint: string | null; provider: string | null; model: string | null; input_tokens: string | null; output_tokens: string | null; event_time: Date; status: string; requester_id: string; cost: string | null }
const num = (field: string) => `CASE WHEN jsonb_typeof(usage->'${field}')='number' THEN (usage->>'${field}')::numeric::bigint END`;
// Same cost rule of usage report: decimal in text or number; anything else is not measured.
const COST = `CASE WHEN jsonb_typeof(usage->'costUsd') IN ('number','string') AND (usage->>'costUsd') ~ '^[0-9]+([.][0-9]+)?$' THEN usage->>'costUsd' END`;
// Use tracking off on the endpoint AI Gateway (rules.gateway): the invocation loads trace.usageTracked=false and stays out of the table (the person's receipt continues).
// Columns chosen one by one: prompt_digest, answer, parameters and the rest of the line are never selected.
const USAGE_SQL = `SELECT workspace_id, model->>'id' AS endpoint, provider->>'id' AS provider, model->>'id' AS model, ${num('inputTokens')} AS input_tokens, ${num('outputTokens')} AS output_tokens,
  created_at AS event_time, state AS status, requester_id, ${COST} AS cost
  FROM tess.invocations WHERE tenant_id=$1 AND workspace_id=$2 AND routing->'trace'->>'usageTracked' IS DISTINCT FROM 'false' ORDER BY created_at DESC, invocation_id LIMIT $3`;

/** Workspace gateway lines, from the youngest to the oldest; `truncated` says there is more than the limit. */
export async function gatewayUsagePage(session: TenantSession, workspaceId: string, limit: number): Promise<AiGatewayUsagePage> {
  const { rows } = await session.query<Row>(USAGE_SQL, [session.tenantId, workspaceId, limit + 1]);
  return {
    truncated: rows.length > limit,
    items: rows.slice(0, limit).map(r => ({
      workspaceId: r.workspace_id, endpointName: r.endpoint ?? '', provider: r.provider ?? '', model: r.model ?? '',
      inputTokens: r.input_tokens === null ? null : Number(r.input_tokens), outputTokens: r.output_tokens === null ? null : Number(r.output_tokens),
      requests: 1, eventTime: r.event_time.toISOString(), status: r.status as AiGatewayUsagePage['items'][number]['status'], requesterId: r.requester_id, costUsd: r.cost,
    })),
  };
}

/**
 * * Same GET /v1/system-tables rule: human without delegation that is metastore admin, or workspace administrator (administra group) with reading of the project by policy. The decision
 * is audited by politics. Anyone who does not pass does not read anything.
 */
export async function canReadSystemTables(session: TenantSession, identity: ResolvedIdentity, policy: DecideOptions, requestId: string): Promise<boolean> {
  if (identity.delegate) return false;
  if (await isMetastoreAdmin(session, identity)) return true;
  const p = identity.principal;
  if (!p.groups.includes('admin')) return false;
  const { decision } = await decideAndAudit(session, identity, { resource: { tenantId: p.tenantId, workspaceId: p.workspaceId, kind: 'project', id: p.workspaceId, version: 'current' }, operation: 'read', purpose: p.purpose }, { requestId }, policy);
  return decision.allow && decision.rowFilterDigest === null;
}

const str = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const nullOr = (value: string | number | null, text: (v: never) => string): string => value === null ? 'NULL' : text(value as never);
const COLS = GATEWAY_USAGE_COLUMNS.map(c => c.name).join(', ');
/** Subsult lines as literal (values validated by contract; text with duplicate quotation marks). */
export function gatewayUsageSubquery(page: AiGatewayUsagePage): string {
  if (page.items.length === 0) {
    return `(SELECT CAST(NULL AS VARCHAR) AS workspace_id, CAST(NULL AS VARCHAR) AS endpoint_name, CAST(NULL AS VARCHAR) AS provider, CAST(NULL AS VARCHAR) AS model, CAST(NULL AS BIGINT) AS input_tokens, CAST(NULL AS BIGINT) AS output_tokens, CAST(NULL AS BIGINT) AS requests, CAST(NULL AS TIMESTAMPTZ) AS event_time, CAST(NULL AS VARCHAR) AS status, CAST(NULL AS VARCHAR) AS requester_id, CAST(NULL AS DECIMAL(38,10)) AS cost_usd WHERE false)`;
  }
  const rows = page.items.map(r => {
    if (r.costUsd !== null && !/^[0-9]+([.][0-9]+)?$/.test(r.costUsd)) throw new Refusal(500, 'internal_error');
    return `(${str(r.workspaceId)}, ${str(r.endpointName)}, ${str(r.provider)}, ${str(r.model)}, ${nullOr(r.inputTokens, v => String(Number(v)))}, ${nullOr(r.outputTokens, v => String(Number(v)))}, 1, TIMESTAMPTZ ${str(r.eventTime)}, ${str(r.status)}, ${str(r.requesterId)}, ${nullOr(r.costUsd, v => `CAST(${str(v)} AS DECIMAL(38,10))`)})`;
  });
  return `(SELECT * FROM (VALUES ${rows.join(', ')}) AS system_ai_gateway_usage(${COLS}))`;
}

/** Subsults with records as literal (text with duplicate quotation marks), such as the use. */
export function inferencePayloadSubquery(rows: readonly InferencePayloadRow[]): string {
  const cols = INFERENCE_PAYLOAD_COLUMNS.map(c => c.name).join(', ');
  if (rows.length === 0) {
    return `(SELECT CAST(NULL AS VARCHAR) AS record_id, CAST(NULL AS VARCHAR) AS workspace_id, CAST(NULL AS VARCHAR) AS endpoint_name, CAST(NULL AS VARCHAR) AS model, CAST(NULL AS VARCHAR) AS requester_id, CAST(NULL AS TIMESTAMPTZ) AS request_time, CAST(NULL AS VARCHAR) AS request, CAST(NULL AS VARCHAR) AS response, CAST(NULL AS BOOLEAN) AS request_truncated, CAST(NULL AS BOOLEAN) AS response_truncated, CAST(NULL AS BIGINT) AS input_tokens, CAST(NULL AS BIGINT) AS output_tokens, CAST(NULL AS BIGINT) AS latency_millis WHERE false)`;
  }
  const values = rows.map(r => `(${str(r.recordId)}, ${str(r.workspaceId)}, ${str(r.endpointName)}, ${str(r.model)}, ${str(r.requesterId)}, TIMESTAMPTZ ${str(r.requestTime)}, ${str(r.request)}, ${str(r.response)}, ${r.requestTruncated}, ${r.responseTruncated}, ${nullOr(r.inputTokens, v => String(Number(v)))}, ${nullOr(r.outputTokens, v => String(Number(v)))}, ${Number(r.latencyMillis)})`);
  return `(SELECT * FROM (VALUES ${values.join(', ')}) AS system_ai_inference_payload(${cols}))`;
}

export const isGatewayUsage = (parts: readonly string[]): boolean => parts.length === 3 && parts.join('.') === GATEWAY_USAGE_TABLE;
export const isInferencePayload = (parts: readonly string[]): boolean => parts.length === 3 && parts.join('.') === INFERENCE_PAYLOAD_TABLE;
/** Any system table that the execution solves (it is not catalog dataset). */
export const isSystemTable = (parts: readonly string[]): boolean => isGatewayUsage(parts) || isInferencePayload(parts);
/** Does the text cite the system table? (the name must come complete: catalog.schema.table). */
export const citesSystemTable = (sql: string): boolean => findTableReferences(sql).some(r => isSystemTable(r.parts));

const refusal = (status: 403 | 422, code: 'forbidden' | 'invalid_schema', message: string): Refusal => new Refusal(status, code, [], { errorClass: 'catalog', message });

/**
 * * Execution (dispatcher): Exchanges the reference for the line subconsultation. Do not admin receives 403 with message and nothing is read; without reference, the text returns as it is.
 * Read only the workspace of the main one that runs. It's gone from the limit of lines: the consultation fails with clear error, never cuts in silence.
 */
export async function expandSystemTables(sql: string, session: TenantSession, identity: ResolvedIdentity, policy: DecideOptions, requestId = 'system-tables'): Promise<string> {
  const refs = findTableReferences(sql).filter(r => isSystemTable(r.parts));
  if (refs.length === 0) return sql;
  const first = refs[0]!;
  if (!await canReadSystemTables(session, identity, policy, requestId)) throw refusal(403, 'forbidden', `PERMISSION_DENIED: ${isInferencePayload(first.parts) ? INFERENCE_PAYLOAD_TABLE : GATEWAY_USAGE_TABLE} can only be read by workspace admins and metastore admins.`);
  let usage: string | null = null;
  let inference: string | null = null;
  const subqueryOf = async (parts: readonly string[]): Promise<string> => {
    if (isInferencePayload(parts)) {
      if (inference !== null) return inference;
      const page = await inferencePayloadPage(session, identity.principal.workspaceId, INFERENCE_PAYLOAD_ROW_LIMIT);
      if (page.truncated) throw refusal(422, 'invalid_schema', `${INFERENCE_PAYLOAD_TABLE} has more than ${INFERENCE_PAYLOAD_ROW_LIMIT} rows in range; the SQL path does not return a partial table. Records older than 30 days are removed as new ones arrive.`);
      return inference = inferencePayloadSubquery(page.rows);
    }
    if (usage !== null) return usage;
    const page = await gatewayUsagePage(session, identity.principal.workspaceId, GATEWAY_USAGE_ROW_LIMIT);
    if (page.truncated) throw refusal(422, 'invalid_schema', `${GATEWAY_USAGE_TABLE} has more than ${GATEWAY_USAGE_ROW_LIMIT} rows in range; the SQL path does not return a partial table. Read it through GET /v1/system-tables/ai/gateway_usage or clear old gateway usage first.`);
    return usage = gatewayUsageSubquery(page);
  };
  let result = sql;
  for (const ref of [...refs].sort((a, b) => b.start - a.start)) result = `${result.slice(0, ref.start)}${await subqueryOf(ref.parts)}${result.slice(ref.end)}`;
  return result;
}
