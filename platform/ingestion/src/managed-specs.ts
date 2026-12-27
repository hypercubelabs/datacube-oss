// Record of declarative specs of managed connectors (DAT-248, CON area, slice 1).
// Each spec is a JSON in managed-specs/, validated when loading: the schema in the ManagedConnectorSpec contract plus rules that schema
// does not express. Invalid Spec drops the load with id and the motive (never value), so it does not reach the screen.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isValid } from '@datacube/contracts-ts';
import type { ManagedConnectorEntry, ManagedConnectorRegistry, ManagedConnectorSpec } from '@datacube/contracts-ts';
import { hostListed } from '../../ai/router/src/egress.ts';

const secretAuth = new Set(['basic', 'bearer', 'api_key', 'client_credentials', 'oauth_u2m', 'service_account_json', 'key_pair']);
/** Runtimes executed by generic runtime rest_source.py (fatia 3); oauth-rest (fatia 4) is the same runtime with token from OAuth consent. */
export const restRuntimes: ReadonlySet<string> = new Set(['rest', 'oauth-rest']);
export const isRestRuntime = (spec: Pick<ManagedConnectorSpec, 'runtime'>): boolean => restRuntimes.has(spec.runtime);
// Name indicating secret: the field needs secret:true, whatever type of auth.
const secretName = /(password|passwd|token|secret|api[_-]?key|private[_-]?key|bearer|credential)/i;

