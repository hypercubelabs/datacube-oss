// Agent Studio through the real API: /v1/studio-agents (agents, versions, sessions and their run log).
import {phrase} from '../core/i18n.js';
import {request, change, pagePath, segment} from '../real/api.js';

const base = '/v1/studio-agents';
const quoted = revision => `"${revision}"`;
const page = body => {
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
  return body.items;
};
export const agentRow = (agent, etag) => {
  if (!agent?.id || !agent.definition) throw new Error(phrase('The server returned an incompatible agent.'));
  return {...agent, etag: etag || quoted(agent.revision)};
};
export const sessionRow = (session, etag) => ({...session, etag: etag || quoted(session.revision)});

export * from './studio-bodies.js';
import {definitionBody} from './studio-bodies.js';
export const studioApi = {
  async list({published = false, signal} = {}) { return page((await request(`${base}?limit=100${published ? '&published=true' : ''}`, {signal})).body).map(a => agentRow(a)); },
  async get(id, signal) { const found = await request(`${base}/${segment(id)}`, {signal}); return agentRow(found.body, found.etag); },
  async create(draft) { const done = await change(base, {body: definitionBody(draft)}); return agentRow(done.body, done.etag); },
  async update(agent, draft) { const done = await change(`${base}/${segment(agent.id)}`, {method: 'PUT', body: definitionBody(draft), etag: agent.etag}); return agentRow(done.body, done.etag); },
  async publish(agent) { return (await change(`${base}/${segment(agent.id)}/publish`, {etag: agent.etag})).body; },
  async versions(id, signal) { return page((await request(`${base}/${segment(id)}/versions`, {signal})).body); },
  async sessions(id, signal) { return page((await request(pagePath(`${base}/${segment(id)}/sessions`, null, 50), {signal})).body).map(s => sessionRow(s)); },
  async session(id, sessionId, signal) { const found = await request(`${base}/${segment(id)}/sessions/${segment(sessionId)}`, {signal}); return sessionRow(found.body, found.etag); },
  async createSession(agent, {title = '', variables = []} = {}) { const done = await change(`${base}/${segment(agent.id)}/sessions`, {body: {title: title || phrase('Conversation'), variables}, etag: agent.etag, fresh: true}); return sessionRow(done.body, done.etag); },
  // Both deletions: the caller keeps the key while the confirmation is open, so trying again after a lost answer is the same command.
  async deleteSession(agentId, session, key) { await request(`${base}/${segment(agentId)}/sessions/${segment(session.id)}`, {method: 'DELETE', etag: session.etag, key}); },
  async deleteAgent(agent, key) { await request(`${base}/${segment(agent.id)}`, {method: 'DELETE', etag: agent.etag, key}); },
  async send(agentId, session, prompt, mode = 'ask') {
    const done = await change(`${base}/${segment(agentId)}/sessions/${segment(session.id)}/messages`, {body: {prompt, mode}, etag: session.etag, fresh: true});
    return {turn: done.body, etag: done.etag};
  },
};
