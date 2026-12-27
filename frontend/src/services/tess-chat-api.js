// Tess chat through the real API: the default agent, the person's conversations, invocations and memories. Every write carries an
// Idempotency-Key (src/real/api.js `change`) and, for an existing object, If-Match with the ETag read before. Nothing is simulated:
// the refusal alleys a readable sentence (tessError for no provider / no permission / limit, a conflict sentence for 409 and 412).
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {tessActivity} from '../core/tess-cube.js';
import {tessError} from './tess-api.js';
import {tessStatus} from './tess-status.js';
import {watchInvocation} from './tess-events.js';
import {conversationBody, invocationBody, patchBody, forgetBody, forkBody, feedbackBody, cancelBody, stepDecisionBody, memoryListQuery, memoryEditBody} from './tess-chat-bodies.js';

export const DENIED_STEP = phrase('Tess was not allowed to run a step this question needed, so it stopped and nothing more was run. Try a narrower question, or ask a workspace admin about your access.');
// Status of a failed invocation, from the code the server stored (the receipt keeps only the code).
const FAILED_STATUS = {forbidden: 403, policy_revoked: 403, quota_exceeded: 429, capability_unsupported: 422, context_too_large: 422, model_unavailable: 503, model_misconfigured: 503, model_failed: 503, invalid_schema: 400, dependency_unavailable: 503, not_found: 404};
export const failedStatus = code => FAILED_STATUS[code] ?? (code === 'invalid_transition' || code === 'idempotency_conflict' || code === 'effect_uncertain' ? 409 : 500);
// DAT-291: a 404 here is about this chat, never about the AI model of the installation.
export const CHAT_GONE = phrase('This chat no longer exists, or it is not yours.');
export const CHAT_CLOSED = phrase('Part of this chat used data that was deleted, changed or is no longer shared with you, so it cannot be continued or copied. Start a new chat.');
const closedError = () => Object.assign(new Error(CHAT_CLOSED), {status: 409, kind: 'closed'});
export const chatClosed = conversation => Boolean(conversation?.messages?.some(message => message.unavailable));
export const CONFLICT = phrase('This changed in another tab or by someone else. Reload it and try again.');

// Maps a failed call to an Error with a sentence for the person. An invocation keeps tessError's words for 409 (interrupted).
export function chatError(error, {invocation = false, chat = false} = {}) {
  if (error?.kind === 'closed') return error;
  if (chat && error?.status === 404) return Object.assign(new Error(CHAT_GONE), {status: 404, code: error.code, kind: 'not_found'});
  if (error && typeof error.status === 'number' && !invocation && (error.status === 409 || error.status === 412)) {
    return Object.assign(new Error(CONFLICT), {status: error.status, code: error.code, kind: 'conflict'});
  }
  // DAT-214: a failed invocation says why it failed; "interrupted" is only for a real conflict, never for a server error.
  if (invocation && error && error.status === 403 && ['forbidden', 'policy_revoked'].includes(error.code)) {
    return Object.assign(new Error(DENIED_STEP), {status: 403, code: error.code, kind: 'denied'});
  }
  const mapped = tessError(error);
  if (mapped.kind === 'unavailable') tessStatus.set('off');
  return mapped;
}
async function call(work, options) {
  try { return await work(); } catch (error) { if (error?.name === 'AbortError') throw error; throw chatError(error, options); }
}

const isRef = value => value && typeof value === 'object' && typeof value.id === 'string' && typeof value.kind === 'string';
function conversationOf(result) {
  const value = result.body;
  if (!value || !isRef(value.ref) || !Array.isArray(value.messages)) throw new Error(phrase('The server returned an incompatible conversation.'));
  return {...value, etag: result.etag};
}
function pageOf(result) {
  const body = result.body;
  if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
  return {items: body.items, nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : (typeof body.page?.nextCursor === 'string' ? body.page.nextCursor : null)};
}

