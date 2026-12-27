// DAT-178 T6: Monitor and Benchmark of a Tess Agent on the real API. Pure builders and error mapping, checked against the v1 schemas by the tests.
import {phrase} from '../core/i18n.js';
export const RANGES = ['1d', '7d'], RATINGS = ['all', 'good', 'bad', 'none'], STATUSES = ['all', 'ok', 'fallback', 'error'];
export const MAX_CASES_PER_RUN = 20;

export function healthPath(id, {range = '7d', rating = 'all', status = 'all'} = {}) {
  if (!RANGES.includes(range) || !RATINGS.includes(rating) || !STATUSES.includes(status)) throw new Error(phrase('Choose a valid filter.'));
  return `/v1/tess-agents/${id}/health?range=${range}&rating=${rating}&status=${status}`;
}
/** A case written by hand: the question, and a reference SQL if the person has one. */
export function manualCaseBody(form) {
  const question = String(form?.question ?? '').trim(), sql = String(form?.expected ?? '').trim();
  if (!question) throw new Error(phrase('Write the question first.'));
  if (question.length > 4000) throw new Error(phrase('The question is too long.'));
  if (sql.length > 32000) throw new Error(phrase('The reference SQL is too long.'));
  return {question, referenceSql: sql || null};
}
/** A case from a rating: the server reads the question from the rated message, so only the ids travel. */
export const ratingCaseBody = (conversationId, messageId) => {
  if (!conversationId || !messageId) throw new Error(phrase('This response cannot become a benchmark.'));
  return {conversationId, messageId};
};
/** Cases to run: the ones picked, or all (null). A run takes at most 20 cases. */
export function runBody(ids) {
  if (ids === null) return {caseIds: null};
  if (!ids.length) throw new Error(phrase('Choose at least one benchmark.'));
  if (ids.length > MAX_CASES_PER_RUN) throw new Error(phrase`A run takes at most ${MAX_CASES_PER_RUN} benchmarks.`);
  return {caseIds: ids};
}
export function errorText(error) {
  if (error?.status === 403) return phrase('Only people who manage this agent can see Monitor and Benchmark.');
  if (error?.status === 409 && error.details?.[0]?.field === 'caseIds') return phrase('A benchmark run is already in progress for this agent.');
  if (error?.status === 409) return phrase('This response has no rating yet, so it cannot become a benchmark.');
  if (error?.status === 429) return phrase('This agent already has the maximum number of benchmarks.');
  return error?.message || phrase('The request was not confirmed. Try again.');
}
