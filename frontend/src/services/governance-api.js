// Governance of the Catalog through the real API (DAT-102): governed tags, tag automations, ABAC policies, functions.
// Contract: contracts/v1/openapi.json Every request and response shape lives here, so a server change is a one-file fix.
//   /v1/governed-tags[/:id]        /v1/tag-automations[/:id][/run]     /v1/tag-automations:dry-run     /v1/policies[/:id]  /v1/policies:preview-sql
//   /v1/functions[/{c}/{s}/{f}]    /v1/permissions/governed_tag/:id    /v1/permissions/governed_tags
import {request, change, segment} from '../real/api.js';
import {phrase, intlLocale, agoText} from '../core/i18n.js';

export const SYSTEM_TAG = /^(system|class|ai)\./;
export const KEY_ERROR = 'Tag key cannot include . = < > % & ? \\ or leading/trailing spaces';
const FORBIDDEN_KEY = /[.=<>%&?\\*/]/, CONTROL = /[\u0000-\u001f\u007f]/;
// Validation of a tag key, as typed. Returns the sentence of the reference screen, or '' when the key is valid.
export function keyProblem(key) {
  const text = String(key ?? '');
  if (!text) return '';
  if (text !== text.trim() || FORBIDDEN_KEY.test(text) || CONTROL.test(text)) return KEY_ERROR;
  if (text.length > 256) return phrase('Tag key has at most 256 characters.');
  return '';
}
export const TAG_LIMITS = Object.freeze({values: 500, valueLength: 256, description: 4096});

const dateText = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(intlLocale(), {dateStyle: 'medium', timeStyle: 'short'}) : '—';
export const when = dateText;
// "15 hours ago": relative time of the Details block.
export function ago(value) {
  const t = Date.parse(value); if (!Number.isFinite(t)) return '—';
  const s = Math.max(0, (Date.now() - t) / 1000), unit = agoText;
  if (s < 60) return phrase('just now');
  if (s < 3600) return unit(Math.round(s / 60), 'minute');
  if (s < 86400) return unit(Math.round(s / 3600), 'hour');
  if (s < 2592000) return unit(Math.round(s / 86400), 'day');
  return unit(Math.round(s / 2592000), 'month');
}
const items = result => {
  const body = result?.body;
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
  return body;
};
const etagOf = revision => `"${revision}"`;

// ---- Governed tags ----
export function tagRow(item) {
  const values = Array.isArray(item.allowedValues) ? item.allowedValues : Array.isArray(item.values) ? item.values.map(v => v?.name ?? v) : [];
  return {
    id: String(item.id ?? ''), key: String(item.key ?? ''), description: item.description ?? '', values,
    system: item.system === true || item.type === 'system' || SYSTEM_TAG.test(String(item.key ?? '')),
    createdAt: item.createdAt ?? null, updatedAt: item.updatedAt ?? null, propagation: item.propagation === true,
    revision: item.revision ?? 1, assets: Array.isArray(item.taggedAssets) ? item.taggedAssets : Array.isArray(item.taggedAssets?.items) ? item.taggedAssets.items : null,
  };
}
export const tagBody = tag => ({
  key: tag.key, ...(tag.description ? {description: tag.description} : {}),
  allowedValues: tag.values?.length ? tag.values : null, propagation: tag.propagation === true,
});
export const governedTags = {
  async list(signal) { return items(await request('/v1/governed-tags', {signal})).items.map(tagRow); },
  async get(id, signal) { const found = await request(`/v1/governed-tags/${segment(id)}`, {signal}); return tagRow(found.body); },
  async create({key, description = '', values = []}) {
    const body = {key, ...(description ? {description} : {}), ...(values.length ? {allowedValues: values} : {})};
    return tagRow((await change('/v1/governed-tags', {method: 'POST', body})).body);
  },
  async save(tag) {
    const found = await change(`/v1/governed-tags/${segment(tag.id)}`, {method: 'PUT', body: tagBody(tag), etag: etagOf(tag.revision)});
    return tagRow(found.body);
  },
  async remove(tag) { await change(`/v1/governed-tags/${segment(tag.id)}`, {method: 'DELETE', etag: etagOf(tag.revision)}); },
};

