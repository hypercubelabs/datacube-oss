import {request, change, segment, pagePath} from '../real/api.js';
export const mapApi = {
  async geo(body, signal) { return (await request('/v1/objects:geo', {method: 'POST', body, signal})).body; },
  async drawings(cursor, signal) { return (await request(pagePath('/v1/map-drawings', cursor, 100), {signal})).body; },
  async save(body, drawing) { return (await change(drawing ? `/v1/map-drawings/${segment(drawing.id)}` : '/v1/map-drawings', {method: drawing ? 'PUT' : 'POST', body, etag: drawing ? `"${drawing.revision}"` : undefined})).body; },
  async remove(drawing) { return (await change(`/v1/map-drawings/${segment(drawing.id)}`, {method: 'DELETE', etag: `"${drawing.revision}"`})).body; },
  async definitions(cursor, signal) { return (await request(pagePath('/v1/action-definitions', cursor, 100), {signal})).body; },
};
