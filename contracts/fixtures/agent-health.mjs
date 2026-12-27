// DAT-178 T6: Accepted and Refused examples from the Agent Monitor and Benchmark.
const at = '2026-11-02T12:00:00Z';
const metrics = { questions: 148, users: 6, latencyP50Ms: 3300, latencyP95Ms: 9800, costPerQuestionUsd: '0.049', costTotalUsd: '7.25', errors: 4, errorRate: 2.7, fallbacks: 8, fallbackRate: 5.4, rated: 52, good: 41, bad: 11, goodShare: 78.8, computeWaitP95Ms: 1800, coldStarts: 3, lastColdStartMs: 148000 };
const question = { id: 'response-1', at, userId: 'carol', question: 'Quais pedidos estão atrasados?', rating: 'bad', status: 'ok', latencyMs: 3180, costUsd: '0.041', promptVersion: 'tess.sql.generate:14', model: 'gpt-6.1-terra', computeWaitMs: 0, coldStart: false, conversationId: 'conversation-1', messageId: 'message-1' };
const result = { caseId: 'case-1', question: 'Quantos pedidos?', state: 'good', generatedSql: 'SELECT count(*) FROM orders', errorCode: null };
const evaluation = { id: 'run-1', startedBy: 'carol', startedAt: at, finishedAt: at, state: 'finished', caseCount: 1, good: 1, bad: 0, manual: 0, errors: 0, accuracy: 100, results: [result] };
const benchmarkCase = { id: 'case-1', question: 'Quantos pedidos?', referenceSql: 'SELECT count(*) FROM orders', source: { kind: 'manual', askedBy: null }, createdBy: 'carol', createdAt: at, lastResult: 'good', lastRunAt: at };
export const agentHealthExamples = {
  TessAgentHealthMetrics: metrics,
  TessAgentHealthDay: { day: '2026-11-02', questions: 18 },
  TessAgentHealthQuestion: question,
  TessAgentHealthBadRating: { id: 'response-1', at, userId: 'carol', question: question.question, promptVersion: 'tess.sql.generate:14', model: 'gpt-6.1-terra', conversationId: 'conversation-1', messageId: 'message-1', inBenchmarks: false },
  TessAgentHealth: { range: '7d', generatedAt: at, metrics, daily: [{ day: '2026-11-02', questions: 18 }], questions: [question], questionsTotal: 1, badRatings: [] },
  TessAgentHealthStep: { name: 'Run SQL', ms: 1620 },
  TessAgentHealthDetail: { question, answer: 'PED-1006 está atrasado.', sql: 'SELECT id FROM orders', sourcesHidden: false, sourceCount: 1, steps: [{ name: 'Run SQL', ms: 1620 }], errorCode: null },
  TessAgentBenchmarkCase: benchmarkCase,
  TessAgentBenchmarkResult: result,
  TessAgentBenchmarkEvaluation: evaluation,
  TessAgentBenchmarks: { cases: [benchmarkCase], evaluations: [evaluation], maxCasesPerRun: 20 },
  TessAgentBenchmarkRequest: { question: 'Quantos pedidos?', referenceSql: null },
  TessAgentBenchmarkRunRequest: { caseIds: ['case-1'] },
};
export const agentHealthRejected = Object.entries(agentHealthExamples).map(([schema, data]) => ({ name: `${schema}: propriedade desconhecida`, schema, data: { ...data, untrusted: true } }));