// ---- Tag automations (Beta) ----
// {id, name, description, scope:{catalog, schemas:[]|null, assetType:'table'|'volume'}, conditions:[{kind, op, key?, value?}], actions:[{op:'add'|'remove', key, value?}],
//  schedule:{frequency, time?}, status:'active'|'paused', lastRun:{at, assetsTargeted}|null, createdBy}
export function automationRow(item) {
  return {
    id: String(item.id ?? ''), name: String(item.name ?? ''), description: item.description ?? '', scope: item.scope ?? {catalog: '', schemas: null, assetType: 'table'},
    conditions: item.conditions ?? [], actions: item.actions ?? [], schedule: item.schedule ?? null, status: item.status ?? 'active',
    lastRun: item.lastRun?.at ?? item.lastRunAt ?? null, assetsTargeted: item.lastRun?.assetsTargeted ?? item.assetsTargeted ?? null,
    createdBy: item.createdBy ?? item.ownerSubjectId ?? null, revision: item.revision ?? 1,
  };
}
export const automations = {
  async list(signal) { return items(await request('/v1/tag-automations', {signal})).items.map(automationRow); },
  async create(body) { return automationRow((await change('/v1/tag-automations', {method: 'POST', body})).body); },
  async remove(item) { await change(`/v1/tag-automations/${segment(item.id)}`, {method: 'DELETE', etag: etagOf(item.revision)}); },
  async run(item) { await change(`/v1/tag-automations/${segment(item.id)}/run`, {method: 'POST'}); },
  // DAT-248 (GOV-10): simulates the rule without writing (POST /v1/tag-automations:dry-run, same body as create). Only assets the caller can read are counted.
  async dryRun(body, signal) {
    const result = (await request('/v1/tag-automations:dry-run', {method: 'POST', body, signal})).body ?? {};
    const tags = list => Array.isArray(list) ? list.map(x => ({key: String(x.key ?? ''), value: x.value ?? null})) : [];
    return {
      assetsTargeted: Number(result.assetsTargeted) || 0, assetsChanged: Number(result.assetsChanged) || 0, truncated: !!result.truncated,
      items: (Array.isArray(result.items) ? result.items : []).map(x => ({kind: x.kind, id: String(x.id ?? ''), name: String(x.name ?? ''), schema: String(x.schema ?? ''), add: tags(x.add), remove: tags(x.remove)})),
    };
  },
  // Tess turns a sentence into a draft: POST /v1/tag-automations:describe {text, catalog?} -> {scope, conditions, actions}.
  async describe(text, catalog, signal) {
    const result = await change('/v1/tag-automations:describe', {method: 'POST', body: {text, ...(catalog ? {catalog} : {})}, signal});
    const body = result.body ?? {};
    return {scope: body.scope ?? null, conditions: Array.isArray(body.conditions) ? body.conditions : [], actions: Array.isArray(body.actions) ? body.actions : []};
  },
};

// ---- Policies ----
export const POLICY_TYPES = Object.freeze([
  ['grant', phrase('Grant access'), phrase('Allow selected privileges to be used on matching data objects')],
  ['deny', phrase('Deny access'), phrase('Block selected privileges from being used on matching data objects, even if granted elsewhere.')],
  ['row_filter', phrase('Row filter'), phrase('Restrict which rows are accessible using a referenced function.')],
  ['column_mask', phrase('Column mask'), phrase('Replace column values with masked versions using a referenced function.')],
]);
export const typeLabel = type => (POLICY_TYPES.find(([id]) => id === type) || [0, type])[1];
export const ALL_USERS = 'account users';
export function policyRow(item) {
  const target = String(item.securable ?? ''), cut = target.indexOf(':');
  return {
    id: String(item.id ?? ''), name: String(item.name ?? ''), type: item.type, description: item.description ?? item.comment ?? '', securable: target, scope: cut > 0 ? target.slice(0, cut) : '', target: cut > 0 ? target.slice(cut + 1) : target,
    to: item.toPrincipals ?? [], except: item.exceptPrincipals ?? [], inheritedFrom: item.inheritedFrom && typeof item.inheritedFrom === 'object' ? `${item.inheritedFrom.kind}: ${item.inheritedFrom.id}` : item.inheritedFrom ?? null, direct: item.direct === true, columns: item.columns ?? [], functionName: item.functionName ?? '', revision: item.revision ?? 1, raw: item,
  };
}
export const principalText = principal => typeof principal === 'string' ? principal === ALL_USERS ? phrase('All account users') : principal : principal?.displayName || principal?.id || '';
export const policies = {
  async list(securable, {includeInherited = true, type} = {}, signal) {
    const query = new URLSearchParams({securable, includeInherited: String(includeInherited), ...(type ? {type} : {})});
    return items(await request(`/v1/policies?${query}`, {signal})).items.map(policyRow);
  },
  async create(body) { return policyRow((await change('/v1/policies', {method: 'POST', body})).body); },
  async remove(policy) { await change(`/v1/policies/${segment(policy.id)}`, {method: 'DELETE', etag: etagOf(policy.revision)}); },
  // The SQL of "Policy code (SQL)": built by the server from the same body, nothing is stored.
  async previewSql(body, signal) {
    const found = await request('/v1/policies:preview-sql', {method: 'POST', body, signal});
    return String(found.body?.sql ?? found.body?.code ?? '');
  },
};

