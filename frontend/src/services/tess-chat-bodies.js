import {phrase, t} from '../core/i18n.js';
// Tess chat (panel, full page, Customizations): pure request builders and text helpers, checked against the v1 schemas by
// scripts/tess-chat-bodies.test.mjs. Nothing here touches the network or the page.

// The cost tier of a conversation (ADR-27): Low, Balanced (the value `auto`: the policy's tier) and High. The texts come from the catalog when shown.
const effort = (value, key) => ({value, get label() { return t(`tessAuto.effort.${key}`); }, get note() { return t(`tessAuto.effort.${key}Note`); }, get detail() { return t(`tessAuto.effort.${key}Detail`); }});
export const EFFORTS = Object.freeze([effort('low', 'low'), effort('auto', 'auto'), effort('high', 'high')]);
export const APPROVAL_MODES = Object.freeze([
  {value: 'ask', label: phrase('Ask first'), detail: phrase('Approve each tool before it runs')},
  {value: 'auto', label: phrase('Auto-approve'), detail: phrase('Tools run automatically. Potentially risky actions are blocked.')},
]);
export const PROMPT_LIMIT = 16000;
export const TITLE_LIMIT = 300;
export const MEMORY_TEXT_LIMIT = 300;
// The limits of one invocation: what the server accepts for a conversation turn (it may lower them, never raise them).
export const BUDGET = Object.freeze({cpuMillis: 30000, memoryBytes: 268435456, timeoutSeconds: 120, inputBytes: 400000, outputBytes: 64000, egressHosts: [], maxCalls: 8});

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const isRef = value => value && typeof value === 'object' && ['tenantId', 'workspaceId', 'kind', 'id', 'version'].every(key => ID.test(String(value[key] ?? '')));
const ref = (value, what) => {
  if (!isRef(value)) throw new Error(phrase`${what} is not available.`);
  const {tenantId, workspaceId, kind, id, version} = value;
  return {tenantId, workspaceId, kind, id, version};
};

// Slash commands of the composer. `/explain` asks for an explanation, `/btw` is a read-only side question, the two finders turn
// into a plain question. A plain message is a read-only question (`ask`); only `/propose` asks for a change (`act`), and even then
// Tess just files a proposal that a person approves. Anything else starting with a slash is sent as written.
export const COMMANDS = Object.freeze([
  {name: '/explain', hint: phrase('Explain what you are looking at'), mode: 'explain', needsArgument: false},
  {name: '/findTables', hint: phrase('Find tables about a topic'), mode: 'ask', needsArgument: true},
  {name: '/findQueries', hint: phrase('Find queries about a topic'), mode: 'ask', needsArgument: true},
  {name: '/propose', hint: phrase('Ask Tess to propose a change (needs your approval)'), mode: 'act', needsArgument: true},
  {name: '/btw', hint: phrase('Ask a side question (read only)'), mode: 'ask', needsArgument: true},
]);
export function parseCommand(text) {
  const raw = String(text ?? '').trim();
  const found = /^\/([A-Za-z]+)(?:\s+([\s\S]*))?$/.exec(raw);
  if (!found) return {mode: 'ask', prompt: raw, command: null};
  const command = COMMANDS.find(item => item.name.toLowerCase() === '/' + found[1].toLowerCase());
  if (!command) return {mode: 'ask', prompt: raw, command: null};
  const argument = String(found[2] ?? '').trim();
  if (command.needsArgument && !argument) throw new Error(phrase`Add a few words after ${command.name}.`);
  const prompt = command.name === '/explain' ? (argument ? phrase`Explain this: ${argument}` : phrase('Explain what I am looking at.'))
    : command.name === '/findTables' ? phrase`Find tables about: ${argument}`
    : command.name === '/propose' ? phrase`Propose this change (do not apply it): ${argument}`
    : command.name === '/findQueries' ? phrase`Find saved queries about: ${argument}`
    : argument;
  return {mode: command.mode, prompt, command: command.name};
}

// POST /v1/conversations
export const conversationBody = agent => ({agent: ref(agent, phrase('The Tess agent'))});

// POST /v1/agents/{id}/invocations (AgentRequest plus the effort). `sources` are dataset or object references the person picked with @.
export function invocationBody({conversation, prompt, mode = 'ask', effort = 'auto', sources = [], model = ''}) {
  const text = String(prompt ?? '').trim();
  if (!text) throw new Error(phrase('Write what you want Tess to do.'));
  if (text.length > PROMPT_LIMIT) throw new Error(phrase`A message can have at most ${PROMPT_LIMIT} characters.`);
  if (!['ask', 'explain', 'act'].includes(mode)) throw new Error(phrase('Choose how Tess should answer.'));
  if (!EFFORTS.some(item => item.value === effort)) throw new Error(phrase('Choose Low, Balanced or High.'));
  if (model && !ID.test(String(model))) throw new Error(phrase('Choose a model from the list.'));
  const seen = new Set();
  const refs = (Array.isArray(sources) ? sources : []).filter(isRef).filter(item => !seen.has(item.id) && seen.add(item.id)).slice(0, 16).map(item => ref(item, phrase('The object')));
  return {mode, conversation: ref(conversation, phrase('The conversation')), prompt: text, sources: refs, budget: {...BUDGET, egressHosts: []}, effort, ...(model ? {model: String(model)} : {})};
}