// Deep defense: the domain pointing to the machine or internal network is rejected in the spec. The actual egress barrier (DNS
// solved and fixed in public class without redirect) comes in slice 3; this list does not replace it.
const specialSuffixes = ['local', 'internal', 'lan', 'home.arpa', 'arpa', 'test', 'localhost', 'localdomain'];
const wildcardDns = ['nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'vcap.me', 'traefik.me', 'nip.direct', 'lacolhost.com', 'fuf.me', 'localhost.run'];
const numberLike = /^(0x[0-9a-f]*|[0-9]+)$/i;
const hostLabel = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** Reason for refusal of egress domain, or null if accepted. */
export function egressDomainProblem(domain: string): string | null {
  const host = domain.replace(/^\*\./, '');
  if (host !== host.toLowerCase()) return 'uppercase';
  if (/[:[\]]/.test(host)) return 'ip literal';
  const labels = host.split('.');
  if (labels.length < 2) return 'single label';
  if (labels.some(l => l === '')) return 'empty label';
  if (labels.every(l => numberLike.test(l))) return 'ip literal';
  if (numberLike.test(labels[labels.length - 1]!)) return 'numeric tld';
  if (!labels.every(l => hostLabel.test(l))) return 'invalid label';
  if (host === 'localhost' || specialSuffixes.some(x => host === x || host.endsWith('.' + x))) return 'special-use name';
  if (wildcardDns.some(x => host === x || host.endsWith('.' + x))) return 'wildcard dns service';
  return null;
}

// Published IDs also identify OAuth connections and settings already saved.
export const managedSpecFileName = (id: string) => id.replace(/^databricks-/, 'datacube-');

/** Rules beyond schema. Returns the reasons; empty = accepted spec. */
export function managedSpecProblems(spec: ManagedConnectorSpec, file?: string): string[] {
  const out: string[] = [];
  if (file !== undefined && file !== managedSpecFileName(spec.id)) out.push('id differs from the file name');
  if (spec.connector !== 'managed:' + spec.id) out.push('connector must be managed:<id>');
  const names = spec.auth.fields.map(f => f.name);
  if (new Set(names).size !== names.length) out.push('duplicate field names');
  const secrets = spec.auth.fields.filter(f => f.secret);
  if (spec.auth.kind === 'none' && secrets.length) out.push('auth none cannot declare secret fields');
  if (secretAuth.has(spec.auth.kind) && !secrets.length) out.push('auth ' + spec.auth.kind + ' needs a secret field');
  for (const f of spec.auth.fields) if (secretName.test(f.name) && !f.secret) out.push('field ' + f.name + ' looks like a secret and must be secret');
  for (const f of spec.auth.fields) if (f.pattern !== null) { try { new RegExp(f.pattern); } catch { out.push('invalid pattern in field ' + f.name); } }
  const { kind, domains } = spec.egress;
  if (kind === 'domains' ? !domains.length : domains.length) out.push('egress domains must be listed only with kind domains');
  for (const d of domains) { const why = d === '*' ? 'wildcard' : egressDomainProblem(d); if (why) out.push('egress domain must be a public named host (' + why + ')'); }
  if (spec.preset !== null && spec.runtime !== 'custom') out.push('preset requires runtime custom');
  // Unavailable (slice 8): connector that the current runtime does not perform. It is only as card with the reason: no preset, no objects, runtime custom.
  if ((spec.unavailable ?? null) !== null && (spec.runtime !== 'custom' || spec.preset !== null || spec.objects.length || !spec.unavailable!.trim())) out.push('unavailable needs runtime custom, no preset, no objects and a reason');
  if (new Set(spec.outputDomains).size !== spec.outputDomains.length) out.push('duplicate output domains');
  const objects = spec.objects.map(o => o.name);
  if (new Set(objects).size !== objects.length) out.push('duplicate object names');
  for (const o of spec.objects) {
    const { kind, param } = o.pagination;
    if ((kind === 'none' || kind === 'link') !== (param === null)) out.push('object ' + o.name + ': pagination param must match its kind');
    if (kind === 'none' && o.pagination.limitParam !== null) out.push('object ' + o.name + ': limitParam without pagination');
    if (o.ingestionType !== 'snapshot' && o.ingestionType !== 'append' && !o.primaryKeys.length) out.push('object ' + o.name + ': cdc needs primaryKeys');
    if (o.ingestionType === 'append' && o.cursorField === null) out.push('object ' + o.name + ': append needs cursorField');
    if (o.ingestionType !== 'append' && ((o.cursorParam ?? null) !== null || (o.cursorStart ?? null) !== null)) out.push('object ' + o.name + ': cursorParam only with append');
  }
  if (spec.mode === 'federation' && spec.runtime !== 'database-python') out.push('federation requires runtime database-python');
  if ((spec.runtime === 'oauth-rest') !== (spec.auth.kind === 'oauth_u2m')) out.push('runtime oauth-rest and auth oauth_u2m go together');
  if ((spec.auth.oauth ?? null) !== null && spec.auth.kind !== 'oauth_u2m') out.push('oauth settings only with auth oauth_u2m');
  if (isRestRuntime(spec)) out.push(...restProblems(spec));
  return out;
}

const restAuth = new Set(['none', 'basic', 'bearer', 'api_key', 'client_credentials', 'oauth_u2m']);
const hostOf = (url: string): string | null => { try { const u = new URL(url); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash ? u.hostname.toLowerCase() : null; } catch { return null; } };
const columnName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** Rules of the runtime rest (slice 3): generic runtime only performs what you can mount without code per connector. */
function restProblems(spec: ManagedConnectorSpec): string[] {
  const out: string[] = [];
  if (spec.egress.kind !== 'domains') out.push('rest requires egress domains');
  if (!/^[a-z0-9][a-z0-9-]{0,46}$/.test(spec.id)) out.push('rest id must be lowercase, short and without dots');
  const field = (name: string, secret: boolean) => {
    const f = spec.auth.fields.find(x => x.name === name);
    if (!f) out.push('auth ' + spec.auth.kind + ' needs field ' + name);
    else if (f.secret !== secret) out.push('field ' + name + ' must ' + (secret ? '' : 'not ') + 'be secret');
  };
  const a = spec.auth;
  if (!restAuth.has(a.kind)) out.push('auth ' + a.kind + ' is not supported by runtime rest');
  if (a.kind === 'basic') { field('username', false); field('password', true); }
  if (a.kind === 'bearer') field('token', true);
  if (a.kind === 'api_key') { field('api_key', true); if (!a.apiKeyIn || !a.apiKeyName) out.push('auth api_key needs apiKeyIn and apiKeyName'); }
  if (a.kind === 'client_credentials') { field('client_id', false); field('client_secret', true); if (!a.tokenPath) out.push('auth client_credentials needs tokenPath'); }
  // OAuth U2M (slice 4): The only field of credentials is access token (secret), recorded by consent; client id and secret are not connection fields (see
  // the app endpoint, admin only). Authorization, exchange and revocation only at https and only at hosts of egress domains of the spec.
  if (a.kind === 'oauth_u2m') {
    field('token', true);
    for (const name of ['client_id', 'client_secret', 'refresh_token', 'access_token']) if (spec.auth.fields.some(x => x.name === name)) out.push('field ' + name + ' is not allowed with auth oauth_u2m');
    const o = a.oauth ?? null;
    if (!o) out.push('auth oauth_u2m needs oauth settings');
    else {
      for (const [label, url] of [['authorizeUrl', o.authorizeUrl], ['tokenUrl', o.tokenUrl], ['revokeUrl', o.revokeUrl ?? null]] as const) {
        if (url === null) continue;
        const host = hostOf(url);
        if (host === null || !hostListed(spec.egress.domains, host)) out.push('oauth ' + label + ' must be https on a declared egress domain');
      }
      if ((o.revoke !== 'none') !== (o.revokeUrl !== null)) out.push('oauth revokeUrl must match revoke kind');
      if (o.revoke === 'basic_delete' && !(o.revokeUrl ?? '').includes('{client_id}')) out.push('oauth basic_delete needs {client_id} in revokeUrl');
      if (new Set(o.scopes).size !== o.scopes.length || o.scopes.some(x => /\s/.test(x))) out.push('oauth scopes must be unique and without spaces');
      const names = o.authorizeParams.map(x => x.name);
      if (new Set(names).size !== names.length || names.some(n => ['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method'].includes(n))) out.push('oauth authorizeParams clash with the protocol parameters');
    }
  }
  if (a.kind !== 'api_key' && (a.apiKeyIn || a.apiKeyName || a.apiKeyPrefix)) out.push('apiKey settings only with auth api_key');
  if (a.kind !== 'client_credentials' && a.tokenPath) out.push('tokenPath only with auth client_credentials');
  const base = spec.baseUrl ?? null;
  if (base === null) {
    const f = spec.auth.fields.find(x => x.name === 'base_url');
    if (f && (f.secret || !f.required)) out.push('field base_url must be required and not secret');
  } else {
    let url: URL | null = null;
    try { url = new URL(base); } catch { /* refused below */ }
    const host = url?.hostname.toLowerCase() ?? '';
    if (!url || url.protocol !== 'https:' || url.search || url.hash || !hostListed(spec.egress.domains, host) || (url.port ? Number(url.port) : 443) !== (spec.egress.port ?? 443) || !/^(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(url.pathname)) out.push('baseUrl must be https on a declared domain and port');
    if (spec.auth.fields.some(x => x.name === 'base_url')) out.push('base_url field is not allowed with a fixed baseUrl');
  }
  if (!spec.objects.length) out.push('rest needs at least one object');
  const needs = { cursor: 'nextPath', next_token: 'nextPath', page: 'pageSize', offset: 'pageSize' } as const;
  for (const o of spec.objects) {
    const label = 'object ' + o.name + ': ';
    if (o.path === null || !o.path.startsWith('/')) out.push(label + 'rest needs a path starting with /');
    const columns = o.columns ?? [];
    const names = columns.map(c => c.name);
    if (!columns.length) out.push(label + 'rest needs columns');
    if (new Set(names).size !== names.length || names.some(n => !columnName.test(n))) out.push(label + 'invalid column names');
    if (o.cursorField !== null && !names.includes(o.cursorField)) out.push(label + 'cursorField must be a column');
    if (o.primaryKeys.some(k => !names.includes(k))) out.push(label + 'primaryKeys must be columns');
    if (o.ingestionType !== 'snapshot' && o.ingestionType !== 'append') out.push(label + 'rest supports snapshot and append');
    const p = o.pagination, kind = p.kind as keyof typeof needs;
    if (kind in needs && (p[needs[kind]] ?? null) === null) out.push(label + 'pagination ' + kind + ' needs ' + needs[kind]);
    if ((p.kind === 'none' || p.kind === 'link') && (p.pageSize ?? null) !== null && p.limitParam === null) out.push(label + 'pageSize needs limitParam');
    if ((p.kind === 'page' || p.kind === 'offset') && (p.nextPath ?? null) !== null) out.push(label + 'nextPath only with cursor, next_token or link');
    const query = (o.query ?? []).map(q => q.name);
    if (new Set(query).size !== query.length || query.some(q => q === p.param || q === p.limitParam || q === (o.cursorParam ?? null))) out.push(label + 'query names clash');
  }
  return out;
}

/** Validates and orders by id. Launches with id and motives (no values). */
export function parseManagedSpecs(inputs: readonly { file?: string; value: unknown }[]): ManagedConnectorSpec[] {
  const specs: ManagedConnectorSpec[] = [];
  for (const { file, value } of inputs) {
    const label = file ?? (typeof (value as { id?: unknown })?.id === 'string' ? (value as { id: string }).id : '?');
    if (!isValid('ManagedConnectorSpec', value)) throw new Error('managed connector spec ' + label + ' does not match the contract');
    const spec = value as ManagedConnectorSpec;
    const problems = managedSpecProblems(spec, file);
    if (problems.length) throw new Error('managed connector spec ' + label + ': ' + problems.join('; '));
    specs.push(spec);
  }
  const ids = specs.map(s => s.id);
  if (new Set(ids).size !== ids.length) throw new Error('managed connector specs: duplicate id');
  return specs.sort((a, b) => a.id.localeCompare(b.id));
}

const directory = new URL('./managed-specs/', import.meta.url);
let loaded: ManagedConnectorSpec[] | null = null;
/** Repository specs, validated once. */
export function managedSpecs(): readonly ManagedConnectorSpec[] {
  loaded ??= parseManagedSpecs(readdirSync(fileURLToPath(directory)).filter(f => f.endsWith('.json')).sort()
    .map(f => ({ file: f.slice(0, -5), value: JSON.parse(readFileSync(new URL(f, directory), 'utf8')) })));
  return loaded;
}

/** List for the screen: with the module off each item comes enabled=false and reason=module_disabled. No secret value. */
export function managedRegistry(enabled: boolean, specs: readonly ManagedConnectorSpec[] = managedSpecs()): ManagedConnectorRegistry {
  // runtime_unavailable (slice 8): the spec exists, but runtime does not execute it; the reason comes from the spec itself and goes with the module whether connected or not.
  const items: ManagedConnectorEntry[] = specs.map(spec => (spec.unavailable ?? null) !== null ? { spec, enabled: false, reason: 'runtime_unavailable' } : { spec, enabled, reason: enabled ? null : 'module_disabled' });
  return { enabled, items };
}
