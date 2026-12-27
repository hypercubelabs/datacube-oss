// Tess, the assistant, through the real API: POST /v1/tess/sql/{generate,explain,fix}, /v1/tess/catalog/{describe,ask} and
// /v1/tess/dashboard/widget. Every call carries an Idempotency-Key (the same request repeated reuses it), a model policy and a
// When the installation has no model configured the server answers "not found" or "unavailable": that is shown as an
// unavailable assistant, never as an invented answer.
import {phrase} from '../core/i18n.js';
import {change, request, segment} from '../real/api.js';
import {watchInvocation} from './tess-events.js';
import {tessActivity} from '../core/tess-cube.js';
import {tessStatus} from './tess-status.js';
import {tessRoutingApi} from './tess-routing.js';

export const MODEL_POLICY = 'default';
export const MAX_OUTPUT_TOKENS = 1024;
export const UNAVAILABLE = phrase('Tess is not available in this installation: no AI model is set up. Ask a workspace admin to turn it on in Settings › Workspace admin › Tess.');
export const PROVIDER_FAILED = phrase('The AI model did not answer. Try again in a moment.');
export const LIMIT_TEXT = phrase('Tess reached its usage limit for now. Try again in a moment.');
export const NOT_ALLOWED_TEXT = phrase('You do not have permission to use Tess for this.');
export const MISCONFIGURED = phrase('Tess is not set up correctly: the AI provider key or address was refused.');
// What a person sees for each kind of failure, so the screens never show a raw status.
export const KINDS = Object.freeze({unavailable: UNAVAILABLE, provider: PROVIDER_FAILED, limit: LIMIT_TEXT, denied: NOT_ALLOWED_TEXT, config: MISCONFIGURED});
const PATHS = {
  'notebook.generate': '/v1/tess/notebook/generate',
  'sql.generate': '/v1/tess/sql/generate', 'sql.explain': '/v1/tess/sql/explain', 'sql.fix': '/v1/tess/sql/fix',
  'catalog.describe': '/v1/tess/catalog/describe', 'catalog.ask': '/v1/tess/catalog/ask', 'dashboard.widget': '/v1/tess/dashboard/widget',
};
const base = () => ({modelPolicy: MODEL_POLICY, maxOutputTokens: MAX_OUTPUT_TOKENS});
const datasets = list => (Array.isArray(list) ? list : []).filter(ref => ref?.kind === 'dataset').slice(0, 16);
const text = (value, max, what) => {
  const result = String(value ?? '').trim();
  if (!result) throw new Error(phrase`Enter ${what}.`);
  if (result.length > max) throw new Error(phrase`${what[0].toUpperCase() + what.slice(1)} can have at most ${max} characters.`);
  return result;
};

// Request bodies (TessSqlGenerateRequest and the others).
export const bodies = {
  notebook: ({prompt, language, cellSource = '', neighbors = [], datasets: refs}) => {
    if (!['python', 'sql'].includes(language) || typeof cellSource !== 'string' || cellSource.length > 16000) throw new Error(phrase('The cell cannot be sent to Tess.'));
    return {...base(), prompt: text(prompt, 16000, phrase('what you want')), language, cellSource, neighbors: neighbors.slice(-8).map(cell => ({language: cell.language, source: String(cell.source).slice(0, 4000)})), datasets: datasets(refs)};
  },
  generate: ({prompt, datasets: refs, execute}) => ({...base(), prompt: text(prompt, 16000, phrase('what you want')), datasets: datasets(refs), ...(execute ? {execute: true} : {})}),
  explain: ({sql, datasets: refs}) => ({...base(), sql: text(sql, 16000, 'a query'), datasets: datasets(refs)}),
  fix: ({sql, error, datasets: refs}) => ({...base(), sql: text(sql, 16000, 'a query'), error: text(error, 8000, 'the error'), datasets: datasets(refs)}),
  describe: ({dataset, columns}) => {
    if (dataset?.kind !== 'dataset') throw new Error(phrase('This table has no dataset to describe.'));
    const names = Array.isArray(columns) ? [...new Set(columns)].slice(0, 256) : [];
    return {...base(), dataset, ...(names.length ? {columns: names} : {})};
  },
  describeObject: ({kind, id}) => {
    if (!['catalog', 'schema', 'dataset', 'column'].includes(kind) || !id) throw new Error(phrase('Choose what to describe.'));
    return {...base(), kind, id};
  },
  ask: ({dataset, resultId, prompt}) => {
    if (dataset?.kind !== 'dataset') throw new Error(phrase('This table has no dataset to ask about.'));
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(String(resultId ?? ''))) throw new Error(phrase('Load the sample data first; the question is about that sample.'));
    return {...base(), dataset, resultId, prompt: text(prompt, 16000, 'a question')};
  },
  widget: ({prompt, datasets: refs, currentWidget}) => ({...base(), prompt: text(prompt, 16000, phrase('what you want')), datasets: datasets(refs), ...(currentWidget ? {currentWidget} : {})}),
};