// PATCH /v1/conversations/{id}: only what changed.
export function patchBody(change) {
  const body = {};
  if (change.title !== undefined) {
    const title = String(change.title).trim();
    if (!title) throw new Error(phrase('Give the conversation a name.'));
    if (title.length > TITLE_LIMIT) throw new Error(phrase`A name can have at most ${TITLE_LIMIT} characters.`);
    body.title = title;
  }
  if (change.pinned !== undefined) body.pinned = Boolean(change.pinned);
  if (change.approvalMode !== undefined) {
    if (!APPROVAL_MODES.some(item => item.value === change.approvalMode)) throw new Error(phrase('Choose Ask first or Auto-approve.'));
    body.approvalMode = change.approvalMode;
  }
  if (!Object.keys(body).length) throw new Error(phrase('Nothing to change.'));
  return body;
}

// POST /v1/conversations/{id}/forget and /v1/memories/{id}/forget (DeletionCommand)
export const forgetBody = target => ({resources: [ref(target, phrase('This item'))], reason: 'user_request'});
// POST /v1/conversations/{id}/fork
export function forkBody(messageId) {
  if (!ID.test(String(messageId ?? ''))) throw new Error(phrase('Choose a message to copy from.'));
  return {messageId};
}
// PUT /v1/conversations/{id}/messages/{messageId}/feedback
export function feedbackBody(rating) {
  if (rating !== 'good' && rating !== 'bad' && rating !== null) throw new Error(phrase('Choose thumbs up or thumbs down.'));
  return {rating};
}
export const cancelBody = () => ({});
// POST /v1/conversations/{id}/steps/{stepId}/approve and /reject (ConversationStepRequest)
export function stepDecisionBody(stepId) {
  if (!ID.test(String(stepId ?? ''))) throw new Error(phrase('Choose a step to decide on.'));
  return {};
}

// The Memories tab: a filter is a scope or the pending state of GET /v1/memories.
export const MEMORY_FILTERS = Object.freeze([
  {value: 'mine', label: phrase('Mine'), query: {scope: 'personal'}},
  {value: 'projects', label: phrase('Projects'), query: {scope: 'project'}},
  {value: 'workspace', label: phrase('Workspace'), query: {scope: 'workspace'}},
  {value: 'objects', label: phrase('Objects'), query: {scope: 'object'}},
  {value: 'pending', label: phrase('Pending approval'), query: {state: 'pending'}},
]);
export function memoryListQuery(filter, limit = 50) {
  const found = MEMORY_FILTERS.find(item => item.value === filter);
  if (!found) throw new Error(phrase('Choose a memory filter.'));
  const params = new URLSearchParams({...found.query, limit: String(limit)});
  if (!found.query.state) params.set('state', 'active');
  return params.toString();
}
// Editing a memory writes a new version that supersedes the old one (POST /v1/memories with `target`), as the person's own request.
export function memoryEditBody(memory, text) {
  const next = String(text ?? '').trim();
  if (!next) throw new Error(phrase('A memory needs some text.'));
  if (next.length > MEMORY_TEXT_LIMIT) throw new Error(phrase`A memory can have at most ${MEMORY_TEXT_LIMIT} characters.`);
  const sources = (memory.sources ?? []).map(source => source.resource).filter(isRef);
  return {
    scope: memory.scope, binding: memory.binding ? ref(memory.binding, phrase('The object')) : null, text: next,
    reason: phrase('Edited by the person in Customizations'), kind: memory.kind,
    sources: (sources.length ? sources : [memory.ref]).slice(0, 16).map(item => ref(item, phrase('The source'))),
    explicitRequest: true, sourceKind: 'manual', target: ref(memory.ref, phrase('The memory')),
  };
}

export const SCOPE_LABELS = Object.freeze({personal: phrase('Mine'), project: phrase('Project'), workspace: phrase('Workspace'), object: phrase('Object')});
export const ORIGIN_LABELS = Object.freeze({conversation: phrase('Learned from a conversation'), comment: phrase('Learned from a comment'), mcp: phrase('Added by a connected tool'), manual: phrase('Written by a person')});
