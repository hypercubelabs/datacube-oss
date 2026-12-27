// Pure request builders and mappers for Tess Agents (the Tess spaces of the reference product). Checked against the v1 schemas by the tests.
import {phrase} from '../core/i18n.js';
export const CONTEXT_LIMIT = 8000;
export const MODEL_POLICY = 'default';
export const DEFAULT_INSTRUCTIONS = phrase('Answer questions about the connected tables with read-only SQL.');

// Instructions plus the example questions and queries count together against the limit.
export const contextSize = ({instructions = '', sqlExamples = []} = {}) =>
  String(instructions).length + sqlExamples.reduce((total, item) => total + String(item?.question ?? '').length + String(item?.sql ?? '').length, 0);
export const contextWarning = value => {
  const size = contextSize(value);
  if (size > CONTEXT_LIMIT) return phrase`Instructions and example queries use ${size} of ${CONTEXT_LIMIT} characters. Shorten them by ${size - CONTEXT_LIMIT} to save.`;
  if (size > CONTEXT_LIMIT * 0.9) return phrase`Instructions and example queries use ${size} of ${CONTEXT_LIMIT} characters.`;
  return '';
};

// TessAgentDefinition. The description is required by the server, so the name stands in for an empty one.
export function definitionBody({name, description = '', datasets, instructions, sqlExamples = [], parentId}) {
  const title = String(name ?? '').trim();
  if (!title || title.length > 200) throw new Error(phrase('Enter a name of up to 200 characters.'));
  const text = String(description ?? '').trim() || title;
  if (text.length > 4000) throw new Error(phrase('The description is limited to 4000 characters.'));
  if (!Array.isArray(datasets) || !datasets.length) throw new Error(phrase('Connect at least one table.'));
  if (datasets.length > 64) throw new Error(phrase('Connect up to 64 tables.'));
  if (datasets.some(ref => !ref || ref.kind !== 'dataset')) throw new Error(phrase('Choose tables only.'));
  const examples = sqlExamples.map(item => ({question: String(item?.question ?? '').trim(), sql: String(item?.sql ?? '').trim()})).filter(item => item.question || item.sql);
  if (examples.length > 64) throw new Error(phrase('Use up to 64 example queries.'));
  if (examples.some(item => !item.question || !item.sql)) throw new Error(phrase('Each example needs a question and a SQL query.'));
  const body = String(instructions ?? '').trim() || DEFAULT_INSTRUCTIONS;
  if (body.length > 16000) throw new Error(phrase('The instructions are limited to 16000 characters.'));
  const warning = contextWarning({instructions: body, sqlExamples: examples});
  if (contextSize({instructions: body, sqlExamples: examples}) > CONTEXT_LIMIT) throw new Error(warning);
  return {name: title, description: text, datasets: datasets.map(ref => ({tenantId: ref.tenantId, workspaceId: ref.workspaceId, kind: 'dataset', id: ref.id, version: ref.version})), instructions: body, sqlExamples: examples, modelPolicy: MODEL_POLICY, ...(parentId ? {parentId} : {})};
}
export function promptBody(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text) throw new Error(phrase('Enter a question.'));
  if (text.length > 16000) throw new Error(phrase('The question is limited to 16000 characters.'));
  return {prompt: text};
}
export const conversationBody = title => ({title: String(title ?? '').trim().slice(0, 100) || phrase('New chat')});
export const feedbackBody = value => {
  if (!['up', 'down'].includes(value)) throw new Error(phrase('Choose good or bad.'));
  return {rating: value === 'up' ? 'good' : 'bad'};
};
export const ratingOf = feedback => feedback === 'good' ? 'up' : feedback === 'bad' ? 'down' : null;
export const TERMINAL = ['succeeded', 'failed', 'canceled', 'expired'];
export const stateStatus = state => state === 'succeeded' ? 'completed' : ['failed', 'canceled', 'expired'].includes(state) ? 'failed' : 'pending';

// A server message becomes the two lines the room shows: the question and the answer with its SQL and result.
export function lines(message, {state = 'pending', page = null, text = typed => (typed && typed.type !== 'null' && typed.value != null ? String(typed.value) : null)} = {}) {
  const columns = page?.schema?.columns?.map(column => column.name) ?? [];
  const preview = page && columns.length ? {columns, rows: (page.rows ?? []).slice(0, 100).map(row => Object.fromEntries(columns.map((name, index) => [name, text(row[index])])))} : null;
  return [
    {id: message.id + ':q', role: 'user', status: 'completed', text: message.prompt, createdAt: message.createdAt},
    {id: message.id, role: 'assistant', status: stateStatus(state), runState: state, text: message.answer, query: message.sql ?? '', preview, feedback: ratingOf(message.feedback), createdAt: message.createdAt},
  ];
}