// ---- Functions ----
const fnId = (c, s, f) => `${segment(c)}/${segment(s)}/${segment(f)}`;
export function functionRow(item, catalog, schema) {
  const name = String(item.name ?? '').split('.').pop(), cat = item.catalog ?? catalog, sch = item.schema ?? schema;
  return {
    id: `${cat}.${sch}.${name}`, name, catalog: cat, schema: sch, comment: item.comment ?? '', owner: item.owner ?? item.ownerSubjectId ?? null,
    parameters: Array.isArray(item.parameters) ? item.parameters.map(p => ({name: p.name, type: String(p.type).toUpperCase()})) : [], returnType: String(item.returnType ?? '').toUpperCase(), language: String(item.language ?? 'sql').toUpperCase(),
    body: item.body ?? '', deterministic: item.deterministic === true, createdAt: item.createdAt ?? null, createdBy: item.createdBy ?? null, updatedAt: item.updatedAt ?? null, updatedBy: item.updatedBy ?? null,
    functionId: item.functionId ?? item.id ?? null, revision: item.revision ?? 1,
  };
}
export const functions = {
  async list(catalog, schema, signal) {
    const query = new URLSearchParams({catalog, schema});
    return items(await request(`/v1/functions?${query}`, {signal})).items.map(item => functionRow(item, catalog, schema));
  },
  async get(id, signal) {
    const [c, s, f] = String(id).split('.');
    const found = await request(`/v1/functions/${fnId(c, s, f)}`, {signal});
    return functionRow(found.body, c, s);
  },
  // Create or replace (PUT). parameters: [{name, type}].
  async save(c, s, f, def, etag) {
    const body = {...(def.comment ? {comment: def.comment} : {}), parameters: def.parameters.map(p => ({name: p.name, type: wireType(p.type)})), returnType: wireType(def.returnType), language: 'sql', body: def.body, deterministic: def.deterministic === true};
    return functionRow((await change(`/v1/functions/${fnId(c, s, f)}`, {method: 'PUT', body, etag})).body, c, s);
  },
  async remove(fn) { await change(`/v1/functions/${fnId(fn.catalog, fn.schema, fn.name)}`, {method: 'DELETE', etag: etagOf(fn.revision)}); },
};

// The server stores function types as string, integer, decimal, double, boolean, date and timestamp.
const WIRE = {STRING: 'string', VARCHAR: 'string', CHAR: 'string', INT: 'integer', INTEGER: 'integer', BIGINT: 'integer', SMALLINT: 'integer', TINYINT: 'integer', LONG: 'integer', DECIMAL: 'decimal', NUMERIC: 'decimal', DOUBLE: 'double', FLOAT: 'double', REAL: 'double', BOOLEAN: 'boolean', DATE: 'date', TIMESTAMP: 'timestamp'};
export const wireType = type => WIRE[String(type ?? '').toUpperCase().replace(/\(.*\)$/, '').trim()] ?? null;
// "Check syntax" of the Create function editor: reads CREATE [OR REPLACE] FUNCTION c.s.f(p TYPE, ...) RETURNS TYPE [COMMENT '..'] [DETERMINISTIC] RETURN expr.
const CREATE_FN = /^\s*create\s+(?:or\s+replace\s+)?function\s+(?:if\s+not\s+exists\s+)?`?([\w]+)`?\.`?([\w]+)`?\.`?([\w]+)`?\s*\(([\s\S]*?)\)\s*returns\s+([\w(), ]+?)\s*((?:deterministic|not\s+deterministic|comment\s+'(?:[^']|'')*'|language\s+sql|\s)*)\breturn\s+([\s\S]+?);?\s*$/i;
export function parseCreateFunction(sql) {
  const match = CREATE_FN.exec(String(sql ?? ''));
  if (!match) return {error: phrase('Syntax error: expected CREATE OR REPLACE FUNCTION catalog.schema.name(parameters) RETURNS type [DETERMINISTIC] [COMMENT \'text\'] RETURN expression.')};
  const [, catalog, schema, name, rawParams, returnType, options, expression] = match;
  const parameters = [];
  for (const part of rawParams.split(/,(?![^(]*\))/).map(p => p.trim()).filter(Boolean)) {
    const found = /^`?(\w+)`?\s+([\w]+(?:\([\d, ]+\))?)(?:\s+comment\s+'.*')?$/i.exec(part);
    if (!found) return {error: phrase`Syntax error in parameter "${part}": expected name TYPE.`};
    if (!wireType(found[2])) return {error: phrase`Unsupported type ${found[2].toUpperCase()}: use STRING, INT, DECIMAL, DOUBLE, BOOLEAN, DATE or TIMESTAMP.`};
    parameters.push({name: found[1], type: wireType(found[2])});
  }
  if (!wireType(returnType)) return {error: phrase`Unsupported return type ${returnType.trim().toUpperCase()}: use STRING, INT, DECIMAL, DOUBLE, BOOLEAN, DATE or TIMESTAMP.`};
  const comment = /comment\s+'((?:[^']|'')*)'/i.exec(options)?.[1]?.replace(/''/g, "'") ?? '';
  return {catalog, schema, name, definition: {parameters, returnType: wireType(returnType), comment, deterministic: /\bdeterministic\b/i.test(options) && !/not\s+deterministic/i.test(options), body: expression.trim()}};
}
