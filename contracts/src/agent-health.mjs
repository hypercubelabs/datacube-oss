// DAT-178 T6: Monitor and Benchmark of the agent's room (Tess Agents). Only the agent manages reads; the ACL of those who read is worth in detail (response and fonts).
import { obj, ref, str, id, arr, int, en, nullable, bool, time, decimal } from './common.mjs';
const pct = { type: 'number', minimum: 0, maximum: 100 };
export const agentHealth = {
  TessAgentHealthMetrics: obj({ questions: int(0), users: int(0), latencyP50Ms: nullable(int(0)), latencyP95Ms: nullable(int(0)), costPerQuestionUsd: nullable(decimal), costTotalUsd: nullable(decimal), errors: int(0), errorRate: pct, fallbacks: int(0), fallbackRate: pct, rated: int(0), good: int(0), bad: int(0), goodShare: nullable(pct), computeWaitP95Ms: nullable(int(0)), coldStarts: int(0), lastColdStartMs: nullable(int(0)) }),
  TessAgentHealthDay: obj({ day: str(10), questions: int(0) }),
  TessAgentHealthQuestion: obj({ id, at: time, userId: id, question: nullable(str(16000)), rating: en('good', 'bad', 'none'), status: en('ok', 'fallback', 'error'), latencyMs: nullable(int(0)), costUsd: nullable(decimal), promptVersion: nullable(str(200)), model: nullable(str(200)), computeWaitMs: nullable(int(0)), coldStart: bool, conversationId: nullable(id), messageId: nullable(id) }),
  TessAgentHealthBadRating: obj({ id, at: time, userId: id, question: str(16000), promptVersion: nullable(str(200)), model: nullable(str(200)), conversationId: id, messageId: id, inBenchmarks: bool }),
  TessAgentHealth: obj({ range: en('1d', '7d'), generatedAt: time, metrics: ref('TessAgentHealthMetrics'), daily: arr(ref('TessAgentHealthDay'), 0, 8), questions: arr(ref('TessAgentHealthQuestion'), 0, 100), questionsTotal: int(0), badRatings: arr(ref('TessAgentHealthBadRating'), 0, 50) }),
  TessAgentHealthStep: obj({ name: str(120), ms: nullable(int(0)) }),
  TessAgentHealthDetail: obj({ question: ref('TessAgentHealthQuestion'), answer: nullable(str(32768)), sql: nullable(str(32768)), sourcesHidden: bool, sourceCount: int(0, 64), steps: arr(ref('TessAgentHealthStep'), 0, 40), errorCode: nullable(str(80)) }),
  TessAgentBenchmarkCase: obj({ id, question: str(4000), referenceSql: nullable(str(32000)), source: obj({ kind: en('manual', 'rating'), askedBy: nullable(id) }), createdBy: id, createdAt: time, lastResult: nullable(en('running', 'good', 'bad', 'manual', 'error')), lastRunAt: nullable(time) }),
  TessAgentBenchmarkResult: obj({ caseId: id, question: str(4000), state: en('running', 'good', 'bad', 'manual', 'error'), generatedSql: nullable(str(32000)), errorCode: nullable(str(80)) }),
  TessAgentBenchmarkEvaluation: obj({ id, startedBy: id, startedAt: time, finishedAt: nullable(time), state: en('running', 'finished', 'interrupted'), caseCount: int(0, 20), good: int(0, 20), bad: int(0, 20), manual: int(0, 20), errors: int(0, 20), accuracy: nullable(pct), results: arr(ref('TessAgentBenchmarkResult'), 0, 20) }),
  TessAgentBenchmarks: obj({ cases: arr(ref('TessAgentBenchmarkCase'), 0, 200), evaluations: arr(ref('TessAgentBenchmarkEvaluation'), 0, 20), maxCasesPerRun: int(1, 20) }),
  TessAgentBenchmarkRequest: obj({ question: str(4000), referenceSql: nullable(str(32000)), conversationId: id, messageId: id }, ['question', 'referenceSql', 'conversationId', 'messageId']),
  TessAgentBenchmarkRunRequest: obj({ caseIds: nullable(arr(id, 1, 20)) }),
};
const problem = { $ref: '#/components/responses/Problem' };
const answer = (name, code = 200) => ({ [code]: { description: 'Resultado autorizado.', content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } }, 400: problem, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem, 429: problem, 503: problem });
export function agentHealthPaths(paths) {
  const auth = [{ sessionBearer: [] }], key = { $ref: '#/components/parameters/IdempotencyKey' }, ident = { name: 'id', in: 'path', required: true, schema: id };
  const owner = { tags: ['tess'], 'x-owner': 'tess', security: auth };
  const query = (name, values) => ({ name, in: 'query', schema: { type: 'string', enum: values } });
  const body = name => ({ required: true, content: { 'application/json': { schema: { $ref: './datacube.schema.json#/$defs/' + name } } } });
  paths['/v1/tess-agents/{id}/health'] = { get: { operationId: 'get_v1_tess_agents_id_health', ...owner, description: 'DAT-178: Real agent numbers per period (questions, latency, cost, error, plan B, notes, wait for computer) and filter questions. Only the agent manages.', parameters: [ident, query('range', ['1d', '7d']), query('rating', ['all', 'good', 'bad', 'none']), query('status', ['all', 'ok', 'fallback', 'error'])], responses: answer('TessAgentHealth') } };
  paths['/v1/tess-agents/{id}/health/questions/{responseId}'] = { get: { operationId: 'get_v1_tess_agents_id_health_questions_responseid', ...owner, description: 'DAT-178: detail of a question. The answer and the sources only come out if those who read can read the sources now; otherwise sourcesHidden and no content.', parameters: [ident, { name: 'responseId', in: 'path', required: true, schema: id }], responses: answer('TessAgentHealthDetail') } };
  paths['/v1/tess-agents/{id}/benchmarks'] = {
    get: { operationId: 'get_v1_tess_agents_id_benchmarks', ...owner, description: 'DAT-178: benchmark cases and agent executions. Only manages.', parameters: [ident], responses: answer('TessAgentBenchmarks') },
    post: { operationId: 'post_v1_tess_agents_id_benchmarks', ...owner, description: 'DAT-178: Creates a case per action of a person: optional reference question and SQL, or from an evaluated answer (conversationId and messageId). Nothing turns into a case alone.', parameters: [ident, key], requestBody: body('TessAgentBenchmarkRequest'), responses: answer('TessAgentBenchmarkCase', 201) },
  };
  paths['/v1/tess-agents/{id}/benchmark-runs'] = { post: { operationId: 'post_v1_tess_agents_id_benchmark_runs', ...owner, description: 'DAT-178: runs cases with the identity of the person who clicked (at most 20 per execution; costs model calls). Respond 201 with running in progress and it follows; follow on GET benchmarks.', parameters: [ident, key], requestBody: body('TessAgentBenchmarkRunRequest'), responses: answer('TessAgentBenchmarkEvaluation', 201) } };
}
