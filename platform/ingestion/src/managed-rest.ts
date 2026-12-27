// Runtime rest managed connector (DAT-248, slice 3): spec turns (1) an internal definition of Custom Connector, once registered by
// workspace with generic source connectors/managed/rest_source.py and spec fields as parameters (never required secret in definition:
// the connection exists stopped until the credential); (2) the destination of the connection, derived from spec and never chosen by the person (only https,
// only declared domain, port 443 unless declaration); (3) the runtime configuration, placed in the run config and rechecked by the gateway on admission.
import type { CustomConnectorRequest, CustomOperation, ManagedConnectorObject, ManagedConnectorSpec, Problem } from '@datacube/contracts-ts';
import { Refusal } from '@datacube/contracts-ts';
import { contentDigest } from '@datacube/runs';
import { managedRestSource } from './generated/managed-rest-source.ts';
import { managedHostAllowed } from './managed-egress.ts';
import { isRestRuntime, managedSpecs } from './managed-specs.ts';

export const MANAGED_SOURCE_PREFIX = 'datacube_managed_';
export const MANAGED_BASE_URL_FIELD = 'base_url';
export const managedSourceName = (id: string) => MANAGED_SOURCE_PREFIX + id.toLowerCase().replace(/[^a-z0-9]/g, '_');
export const managedRestDigest = contentDigest(managedRestSource);

/** Internal definition registered in workspace (buildin): spec parameters; secret field is never required in the definition. */
export function managedRestPreset(spec: ManagedConnectorSpec): CustomConnectorRequest {
  const fields = spec.auth.fields.map(f => `    - {name: ${f.name}, type: string, required: ${f.required && !f.secret}, secret: ${f.secret}}`);
  if ((spec.baseUrl ?? null) === null && !spec.auth.fields.some(f => f.name === MANAGED_BASE_URL_FIELD)) fields.push(`    - {name: ${MANAGED_BASE_URL_FIELD}, type: string, required: true}`);
  return { sourceName: managedSourceName(spec.id), displayName: spec.title, source: managedRestSource, connectionSpec: ['connection:', '  parameters:', ...fields].join('\n') };
}

export const isManagedRest = (definition: { source_name: string; source_digest: string }) =>
  definition.source_name.startsWith(MANAGED_SOURCE_PREFIX) && definition.source_digest === managedRestDigest;

/** The spec of runtime rest behind a definition, or null if the definition is not managed (or the source is not that of this version). */
export function managedSpecOf(definition: { source_name: string; source_digest: string }, specs: readonly ManagedConnectorSpec[] = managedSpecs()): ManagedConnectorSpec | null {
  if (!isManagedRest(definition)) return null;
  return specs.find(s => isRestRuntime(s) && managedSourceName(s.id) === definition.source_name) ?? null;
}

export interface ManagedBase { host: string; port: number; basePath: string }
const basePathPattern = /^(?:\/[A-Za-z0-9._~-]+)*$/;
const invalidBase = (reason: 'invalid' | 'required' = 'invalid') => new Refusal(400, 'invalid_schema', [{ field: MANAGED_BASE_URL_FIELD, reason }]);

/** API base: Spec or connection (base_url) always https, without credencial/consulta/fragmento, host in spec domains, spec port (443). */
export function managedBase(spec: ManagedConnectorSpec, values: Record<string, string>): ManagedBase {
  const fixed = spec.baseUrl ?? null;
  const raw = fixed ?? values[MANAGED_BASE_URL_FIELD];
  if (raw === undefined || raw === '') throw invalidBase('required');
  let url: URL;
  try { url = new URL(raw); } catch { throw invalidBase(); }
  const expected = spec.egress.port ?? 443;
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || /[%\\]|\.\./.test(raw) || !basePathPattern.test(url.pathname.replace(/\/+$/, ''))) throw invalidBase();
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = url.port ? Number(url.port) : 443;
  if (port !== expected || !/^[a-z0-9][a-z0-9.-]{0,252}$/.test(host) || !managedHostAllowed(spec.egress.domains, host)) throw invalidBase();
  return { host, port, basePath: url.pathname.replace(/\/+$/, '') };
}

