import { ref, str, en, arr, int, literal, obj, id, digest, time, nullable } from './common.mjs';
import { listMetadata } from './common.mjs';
import { apps } from './apps.mjs';
const query = { ...ref('ResourceRef'), allOf: [{ type: 'object', properties: { kind: literal('query'), version: { type: 'string', pattern: '^[1-9][0-9]{0,8}$' } } }] };
// Optional position and size in the canvas grid (x and w in columns, y and h in rows).
const layout = obj({ x: int(0, 1000), y: int(0, 100000), w: int(1, 1000), h: int(1, 1000) });
const base = { id, title: str(120), query, layout };
const opt = ['layout'];
// Subscriber from an agenda (R3B, DSH-18): a workspace person or a notification destination.
const subscriber = obj({ kind: en('user', 'destination'), id });
// e-mail signature subject: a line, no control characters.
const emailSubject = { ...str(200), pattern: '^[^\\u0000-\\u001f\\u007f]+$' };
export const dashboards = {
  // The filter name is also the bind declared by the SQL query. The default value
  // is typed and can be replaced in each widget execution.
  DashboardCrossFilter: obj({column:id,filter:id}),
  DashboardFilter: obj({ column: id, type: en('string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp'), default: ref('TypedValue') }),
  DashboardWidget: { oneOf: [
    obj({ ...base, crossFilter:ref('DashboardCrossFilter'), kind: literal('table'), mapping: obj({ columns: arr(id, 1, 100) }) }, [...opt,'crossFilter']),
    obj({ ...base, kind: literal('counter'), mapping: obj({ value: id }) }, opt),
    obj({ ...base, crossFilter:ref('DashboardCrossFilter'), kind: literal('bar'), mapping: obj({ x: id, y: arr(id, 1, 10) }) }, [...opt,'crossFilter']),
    obj({ ...base, kind: literal('line'), mapping: obj({ x: id, y: arr(id, 1, 10) }) }, opt),
    obj({ ...base, kind: en('area','scatter'), mapping: obj({ x:id,y:arr(id,1,10) }) },opt),
    obj({ ...base, kind: literal('pie'), mapping: obj({ x:id,y:arr(id,1,1) }) },opt),
    obj({ ...base, kind: literal('histogram'), mapping: obj({value:id,bins:int(1,50)}) },opt),
    // Markdown text block (as in reference): no query, no mapping, no run or widget reading.
    obj({ id, title: str(120), kind: literal('text'), markdown: { type: 'string', maxLength: 20000 }, layout }, opt),
  ] },
  DashboardCanvasPage: obj({ id, title: str(120), widgets: arr(ref('DashboardWidget'), 1, 20) }),
  // parentId (optional): Workspace folder where the dashboard is born; missing = home of the owner (or without folder if it has no Home). It only goes in creation.
  // datasets (optional, Data tab): Saved dashboard queries (fixed version) other than those widgets use; none is executed when saving.
  DashboardDraftRequest: obj({ title: str(), pages: arr(ref('DashboardCanvasPage'), 1, 10), filters: arr(ref('DashboardFilter'), 0, 20), datasets: arr(query, 0, 20), parentId: id }, ['filters', 'datasets', 'parentId']),
  DashboardRenameRequest: obj({ title: str() }),
  DashboardVersion: obj({ application: ref('Application'), pages: arr(ref('DashboardCanvasPage'), 1, 10), filters: arr(ref('DashboardFilter'), 0, 20), datasets: arr(query, 0, 20), documentDigest: digest }, ['filters', 'datasets']),
  // timezone: IANA spindle where cron is read (Reference time zone). subscribers (R3B, DSH-18): who receives the notice to each update, such as
  // Subscribers of the reference: people of workspace (user, by e-mail of the registration) and notification destinations (destination: e-mail,
  // Slack, Microsoft Teams, PagerDuty or webhook). Up to 100; a destination counts as a subscriber.
  // subject (R4A, DSH-18): Custom email subject of the reference, the subject of e-mail of the signature; absent, is worth the standard subject.
  // The same way is used to create (POST) and edit (PUT, Reference Edit) the agenda.
  DashboardScheduleRequest: obj({ cron: str(128), timezone: str(64), subscribers: { ...arr(subscriber, 0, 100), uniqueItems: true }, subject: emailSubject }, ['subscribers', 'subject']),
  DashboardScheduleCommand: obj({}),
  DashboardSchedule: obj({ dashboard: ref('ResourceRef'), cron: str(128), timezone: str(64), state: en('active', 'paused'), publishedVersion: { type: 'string', pattern: '^v[1-9][0-9]{0,8}$' }, revision: int(1), nextRunAt: time, createdAt: time, subscribers: arr(subscriber, 0, 100), subject: emailSubject }, ['subscribers', 'subject']),
  // List of published dashboard schedules, such as the ListSchedules reference: empty while there is no agenda (never 404 for that).
  // canManage (R4A): the person can create, edit, pause and delete the agenda (Can edit); without it, only sign up (Subscribe, Can view).
  DashboardSchedulePage: obj({ items: arr(ref('DashboardSchedule'), 0, 1), canManage: { type: 'boolean' } }, ['canManage']),
  DashboardListItem: obj({ ...apps.Application.properties, ...listMetadata }),
  DashboardPage: obj({ items: arr(ref('DashboardListItem'), 0, 100), nextCursor: nullable(str(2048)) }),
  DashboardWidgetPage: { oneOf: [
    obj({ widgetId: id, kind: literal('counter'), value: ref('TypedValue'), nextCursor: literal(null), expiresAt: time, policyVersion: id }),
    obj({ widgetId: id, kind: en('table', 'bar', 'line','area','pie','scatter','histogram'), columns: arr(ref('LogicalColumn'), 1, 100), items: arr(arr(ref('TypedValue'), 1, 100), 0, 100), nextCursor: nullable(str(2048)), expiresAt: time, policyVersion: id }),
  ] },
};
