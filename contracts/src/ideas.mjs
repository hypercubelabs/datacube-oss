// DAT-248 (E6-20): Ideas Portal of workspace, such as the reference ideas portal (Settings › Advanced › "Authentication to Ideas Portal"):
// who is in workspace sends an idea, votes (one vote per person) and follows the state; only the administrator of workspace changes the state.
// Off in the workspace (ideasPortal) options, all routes refuse with 403. Owner: Foundation (like Product Feedback).
import { arr, bool, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

// Standard flow states of an idea portal: it enters needs_review; the last three close (voting no longer changes).
export const ideaStates = ['needs_review', 'future_consideration', 'planned', 'shipped', 'will_not_implement', 'already_exists'];
const state = en(...ideaStates);
const title = { type: 'string', minLength: 3, maxLength: 200, pattern: '\\S' };
export const schemas = {
  IdeaRequest: obj({ title, description: { type: 'string', maxLength: 10000 } }, ['description']),
  // Only the state changes here (workspace administrator, with If-Match).
  IdeaUpdate: obj({ state }),
  IdeaVoteCommand: obj({}),
  Idea: obj({ id, title: str(200), description: { type: 'string', maxLength: 10000 }, state, votes: int(0), voted: bool, createdBy: id, createdByName: nullable(str(320)), createdAt: time, updatedAt: time,
    stateChangedAt: nullable(time), revision: int(1), canChangeState: bool }),
  IdeaPage: obj({ items: arr(ref('Idea'), 0, 100), nextCursor: nullable(str(512)) }),
};
const idea = { id: 'idea-1', title: 'Exportar o mapa em PDF', description: 'Hoje só dá para tirar print.', state: 'needs_review', votes: 3, voted: true, createdBy: 'ana', createdByName: null,
  createdAt: '2026-11-02T12:00:00Z', updatedAt: '2026-11-02T12:00:00Z', stateChangedAt: null, revision: 1, canChangeState: false };
export const examples = {
  IdeaRequest: { title: idea.title, description: idea.description }, IdeaUpdate: { state: 'planned' }, IdeaVoteCommand: {},
  Idea: idea, IdeaPage: { items: [idea], nextCursor: null },
};
export const rejected = [
  { schema: 'IdeaRequest', name: 'IdeaRequest: título em branco', data: { title: '   ' } },
  { schema: 'IdeaRequest', name: 'IdeaRequest: título curto', data: { title: 'ab' } },
  { schema: 'IdeaUpdate', name: 'IdeaUpdate: estado desconhecido', data: { state: 'done' } },
  { schema: 'IdeaUpdate', name: 'IdeaUpdate: título não muda por aqui', data: { state: 'planned', title: 'x' } },
  { schema: 'Idea', name: 'Idea: campo desconhecido', data: { ...idea, extra: true } },
  { schema: 'IdeaVoteCommand', name: 'IdeaVoteCommand: objeto fechado', data: { up: true } },
  { schema: 'IdeaPage', name: 'IdeaPage: sem cursor', data: { items: [] } },
];
const g = 'fundacao';
export const endpoints = [
  ['get', '/v1/ideas', g, 'IdeaPage'],
  ['post', '/v1/ideas', g, 'Idea', 'IdeaRequest'],
  ['get', '/v1/ideas/{id}', g, 'Idea'],
  ['patch', '/v1/ideas/{id}', g, 'Idea', 'IdeaUpdate'],
  ['put', '/v1/ideas/{id}/vote', g, 'Idea', 'IdeaVoteCommand'],
  ['delete', '/v1/ideas/{id}/vote', g, 'Idea'],
];
export function decorateOperation(method, path, operation) {
  if (!path.startsWith('/v1/ideas')) return;
  operation.description = 'Workspace Portal Ideas. Off in workspace (ideasPortal) options, refuses with 403. Changing the status is only from the workspace administrator.';
  operation.parameters = (operation.parameters ?? []).filter(p => !['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey', '#/components/parameters/Cursor', '#/components/parameters/Limit'].includes(p.$ref));
  if (method === 'post' || method === 'patch') operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
  if (method === 'patch') operation.parameters.push({ $ref: '#/components/parameters/IfMatch' });
  if (method === 'get' && path === '/v1/ideas') operation.parameters.push(
    { $ref: '#/components/parameters/Cursor' },
    { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
    { name: 'sort', in: 'query', schema: { type: 'string', enum: ['trending', 'popular', 'recent'], default: 'trending' }, description: 'trending: votes from the last 30 days; popular: all votes; recent: the newest.' },
    { name: 'state', in: 'query', schema: { type: 'string', enum: ideaStates } },
    { name: 'mine', in: 'query', schema: { type: 'string', enum: ['ideas', 'votes'] }, description: 'Ideas: those which I sent; vote: those which I have voted.' },
    { name: 'q', in: 'query', schema: { type: 'string', maxLength: 200 }, description: 'Title or description, without case distinction.' });
}
