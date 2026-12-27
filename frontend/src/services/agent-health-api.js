// Monitor and Benchmark of a Tess Agent through the real API (only people who manage the agent; the server answers 403 to the others).
import {phrase} from '../core/i18n.js';
import {request, change, segment} from '../real/api.js';
import {healthPath, manualCaseBody, ratingCaseBody, runBody} from './agent-health-bodies.js';

const base = id => `/v1/tess-agents/${segment(id)}`;
const check = (body, key) => { if (!body || typeof body !== 'object' || (key && !(key in body))) throw new Error(phrase('The server returned an incompatible response.')); return body; };
export const agentHealthApi = {
  async health(id, filters, signal) { return check((await request(healthPath(segment(id), filters), {signal})).body, 'metrics'); },
  async detail(id, responseId, signal) { return check((await request(`${base(id)}/health/questions/${segment(responseId)}`, {signal})).body, 'question'); },
  async benchmarks(id, signal) { return check((await request(`${base(id)}/benchmarks`, {signal})).body, 'cases'); },
  async addManual(id, form) { return check((await change(`${base(id)}/benchmarks`, {method: 'POST', body: manualCaseBody(form)})).body, 'id'); },
  async addFromRating(id, conversationId, messageId) { return check((await change(`${base(id)}/benchmarks`, {method: 'POST', body: ratingCaseBody(conversationId, messageId)})).body, 'id'); },
  async run(id, caseIds) { return check((await change(`${base(id)}/benchmark-runs`, {method: 'POST', body: runBody(caseIds), fresh: true})).body, 'id'); },
};
