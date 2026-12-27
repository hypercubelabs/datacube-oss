// What a failed, canceled or expired run says on screen: a plain English sentence, never the run id or the raw server code.
import {phrase} from '../core/i18n.js';
const BY_CODE = {
  invalid_schema: phrase('The query could not be run. Check the SQL and the tables and columns it uses.'),
  forbidden: phrase('You do not have permission to run this query.'),
  table_not_found: phrase('table_not_found: a table used here was deleted or does not exist. If it was deleted, bring it back with the UNDROP TABLE command.'),
  not_found: phrase('A table or query used here was not found or is not available to you.'),
  capability_unsupported: phrase('This query uses something the compute does not support yet.'),
  quota_exceeded: phrase('The query used more than the compute allows. Narrow it down and try again.'),
  dependency_unavailable: phrase('A service this query needs is unavailable. Try again shortly.'),
  policy_revoked: phrase('Your access changed while the query was running. Try again.'),
  snapshot_conflict: phrase('The data changed while the query was running. Run it again.'),
  query_in_trash: phrase('The query is in Trash. Restore it from Trash in Workspace to run it again.'),
  lease_expired: phrase('The compute stopped answering. Run the query again.'),
  fence_stale: phrase('The compute stopped answering. Run the query again.'),
};
// The query reads each whole table: the limit is that of the dispatcher (workers/dispatcher/src/inputs.ts, TABLE_MAX_ROWS and TABLE_MAX_BYTES).
const INPUT_TOO_LARGE = phrase('The tables in this query are too large to read at once. A query reads tables of up to 500,000 rows, 64 MB in total.');
const BY_STATE = {canceled: phrase('The query was canceled.'), expired: phrase('The query expired before it finished. Run it again.'), failed: phrase('The query failed.')};
// The engine's own words (failure.message, up to 500 characters) win over the generic sentence of the code.
export const ERROR_CLASSES = ['parse', 'binder', 'catalog', 'conversion', 'constraint', 'out_of_range', 'unsupported_type', 'invalid_parameter', 'unsupported_statement', 'invalid_input', 'result_too_large', 'function', 'other'];
export const engineMessage = failure => typeof failure?.message === 'string' && failure.message.trim() ? failure.message.trim().slice(0, 500) : null;
// Save also solves SQL tables: in a query, 404 means that a used table does not exist or is not released.
// Never the status or server code on the screen.
export const saveFailureText = (error, type) => type === 'Query' && error?.status === 404 && error.code === 'not_found' ? BY_CODE.not_found : error?.message || phrase('The server did not confirm the action.');
export function runFailureText(run, subject = 'query') {
  const exact = engineMessage(run?.failure);
  if (exact) return exact;
  if (run?.failure?.code === 'quota_exceeded' && run.failure.details?.some(detail => detail.field === 'run.inputs')) return INPUT_TOO_LARGE;
  const text = BY_CODE[run?.failure?.code] || BY_STATE[run?.state] || phrase('The query did not finish.');
  return subject === 'query' ? text : text.replace(/\bquery\b/g, subject);
}
