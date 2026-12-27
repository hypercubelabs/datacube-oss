// DAT-64: Specialized projection of Automation(kind=alert); without changing the generic contract.
import { obj, ref, str, en, int, id, time, nullable, arr, literal, bool } from './common.mjs';
const query = { ...obj({ tenantId: id, workspaceId: id, kind: literal('query'), id, version: { type: 'string', pattern: '^[1-9][0-9]{0,9}$' } }) };
// DAT-277 (ALR-08): aggregates the column in all rows of the result before comparing ("First row" is the first line, as before).
const aggregation = en('first', 'sum', 'count', 'count_distinct', 'avg', 'median', 'min', 'max', 'stddev');
// DAT-277 (ALR-12): status when the result comes empty ("If query result is empty, set status to"); without the field it is worth error.
const emptyResultState = en('ok', 'triggered', 'error');
const runAsKind = en('human', 'service');
// R2A (ALR-15): Editor result tabs (Add result tab), the same views of the query saved; saved with alert.
const resultTabs = arr(ref('QueryVisualization'), 0, 20);
const versionFields = { name: str(200), sql: str(100000), query, condition: ref('AlertCondition'), schedule: ref('AlertSchedule'), parameters: ref('ParameterValues'), parameterSchema: nullable(ref('InputContract')), emptyResultState, notification: ref('AlertNotification'), warehouseId: nullable(id), runAs: id, resultTabs };
export const alerts = {
  // threshold: compares with the aggregate of another column of the result ("Threshold column aggregation"); without it compares with value (Static Value).
  AlertCondition: obj({ column: id, operator: en('>', '<', '=', '!=', '>=', '<=', 'is_null', 'is_not_null', 'changed'), value: nullable(ref('TypedValue')), aggregation, threshold: obj({ column: id, aggregation }) }, ['aggregation', 'threshold']),
  // Two forms: range (intervalSeconds + startAt) or reference Quartz calendar (quartzCron + timezone IANA), used by Month and "Show cron syntax".
  AlertSchedule: obj({ intervalSeconds: int(60, 31536000), startAt: time, quartzCron: { type: 'string', minLength: 9, maxLength: 120, pattern: '^[0-9*?/,\\- A-Za-z#]+$' }, timezone: str(64) }, ['intervalSeconds', 'startAt', 'quartzCron', 'timezone']),
  // DAT-277 (ALR-10/11/13/14): warning destinations, frequency (Once, Always, At most every), warning on the return to OK and own model.
  // R2A (ALR-10): users are people of workspace (subjectId), warned by e-mail of the registration, as the users of Notify of the reference.
  AlertNotification: obj({ frequency: en('once', 'always', 'at_most'), retriggerSeconds: int(60, 2592000), notifyOnOk: bool, destinations: { ...arr(id, 0, 20), uniqueItems: true }, users: { ...arr(id, 0, 20), uniqueItems: true }, template: nullable(obj({ subject: str(200), body: str(4000) })) }, ['retriggerSeconds', 'notifyOnOk', 'destinations', 'users', 'template']),
  // As in the alerts of the reference, SQL is from the alert itself: the server guards you in an internal query (prefix reserved),
  // which never appears in Queries, Drafts, Workspace, Recents or search. `query` in Alert is this query, with fixed version.
  AlertRequest: obj({ name: str(200), sql: str(100000), context: ref('SqlContext'), condition: ref('AlertCondition'), schedule: ref('AlertSchedule'), parameters: ref('ParameterValues'), parameterSchema: ref('InputContract'), budget: ref('Budget'), parentId: id, emptyResultState, notification: ref('AlertNotification'), warehouseId: id, runAs: id, resultTabs }, ['context', 'parentId', 'parameterSchema', 'emptyResultState', 'notification', 'warehouseId', 'runAs', 'resultTabs']),
  // DAT-248 (E6-22): Legacy alerts (about saved query) have been retired; the installation converts those that existed into own SQL alerts (installation
  // bootstrap) and there is no more creation route. `query` on AlertUpdate and `legacy` on Alert are left only for one that could not be converted.
  // DAT-277: Warning edition (PATCH with If-Match). Only fields sent change; each edit becomes a version in the alert history.
  // sql only applies for alert with own SQL; query (another query saved or version) only for legacy alert. warehouseId null returns to the default computer.
  // The name changes by Rename of Workspace (a font only for the item name).
  AlertUpdate: { ...obj({ sql: str(100000), context: ref('SqlContext'), query, condition: ref('AlertCondition'), schedule: ref('AlertSchedule'), parameters: ref('ParameterValues'), parameterSchema: nullable(ref('InputContract')), emptyResultState, notification: ref('AlertNotification'), warehouseId: nullable(id), runAs: id, resultTabs }, ['sql', 'context', 'query', 'condition', 'schedule', 'parameters', 'parameterSchema', 'emptyResultState', 'notification', 'warehouseId', 'runAs', 'resultTabs']), minProperties: 1 },
  // Editor SQL execution before the alert exists (Run all): run exits as POST /v1/queries and result in GET /v1/results/{run id}.
  AlertPreviewRequest: obj({ sql: str(100000), context: ref('SqlContext'), parameterSchema: ref('InputContract'), parameters: ref('ParameterValues'), warehouseId: id }, ['context', 'parameterSchema', 'parameters', 'warehouseId']),
  // DAT-277 (ALR-09): Test condition evaluates the condition about the result of a run that the person can read (the Run all) by the same evaluator on the schedule.
  AlertConditionTest: obj({ run: id, condition: ref('AlertCondition'), emptyResultState }, ['emptyResultState']),
  AlertConditionResult: obj({ status: en('ok', 'triggered', 'error'), value: nullable(ref('TypedValue')), threshold: nullable(ref('TypedValue')), rows: int(0), errorCode: nullable(en('invalid_result')) }),
  AlertCommand: obj({}),
  Alert: obj({ ref: ref('ResourceRef'), kind: literal('alert'), name: str(200), query, sql: str(100000), condition: ref('AlertCondition'), schedule: ref('AlertSchedule'), parameters: ref('ParameterValues'), parameterSchema: nullable(ref('InputContract')), budget: ref('Budget'), ownerSubjectId: id, state: en('enabled', 'paused'), status: nullable(en('ok', 'triggered', 'error')), revision: int(1), nextEvaluationAt: time, createdAt: time, updatedAt: time, legacy: bool, emptyResultState, notification: ref('AlertNotification'), warehouseId: nullable(id), runAs: id, runAsKind, evaluated: bool, resultTabs }, ['parameterSchema', 'updatedAt', 'legacy', 'emptyResultState', 'notification', 'warehouseId', 'runAs', 'runAsKind', 'evaluated', 'resultTabs']),
  AlertHistory: obj({ id, alertId: id, scheduledAt: time, finishedAt: nullable(time), run: nullable(ref('ResourceRef')), status: en('pending', 'ok', 'triggered', 'error'), errorCode: nullable(en('access_denied', 'query_failed', 'invalid_result', 'dependency_unavailable', 'evaluation_expired', 'query_in_trash', 'table_not_found')),
    // R2A (ALR-10): users is the e-mail of each notified person (a delivery to all, by SMTP of a e-mail destination released to the owner).
    notification: nullable(obj({ channel: literal('product'), recordedAt: time, event: en('triggered', 'ok'), destinations: arr(obj({ destinationId: id, deliveryId: nullable(id), errorCode: nullable(en('not_found', 'quota_exceeded', 'dependency_unavailable')) }), 0, 20),
      users: arr(obj({ subjectId: id, deliveryId: nullable(id), errorCode: nullable(en('not_found', 'quota_exceeded', 'dependency_unavailable')) }), 0, 20) }, ['event', 'destinations', 'users'])) }),
  AlertPage: obj({ items: arr(ref('Alert'), 0, 200), nextCursor: nullable(str(512)) }),
  AlertHistoryPage: obj({ items: arr(ref('AlertHistory'), 0, 200), nextCursor: nullable(str(512)) }),
  // DAT-277 (ALR-06): Version history of the editor; a version by creation, editing or restoration, with whom you saved and when.
  AlertVersion: obj({ version: int(1), alertId: id, ...versionFields, savedBy: id, savedAt: time }, ['parameterSchema', 'emptyResultState', 'notification', 'warehouseId', 'runAs', 'resultTabs']),
  AlertVersionPage: obj({ items: arr(ref('AlertVersion'), 0, 100), nextCursor: nullable(str(512)) }),
};