const WAIT = 'wait=50';
const settledStates = new Set(['succeeded', 'awaiting_approval', 'failed', 'cancelled', 'effect_uncertain']);
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), {name: 'AbortError'})); }, {once: true});
});
// Polls the durable receipt until the invocation stops running. Closing the tab does not abort it on the server; only the wait ends.
async function settleInvocation(receipt, signal, {immediate = false} = {}) {
  let current = receipt;
  // After the stream the receipt should be ready: read it soon, without waiting for the first polling break.
  if (immediate) current = (await request(`/v1/agent-invocations/${segment(current.ref.id)}`, {signal})).body;
  for (let delay = 400; !settledStates.has(current.state); delay = Math.min(2000, Math.round(delay * 1.5))) {
    await sleep(delay, signal);
    current = (await request(`/v1/agent-invocations/${segment(current.ref.id)}`, {signal})).body;
  }
  if (current.result) return {body: current.result, status: 200};
  if (current.state === 'cancelled') throw Object.assign(new Error(phrase('The answer was stopped.')), {status: 409, code: 'invalid_transition'});
  throw Object.assign(new Error(phrase('The answer could not be completed.')), {status: current.error?.status ?? failedStatus(current.error?.code ?? 'invalid_transition'), code: current.error?.code ?? 'invalid_transition'});
}
// After an Approve answered 202: reads the conversation again until the approved step moved on and nothing is still running.
async function settleConversation(id, stepId) {
  for (let delay = 400; ; delay = Math.min(2000, Math.round(delay * 1.5))) {
    const result = await request(`/v1/conversations/${segment(id)}`);
    const steps = result.body?.messages?.at(-1)?.steps ?? [];
    if (!steps.some(step => step.state === 'running' || (step.id === stepId && step.state === 'awaiting_approval'))) return result;
    await sleep(delay);
  }
}

