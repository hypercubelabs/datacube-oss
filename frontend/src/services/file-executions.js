// Run of a workspace file (.py or .sql) through the real API, as in the reference product: POST /v1/files/{id}/executions starts it (202),
// GET .../executions/{executionId} is the monitor with the outputs, POST .../cancel stops it. Only the person who started a run reads it.
import {request, change, segment} from '../real/api.js';

const base = fileId => `/v1/files/${segment(fileId)}/executions`;
/** Body of the run: the revision the editor shows (409 when the saved file changed) and the command-line arguments of a .py. */
export function fileRunBody({revision, parameters} = {}) {
  const body = {};
  if (Number.isInteger(revision) && revision > 0) body.revision = revision;
  if (Array.isArray(parameters) && parameters.length) body.parameters = parameters.map(String);
  return body;
}
export const isTerminal = state => ['succeeded', 'failed', 'canceled', 'expired'].includes(state);
export const fileExecutions = {
  async start(fileId, options) { return (await change(base(fileId), {body: fileRunBody(options), fresh: true})).body; },
  async get(fileId, executionId, signal) { return (await request(`${base(fileId)}/${segment(executionId)}`, {signal})).body; },
  async stop(fileId, executionId) { return (await change(`${base(fileId)}/${segment(executionId)}/cancel`, {body: {}, fresh: true})).body; },
};
/** Last run of each open file (resource id -> {status, execution, error}); the editor shows it below the file. */
export const fileRuns = new Map();
