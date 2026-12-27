// Ideas Portal (DAT-248 E6-20, SET-19) on server: GET/POST /v1/ideas, GET/PATCH /v1/ideas/{id} and PUT/DELETE /v1/ideas/{id}/vote.
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {ideaBody, stateBody, ideasQuery} from './ideas-bodies.js';

const page = body => { if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an unexpected response.')); return body; };
const idea = body => { if (!body || typeof body.id !== 'string') throw new Error(phrase('The server returned an unexpected response.')); return body; };
export const ideasApi = {
  async list(filters, signal) { return page((await request(ideasQuery(filters), {signal})).body); },
  async create(draft) { return idea((await change('/v1/ideas', {body: ideaBody(draft), fresh: true})).body); },
  async setState(current, state) { return idea((await change(`/v1/ideas/${segment(current.id)}`, {method: 'PATCH', body: stateBody(state), etag: `"${current.revision}"`, fresh: true})).body); },
  async vote(id, on) { return idea((await change(`/v1/ideas/${segment(id)}/vote`, on ? {method: 'PUT', body: {}} : {method: 'DELETE'})).body); },
};
