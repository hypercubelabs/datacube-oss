// Suggest ontology with Tess (real API, owner Ontology). GET advances the request on the server; the screen only repeats the reading while it runs.
import {request, mutate, change, segment} from '../real/api.js';
const path = id => `/v1/ontology-suggestions/${segment(id)}`;
export const suggestApi = {
  async start(body) { return (await mutate('/v1/ontology-suggestions', body)).body; },
  // In turn of Tess the reading waits for the model response: longer than the standard.
  async get(id, signal) { return (await request(path(id), {signal, timeout: 120000})).body; },
  async cancel(id) { return (await change(`${path(id)}/cancel`, {method: 'POST', fresh: true})).body; },
};
/** Order body from the window form. */
export function startBody(form) {
  return {catalog: form.catalog, schema: form.schema, tables: [...form.selected].sort(), sendSamples: !!form.sendSamples, useSavedQueries: !!form.useSavedQueries, branchName: (form.branchName || '').trim().slice(0, 80)};
}
/** Suggested name for branch: tess-<schema>, with simple characters only. */
export const defaultBranchName = schema => `tess-${String(schema || 'suggestion').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 70)}`;