export const tessChatApi = {
  // {agent: ResourceRef, effort: ['auto','low'], approvalMode: 'ask'|'auto'}
  agent: signal => call(async () => {
    const value = (await request('/v1/tess/agent', {signal})).body;
    if (!isRef(value?.agent)) throw new Error(phrase('The server returned an incompatible Tess agent.'));
    return value;
  }),
  listConversations: ({q = '', cursor, limit = 30, signal} = {}) => call(async () => {
    const params = new URLSearchParams({limit: String(limit)});
    if (cursor) params.set('cursor', cursor);
    if (q.trim()) params.set('q', q.trim());
    return pageOf(await request(`/v1/conversations?${params}`, {signal}));
  }),
  // Earlier messages (newest first by page, items oldest to newest). `before` = seq of the oldest message already read.
  listMessages: (id, {before, limit = 50, signal} = {}) => call(async () => {
    const params = new URLSearchParams({limit: String(limit)});
    if (before) params.set('before', String(before));
    const body = (await request(`/v1/conversations/${segment(id)}/messages?${params}`, {signal})).body;
    if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible page.'));
    return {items: body.items, nextBefore: Number.isInteger(body.nextBefore) ? body.nextBefore : null};
  }, {chat: true}),
  getConversation: (id, signal) => call(async () => conversationOf(await request(`/v1/conversations/${segment(id)}`, {signal})), {chat: true}),
  // Creates the conversation and reads it back, so the caller has its ETag.
  async createConversation(agentRef, signal) {
    return call(async () => {
      const created = await change('/v1/conversations', {body: conversationBody(agentRef), signal, fresh: true});
      if (created.etag && Array.isArray(created.body?.messages)) return conversationOf(created);
      return conversationOf(await request(`/v1/conversations/${segment(created.body.ref.id)}`, {signal}));
    });
  },
  patchConversation: (conversation, changes) => call(async () => conversationOf(await change(`/v1/conversations/${segment(conversation.ref.id)}`, {method: 'PATCH', body: patchBody(changes), etag: conversation.etag})), {chat: true}),
  forgetConversation: conversation => call(async () => (await change(`/v1/conversations/${segment(conversation.ref.id)}/forget`, {body: forgetBody(conversation.ref), etag: conversation.etag})).body, {chat: true}),
  forkConversation: (conversation, messageId) => chatClosed(conversation) ? Promise.reject(closedError()) : call(async () => conversationOf(await change(`/v1/conversations/${segment(conversation.ref.id)}/fork`, {body: forkBody(messageId), etag: conversation.etag})), {chat: true}),
  feedback: (conversation, messageId, rating) => call(async () => conversationOf(await change(`/v1/conversations/${segment(conversation.ref.id)}/messages/${segment(messageId)}/feedback`, {method: 'PUT', body: feedbackBody(rating), etag: conversation.etag})), {chat: true}),
  cancel: conversation => call(async () => (await change(`/v1/conversations/${segment(conversation.ref.id)}/cancel`, {body: cancelBody(), etag: conversation.etag, fresh: true})).body, {chat: true}),
  // Ask first: Approve continues the paused invocation from that step, Reject ends it without running the tool. Both answer with the
  // conversation as it is now (it may pause again at the next step). The long wait is the server running the rest of the turn.
  decideStep: (conversation, stepId, decision) => call(async () => {
    if (!['approve', 'reject'].includes(decision)) throw new Error(phrase('Choose approve or reject.'));
    tessActivity.begin();
    try {
      // DAT-173: Prefer: wait keeps the answer from before; if the continuation is past the deadline (202), the conversation is read again until the invocation stops.
      const answer = await change(`/v1/conversations/${segment(conversation.ref.id)}/steps/${segment(stepId)}/${decision}`, {body: stepDecisionBody(stepId), etag: conversation.etag, fresh: true, prefer: WAIT});
      if (answer.status !== 202) return conversationOf(answer);
      return conversationOf(await settleConversation(conversation.ref.id, stepId));
    } finally { tessActivity.end(); }
  }, {invocation: true}),
  // One turn. Resolves when the server finished (the conversation is read again by the caller); `signal` aborts the wait only.
  // DAT-174: without Prefer: wait. Invocation is accepted (202), events arrive in SSE (text entering live) and the final receipt is read by GET, as before.
  // Callbacks receive onAccepted(receipt), onEvent(persistedEvent) and onDelta({attempt, text, snapshot, reset}).
  async invoke(agentRef, conversation, input, signal, handlers = {}) {
    if (chatClosed(conversation)) throw closedError();
    tessActivity.begin();
    try {
      const body = invocationBody({...input, conversation: conversation.ref});
      const result = await call(async () => {
        const accepted = await change(`/v1/agents/${segment(agentRef.id)}/invocations`, {body, etag: conversation.etag, signal, fresh: true});
        if (accepted.status !== 202) return accepted;
        handlers.onAccepted?.(accepted.body);
        // SSE only follows; if it fails 3 times, the route does not exist or access is cut, the receipt polling (even durable state) takes over.
        try { await watchInvocation(accepted.body.ref.id, {signal, onEvent: handlers.onEvent, onDelta: handlers.onDelta}); }
        catch (error) { if (error?.name === 'AbortError' || signal?.aborted) throw error; if (error?.status === 401) throw error; }
        try { return await settleInvocation(accepted.body, signal, {immediate: true}); }
        catch (error) {
          // The data behind an earlier answer can go away while the chat is open: the refusal is then about the chat, not about the AI model.
          if ([403, 404, 409].includes(error?.status) && chatClosed((await request(`/v1/conversations/${segment(conversation.ref.id)}`, {signal}).catch(() => null))?.body)) throw closedError();
          throw error;
        }
      }, {invocation: true});
      tessStatus.set('on');
      return result.body;
    } finally { tessActivity.end(); }
  },
  watchInvocation,
  // ADR-27: the model that answered, read from the receipt of an answer already given (null when the answer has none).
  invocationRouting: (id, signal) => call(async () => (await request(`/v1/agent-invocations/${segment(id)}`, {signal})).body?.result?.routing ?? null, {invocation: true}),
  // DAT-203: invocation steps with label and detail (consultation, tables, count), read by the server with permission now.
  // `after` = how many steps you have already. Return {invocation, state, items, nextAfter}.
  steps: (id, after = 0, signal) => call(async () => {
    const result = (await request(`/v1/agent-invocations/${segment(id)}/steps${after > 0 ? `?after=${Math.min(999, Math.floor(after))}` : ''}`, {signal})).body;
    if (!result || !Array.isArray(result.items) || typeof result.nextAfter !== 'number') throw new Error(phrase('The server returned incompatible steps.'));
    return result;
  }, {invocation: true}),
  // DAT-174: for an invocation in progress by the own route, with Idempotency-Key and If-Match of the version of the receipt read now.
  cancelInvocation: id => call(async () => {
    const receipt = (await request(`/v1/agent-invocations/${segment(id)}`)).body;
    return (await change(`/v1/agent-invocations/${segment(id)}/cancel`, {body: cancelBody(), etag: `"${receipt.version}"`, fresh: true})).body;
  }),

  // Memories (DAT-25).
  listMemories: (filter, signal) => call(async () => pageOf(await request(`/v1/memories?${memoryListQuery(filter)}`, {signal}))),
  memoryHistory: (memory, signal) => call(async () => {
    const value = (await request(`/v1/memories/${segment(memory.ref.id)}/history`, {signal})).body;
    if (!Array.isArray(value?.items)) throw new Error(phrase('The server returned an incompatible history.'));
    return value;
  }),
  async memory(id, signal) { return call(async () => { const result = await request(`/v1/memories/${segment(id)}`, {signal}); return {...result.body, etag: result.etag}; }); },
  async decide(memory, decision) {
    if (!['approve', 'reject'].includes(decision)) throw new Error(phrase('Choose approve or reject.'));
    const fresh = await this.memory(memory.ref.id);
    return call(async () => (await change(`/v1/memories/${segment(memory.ref.id)}/${decision}`, {body: {}, etag: fresh.etag})).body);
  },
  async forgetMemory(memory) {
    const fresh = await this.memory(memory.ref.id);
    return call(async () => (await change(`/v1/memories/${segment(memory.ref.id)}/forget`, {body: forgetBody(memory.ref), etag: fresh.etag})).body);
  },
  editMemory: (memory, text) => call(async () => (await change('/v1/memories', {body: memoryEditBody(memory, text)})).body),
};
