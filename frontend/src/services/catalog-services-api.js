// Services of a schema through the real API (contract: ServiceItem, ServicePage). Today a service is an MCP server registered in the schema
// (catalog.schema.name); the server answers only with what the person may see (USE CATALOG, USE SCHEMA and READ METADATA, EXECUTE, MANAGE or owner).
import {phrase} from '../core/i18n.js';
import {request} from '../real/api.js';

export const SERVICE_TYPES = Object.freeze({mcp_service: 'catalogServices.typeMcp'});
export function servicesListPath({catalog, schema, q} = {}) {
  const query = new URLSearchParams({catalog: String(catalog ?? ''), schema: String(schema ?? ''), type: 'mcp_service'});
  if (q) query.set('q', q);
  return `/v1/services?${query}`;
}
export function serviceError(error) {
  if (error?.status === 404) return phrase('The schema no longer exists, or you do not have access to it.');
  if (error?.status === 403) return phrase('You do not have permission to see the services of this schema.');
  return error?.message || phrase('The request failed.');
}
export const servicesApi = {
  async list(filter = {}) {
    const {body} = await request(servicesListPath(filter));
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible answer.'));
    return body.items;
  },
};
