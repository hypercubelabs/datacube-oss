// Data Classification through the real API (brief contracts/v1/openapi.json). Every route and body of the feature lives here.
// Writes carry an Idempotency-Key and, where the server asks, If-Match with the revision. Pure helpers are exported for tests.
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {searchParams} from './search-api.js';

import {FRAMEWORKS, frameworkLabel, SCHEMAS_TO_SCAN, MAX_SAMPLE_COLUMNS, configBody, canSaveConfig, classifierBody, classKeyName, policyPrefill} from '../data/data-classification.js';
export {FRAMEWORKS, frameworkLabel, SCHEMAS_TO_SCAN, MAX_SAMPLE_COLUMNS, configBody, canSaveConfig, classifierBody, classKeyName, policyPrefill};

const expect = (body, field) => { if (!body || typeof body !== 'object' || (field && !(field in body))) throw new Error(phrase('The server returned an incompatible Data Classification response.')); return body; };
const q = params => { const u = new URLSearchParams(); for (const [k, v] of Object.entries(params)) if (v) u.set(k, v); const s = u.toString(); return s ? '?' + s : ''; };
const base = '/v1/data-classification';
// Filter of the sample columns tree (DAT-248, GOV-09): the facets of the Catalog "Add filter" that apply to tables (Tag, Domain,
// Location, Certification). Each chosen domain, location and status is one GET /v1/search for tables, with every tag chosen.
export const treeFilterCount = filter => ['tags', 'domains', 'locations', 'certification'].reduce((n, key) => n + (filter?.[key]?.length || 0), 0);
export function treeFilterQueries(filter) {
  const certs = filter.certification.length ? filter.certification : [''], locations = filter.locations.length ? filter.locations : [''], domains = filter.domains.length ? filter.domains : [''];
  return certs.flatMap(certification => locations.flatMap(location => domains.map(domain => searchParams({types: ['Table'], tags: filter.tags, certification, location, domain, limit: 200}))));
}

export const dataClassificationApi = {
  // Compute for scans (DAT-248, GOV-08): the SQL warehouse that reads the scan samples; null is the installation engine.
  async settings(signal) { return expect((await request(`${base}/settings`, {signal})).body, 'revision'); },
  async saveSettings(computePoolId, revision) { return expect((await change(`${base}/settings`, {method: 'PUT', body: {computePoolId: computePoolId || null}, etag: `"${revision}"`, fresh: true})).body, 'revision'); },
  async config(catalog, signal) { const r = await request(`/v1/catalogs/${segment(catalog)}/data-classification`, {signal}); return {config: expect(r.body, 'enabled'), etag: r.etag || `"${r.body.revision}"`}; },
  async saveConfig(catalog, draft, etag) {
    const r = await change(`/v1/catalogs/${segment(catalog)}/data-classification`, {method: 'PUT', body: configBody(draft), etag, fresh: true});
    return {config: expect(r.body, 'enabled'), etag: r.etag || `"${r.body.revision}"`};
  },
  async catalogs(signal) { return expect((await request(`${base}/catalogs`, {signal})).body, 'items').items; },
  async saveCatalogs(list) { await change(`${base}/catalogs`, {method: 'POST', body: {catalogs: list.map(({catalog, enabled}) => ({catalog, enabled}))}, fresh: true}); },
  async results({catalog, framework} = {}, signal) { return expect((await request(`${base}/results${q({catalog, framework})}`, {signal})).body, 'items'); },
  async detail(classKey, catalog, signal) { return expect((await request(`${base}/results/${segment(classKey)}${q({catalog})}`, {signal})).body, 'columns'); },
  async review(id, status) { return (await change(`${base}/detections/${segment(id)}/review`, {method: 'PUT', body: {status}, fresh: true})).body; },
  async autoTagging(classKey, {catalog, state}) { return (await change(`${base}/auto-tagging/${segment(classKey)}`, {method: 'PUT', body: {catalog: catalog || null, state}, fresh: true})).body; },
  async scan(catalog) { return (await change(`${base}/scans`, {method: 'POST', body: catalog ? {catalog} : {}, fresh: true})).body; },
  async scans({status, catalog} = {}, signal) { return expect((await request(`${base}/scans${q({status, catalog})}`, {signal})).body, 'items').items; },
  // Governed tags of the Catalog (DAT-102: GET /v1/governed-tags). System tags (class.*, system.*, ai.*) are not offered: a classifier applies a tag the person manages.
  async governedTags(signal) { return expect((await request('/v1/governed-tags', {signal})).body, 'items').items.filter(t => t.system !== true && t.type !== 'system' && !/^(system|class|ai)./.test(String(t.key))); },
  async classifiers(tag = '', signal) { return expect((await request(`${base}/classifiers${q({tag})}`, {signal})).body, 'items').items; },
  async classifier(id, signal) { const r = await request(`${base}/classifiers/${segment(id)}`, {signal}); return {classifier: r.body, etag: r.etag || `"${r.body.revision}"`}; },
  async removeClassifier(id, revision) { return (await change(`${base}/classifiers/${segment(id)}`, {method: 'DELETE', etag: `"${revision}"`, fresh: true})).body; },
  // 200/201 with the answer, or 202 {pending:true}: the caller repeats the same call (same key) a few seconds later.
  async preview(body, key, signal) { const r = await request(`${base}/classifiers/preview`, {method: 'POST', body, key, signal}); return r.body; },
  async createClassifier(body, key) { const r = await request(`${base}/classifiers`, {method: 'POST', body, key}); return {status: r.status, body: r.body}; },
  async updateClassifier(id, body, revision, key) { const r = await request(`${base}/classifiers/${segment(id)}`, {method: 'PUT', body, etag: `"${revision}"`, key}); return {status: r.status, body: r.body}; },
};
