// Tess Agents through the real API: /v1/tess-agents and its conversations, messages, results and feedback.
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {personLabel, loadPeople} from './people.js';
import {catalogApi} from './catalog-api.js';
import {tessStatus} from './tess-status.js';
import {fromTyped} from './typed-values.js';
import {definitionBody, promptBody, conversationBody, feedbackBody, lines, TERMINAL} from './tess-agents-bodies.js';
export * from './tess-agents-bodies.js';

const base = '/v1/tess-agents';
const quoted = revision => `"${revision}"`;
const agentPath = (id, rest = '') => `${base}/${segment(id)}${rest}`;
const convPath = (id, conversationId, rest = '') => agentPath(id, `/conversations/${segment(conversationId)}${rest}`);
export const UNAVAILABLE_TEXT = phrase('Tess is not available in this installation: no AI model is set up. Ask a workspace admin to turn it on in Settings › Workspace admin › Tess.');
export const unavailable = error => [404, 503].includes(error?.status) || error?.code === 'capability_unsupported' || error?.status === 422;

export const agentRow = (agent, etag) => {
  if (!agent?.ref?.id || !agent.definition) throw new Error(phrase('The server returned an incompatible Tess Agent.'));
  return {
    id: agent.ref.id, name: agent.definition.name, description: agent.definition.description, modifiedAt: agent.updatedAt, createdAt: agent.createdAt, owner: personLabel(agent.ownerSubjectId), ownerId: agent.ownerSubjectId,
    tags: [], domain: '', favorite: false, canFavorite: false, certified: false, revision: agent.revision, etag: etag || quoted(agent.revision), definition: agent.definition,
  };
};
const messageEtag = conversation => quoted(conversation.revision);
async function pages(path, signal) {
  const items = [];
  let cursor = null;
  for (let i = 0; i < 5; i++) {
    const body = (await request(`${path}${path.includes('?') ? '&' : '?'}limit=100${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`, {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
    items.push(...body.items);
    cursor = body.nextCursor || body.page?.nextCursor || null;
    if (!cursor) break;
  }
  return items;
}

export const tessAgentsApi = {
  async list(signal) { await loadPeople(signal); return (await pages(base, signal)).map(item => agentRow(item)); },
  async get(id, signal) { await loadPeople(signal); const found = await request(agentPath(id), {signal}); return agentRow(found.body, found.etag); },
  async create(input) { const done = await change(base, {body: definitionBody(input)}); return agentRow(done.body, done.etag); },
  async update(agent, patch) {
    const body = definitionBody({name: agent.definition.name, description: agent.definition.description, datasets: agent.definition.datasets, instructions: agent.definition.instructions, sqlExamples: agent.definition.sqlExamples, ...patch});
    const done = await change(agentPath(agent.id), {method: 'PUT', body, etag: agent.etag});
    return agentRow(done.body, done.etag);
  },
  async conversations(id, signal) { return (await pages(agentPath(id, '/conversations'), signal)).map(item => ({id: item.id, title: item.title, revision: item.revision, updatedAt: item.updatedAt, messages: item.messages || []})); },
  async conversation(id, conversationId, signal) { const found = await request(convPath(id, conversationId), {signal}); return {...found.body, etag: found.etag || messageEtag(found.body)}; },
  async createConversation(agent, title) { const done = await change(agentPath(agent.id, '/conversations'), {body: conversationBody(title), etag: agent.etag}); return {...done.body, etag: done.etag || messageEtag(done.body)}; },
  async send(agentId, conversation, prompt) { const done = await change(convPath(agentId, conversation.id, '/messages'), {body: promptBody(prompt), etag: conversation.etag || messageEtag(conversation)}); return done.body; },
  async status(agentId, conversationId, messageId, signal) {
    const found = (await request(convPath(agentId, conversationId, `/messages/${segment(messageId)}`), {signal})).body;
    if (!found?.message) throw new Error(phrase('The server returned an incompatible message.'));
    return found;
  },
  async result(agentId, conversationId, messageId, signal) {
    const found = (await request(convPath(agentId, conversationId, `/messages/${segment(messageId)}/result?limit=100`), {signal})).body;
    return found ?? {state: 'pending', page: null};
  },
  // DAT-177: excludes the conversation for good (ledger). Reads the conversation first for its current revision.
  async forgetConversation(agentId, conversationId) {
    const full = await this.conversation(agentId, conversationId);
    const done = await change(convPath(agentId, conversationId, '/forget'), {method: 'POST', etag: full.etag || quoted(full.revision)});
    return done.body;
  },
  async feedback(agentId, conversation, messageId, value) {
    const done = await change(convPath(agentId, conversation.id, `/messages/${segment(messageId)}/feedback`), {method: 'PUT', body: feedbackBody(value), etag: conversation.etag || messageEtag(conversation)});
    return done.body;
  },
  // Follows the run of a message until it ends, then reads the result page. Never longer than about a minute.
  async settle(agentId, conversationId, message, {signal, onStep} = {}) {
    let status = {message, run: null}, state = 'pending';
    for (let i = 0; i < 40; i++) {
      status = await this.status(agentId, conversationId, message.id, signal);
      state = status.run?.state ?? (message.run ? 'pending' : 'succeeded');
      onStep?.(state);
      if (TERMINAL.includes(state)) break;
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    const result = state === 'succeeded' ? await this.result(agentId, conversationId, message.id, signal).catch(() => ({state, page: null})) : {state, page: null};
    return lines(status.message, {state, page: result.page, text: typed => (typed && typed.type !== 'null' && typed.value != null ? fromTyped(typed) : null)});
  },
  // The tables an agent can be connected to: the ones this person can read in the catalogs.
  async sources(signal) {
    const rows = [];
    for (const catalog of await catalogApi.listCatalogs({signal})) {
      for (const schema of await catalogApi.listSchemas(catalog.name, signal)) {
        for (const table of await catalogApi.listTables(catalog.name, schema.name, signal)) if (table.datasetRef) rows.push({id: table.datasetRef.id, name: table.name, namespace: `${catalog.name}.${schema.name}`, type: 'Table', ref: table.datasetRef, fullName: table.id});
      }
    }
    return rows;
  },
  // Is a model set up and turned on? The shared Tess status answers (policy "default" for admins, a simulated decision for everyone else).
  async available(signal) { return (await tessStatus.refresh({force: true, signal})) !== 'off'; },
};