export const managedDestination = (spec: ManagedConnectorSpec, values: Record<string, string>) => {
  const base = managedBase(spec, values);
  return { host: base.host, port: base.port, tls: true as const };
};

export interface ManagedRuntimeObject {
  name: string; path: string; method: 'GET' | 'POST';
  pagination: { kind: string; param: string | null; limitParam: string | null; nextPath: string | null; pageSize: number | null };
  cursorField: string | null; cursorParam: string | null; cursorStart: string | null; ingestionType: string; primaryKeys: string[];
  itemsPath: string | null; query: { name: string; value: string }[];
  columns: { name: string; type: string; nullable: boolean; path: string | null }[];
}
export interface ManagedRuntimeConfig {
  auth: { kind: string; apiKeyIn: 'header' | 'query' | null; apiKeyName: string | null; apiKeyPrefix: string | null; tokenPath: string | null };
  host: string; port: number; basePath: string; headers: { name: string; value: string }[]; objects: ManagedRuntimeObject[]; limits: Record<string, never>;
}

const runtimeObject = (o: ManagedConnectorObject): ManagedRuntimeObject => ({
  name: o.name, path: o.path ?? '/', method: o.method,
  pagination: { kind: o.pagination.kind, param: o.pagination.param, limitParam: o.pagination.limitParam, nextPath: o.pagination.nextPath ?? null, pageSize: o.pagination.pageSize ?? null },
  cursorField: o.cursorField, cursorParam: o.cursorParam ?? null, cursorStart: o.cursorStart ?? null, ingestionType: o.ingestionType, primaryKeys: [...o.primaryKeys],
  itemsPath: o.itemsPath ?? null, query: (o.query ?? []).map(q => ({ name: q.name, value: q.value })),
  columns: (o.columns ?? []).map(c => ({ name: c.name, type: c.type, nullable: c.nullable, path: c.path })),
});

/** OAuth U2M (slice 4): the connection only has the `token` field (secret). Without consent it lacks and the connection is stopped (422 credential_missing). */
export const isManagedOAuth = (spec: Pick<ManagedConnectorSpec, 'auth'>): boolean => spec.auth.kind === 'oauth_u2m';
export const MANAGED_OAUTH_TOKEN_FIELD = 'token';

/** What the runtime receives (options.__managed): only the spec and the base; no credential value. The token of the OAuth reaches the runtime as the common bearer. */
export function managedRuntimeConfig(spec: ManagedConnectorSpec, values: Record<string, string>): ManagedRuntimeConfig {
  const base = managedBase(spec, values);
  return {
    auth: { kind: isManagedOAuth(spec) ? 'bearer' : spec.auth.kind, apiKeyIn: spec.auth.apiKeyIn ?? null, apiKeyName: spec.auth.apiKeyName ?? null, apiKeyPrefix: spec.auth.apiKeyPrefix ?? null, tokenPath: spec.auth.tokenPath ?? null },
    host: base.host, port: base.port, basePath: base.basePath, headers: (spec.headers ?? []).map(h => ({ name: h.name, value: h.value })),
    objects: spec.objects.map(runtimeObject), limits: {},
  };
}

/** Is there any mandatory secret from spec? The connection is stopped; the operation responds 422 credential_missing. */
export function managedCredentialMissing(spec: ManagedConnectorSpec, secretNames: readonly string[]): boolean {
  return spec.auth.fields.some(f => f.secret && f.required && !secretNames.includes(f.name));
}

/** Except for runtime class (worker returns only her name) → Closed code of operation. */
export const managedFailureCodes: Record<string, NonNullable<CustomOperation['failureCode']>> = {
  CredentialRejected: 'credential_rejected', EgressDenied: 'egress_denied', ProviderUnreachable: 'provider_unreachable', ObjectUnavailable: 'object_unavailable',
  ResponseInvalid: 'response_invalid', LimitExceeded: 'limit_exceeded', RateLimited: 'rate_limited', RedirectDenied: 'redirect_denied',
};
export function managedFailureCode(failure: Problem | null | undefined): NonNullable<CustomOperation['failureCode']> | null {
  const name = /^The function raised ([A-Za-z]+)\.$/.exec(failure?.message ?? '')?.[1];
  return name !== undefined && Object.hasOwn(managedFailureCodes, name) ? managedFailureCodes[name]! : null;
}