// The words of a refused call. `kind` is one of unavailable (off, no model), config (key or address refused), provider (the model failed),
// limit (429), denied (no permission) or other; admins get a link to the settings for unavailable, config and provider.
// DAT-338: the model is too small for the question plus what Tess senses with it; access has nothing to do with it.
export const CONTEXT_TOO_LARGE = phrase('This is too long for the AI model Tess is using. Ask something shorter or start a new chat. If short questions fail too, ask a workspace admin to choose a model with a larger context window.');
// The policy has no usable model (offline provider, old version): a setup problem, not the person's access, and not "no model at all".
export const MODEL_UNAVAILABLE = phrase('Tess cannot use the AI model chosen for it right now. Ask a workspace admin to check the model and its provider in Settings › Workspace admin › Tess.');
const MODEL_FAILURES = {model_unavailable: 'config', model_misconfigured: 'config', model_failed: 'provider'};
export function tessError(error) {
  if (!error || typeof error.status !== 'number') return error instanceof Error ? error : new Error(phrase('The assistant did not answer.'));
  const field = name => error.details?.some(item => item.field === name);
  let kind = 'other', text;
  if (error.status === 429) kind = 'limit';
  else if (error.code === 'context_too_large' || field('routing.context')) text = CONTEXT_TOO_LARGE;
  else if (MODEL_FAILURES[error.code]) { kind = MODEL_FAILURES[error.code]; if (error.code === 'model_unavailable') text = MODEL_UNAVAILABLE; }
  else if (error.status === 403) kind = field('routing') ? 'unavailable' : 'denied';
  else if (error.code === 'capability_unsupported' && !error.details?.length) text = phrase('Tess answered in a format it could not use. Ask again.');
  else if (error.status === 404 || error.code === 'capability_unsupported') kind = 'unavailable';
  else if (error.status === 503) kind = field('credential') || field('endpoint') || field('configuration') ? 'config' : field('routing') ? 'provider' : 'unavailable';
  else if (error.status >= 500) kind = 'provider';
  else if (error.status === 400 && field('model.output')) text = phrase("Tess's answer came back in a format it couldn't read. Try again.");
  else if (error.status === 400) text = phrase('Tess could not use this request. Shorten it and try again.');
  else if (error.status === 409) text = phrase('This question was interrupted. Ask again.');
  else if (error.status === 422) text = phrase('Tess cannot answer this with the data it was given.');
  return Object.assign(new Error(text || KINDS[kind] || error.message), {status: error.status, code: error.code, kind, unavailable: ['unavailable', 'config'].includes(kind)});
}

const expect = (operation, value) => {
  if (value?.operation !== operation || typeof value.answer !== 'string' || !value.payload || typeof value.payload !== 'object') throw new Error(phrase('The assistant returned an incompatible answer.'));
  return value;
};
// DAT-175: with Prefer: respond-async the server returns 202 and the screen follows the invocation by events (SSE of T2); at the end reads the answer
// in GET /v1/tess/assistant-responses/{id}. If the 202 does not come (old server, 200), the synchronous answer always goes.
const sleep = (ms, signal) => new Promise((resolve, reject) => { const t = setTimeout(resolve, ms); signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), {name: 'AbortError'})); }, {once: true}); });
export async function assistantRequest(path, body, {signal, onProgress, deadlineMs = 130000} = {}, io = {change, request, watchInvocation, sleep}) {
  const accepted = await io.change(path, {method: 'POST', body, signal, fresh: true, prefer: 'respond-async'});
  if (accepted.status !== 202) return accepted.body;
  const answerId = accepted.body?.assistantResponseId, invocationId = accepted.body?.invocation?.ref?.id;
  if (typeof answerId !== 'string') throw new Error(phrase('The assistant returned an incompatible answer.'));
  onProgress?.({kind: 'accepted'});
  if (invocationId) {
    // SSE only follows; if it fails, repeated reading of the response (below) shows the same durable state.
    try { await io.watchInvocation(invocationId, {signal, onEvent: event => onProgress?.({kind: 'event', event}), onDelta: delta => onProgress?.({kind: 'delta', delta})}); }
    catch (error) { if (error?.name === 'AbortError' || signal?.aborted || error?.status === 401) throw error; }
  }
  const until = Date.now() + deadlineMs;
  for (let delay = 200; ; delay = Math.min(2000, delay * 2)) {
    try {
      const page = (await io.request('/v1/tess/assistant-responses/' + segment(answerId), {signal})).body;
      if (page?.items?.[0]) return invocationId ? {...page.items[0], invocationId} : page.items[0];
    } catch (error) {
      // 503/409: the invocation has not yet closed the receipt; any other refusal is the response of the operation.
      if (![409, 503].includes(error?.status)) throw error;
    }
    if (Date.now() >= until) throw Object.assign(new Error('timeout'), {status: 409, code: 'invalid_transition'});
    await io.sleep(delay, signal);
  }
}
async function ask(operation, body, options = {}) {
  const {signal, onProgress} = typeof options?.aborted === 'boolean' ? {signal: options} : (options ?? {});
  tessActivity.begin();
  try {
    const value = expect(operation, await assistantRequest(PATHS[operation], body, {signal, onProgress})); tessStatus.set('on');
    // ADR-27: which model answered. It lives on the invocation receipt; a failure here never hides the answer.
    if (value.invocationId) { try { value.routing = await tessRoutingApi.answerRouting(value.invocationId, signal); } catch (error) { if (error?.name === 'AbortError') throw error; } }
    return value;
  }
  catch (error) { const mapped = tessError(error); if (mapped.kind === 'unavailable') tessStatus.set('off'); throw mapped; }
  finally { tessActivity.end(); }
}

export const tessApi = {
  generateNotebook: (input, options = {}) => ask('notebook.generate', bodies.notebook(input), options),
  generateSql: (input, options = {}) => ask('sql.generate', bodies.generate(input), options),
  explainSql: (input, options = {}) => ask('sql.explain', bodies.explain(input), options),
  fixSql: (input, options = {}) => ask('sql.fix', bodies.fix(input), options),
  describe: (input, options = {}) => ask('catalog.describe', bodies.describe(input), options),
  askSample: (input, options = {}) => ask('catalog.ask', bodies.ask(input), options),
  // Description of a catalog or a schema (kind + id), or of a table's columns when the answer carries them.
  describeObject: (input, options = {}) => ask('catalog.describe', bodies.describeObject(input), options),
  widget: (input, options = {}) => ask('dashboard.widget', bodies.widget(input), options),
};
