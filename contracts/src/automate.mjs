// DAT-132. Automate operates on objects. It specializes Automation (kind action, owner acoes) with a schedule or object change as the condition. Effects include proposing an
// Action, running a pinned Function version and notifying a destination. Automation only proposes the Action. the approval remains human, in the normal flow of Actions.
import { obj, ref, str, en, int, id, time, nullable, arr, literal, dictionary } from './common.mjs';
const semver = { type: 'string', pattern: '^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})$' };
export const automate = {
  AutomationValueSource: { oneOf: [obj({ object: literal(true) }), obj({ objectId: literal(true) }), obj({ property: id }), obj({ static: ref('TypedValue') })] },
  AutomationSchedule: { oneOf: [obj({ intervalSeconds: int(60, 31536000), startAt: time }), obj({ cron: str(128) })] },
  AutomationFilter: obj({ property: id, operator: en('eq', 'lt', 'gt', 'contains'), value: ref('TypedValue') }),
  AutomationCondition: { oneOf: [
    obj({ kind: literal('time'), schedule: ref('AutomationSchedule') }),
    obj({ kind: literal('objects'), typeId: id, filters: arr(ref('AutomationFilter'), 0, 8), trigger: en('entered', 'modified'), evaluateEverySeconds: int(60, 86400) }),
  ] },
  AutomationEffect: { oneOf: [
    obj({ kind: literal('action'), actionId: id, parameters: dictionary(ref('AutomationValueSource')) }),
    obj({ kind: literal('function'), functionId: id, version: semver, arguments: dictionary(ref('AutomationValueSource')) }),
    obj({ kind: literal('notification'), destinationId: id, label: str(80) }),
  ] },
  ObjectAutomationRequest: obj({ name: str(200), description: { type: 'string', maxLength: 1000 }, condition: ref('AutomationCondition'), effects: arr(ref('AutomationEffect'), 1, 3), maxExecutionsPerDay: int(1, 1000) }, ['description', 'maxExecutionsPerDay']),
  AutomationCommand: obj({}),
  ObjectAutomation: obj({ ref: ref('ResourceRef'), name: str(200), description: { type: 'string', maxLength: 1000 }, condition: ref('AutomationCondition'), effects: arr(ref('AutomationEffect'), 1, 3), maxExecutionsPerDay: int(1, 1000), ownerSubjectId: id, state: en('enabled', 'paused'), status: nullable(en('ok', 'triggered', 'error')), revision: int(1), nextEvaluationAt: nullable(time), lastRunAt: nullable(time), createdAt: time,archived:{type:'boolean'} }, ['description','archived']),
  ObjectAutomationPage: obj({ items: arr(ref('ObjectAutomation'), 0, 100), nextCursor: nullable(str(512)) }),
  AutomationEffectResult: obj({ index: int(0, 2), kind: en('action', 'function', 'notification'), state: en('proposed', 'running', 'succeeded', 'queued', 'delivered', 'failed', 'skipped'), summary: str(300), proposalId: nullable(id), executionId: nullable(id), deliveryId: nullable(id) }),
  AutomationRun: obj({ id, automationId: id, scheduledAt: time, startedAt: time, finishedAt: nullable(time), trigger: obj({ kind: en('time', 'object'), object: nullable(obj({ typeId: id, objectId: id, revision: int(1) })) }), status: en('running', 'succeeded', 'partial', 'failed', 'skipped'), errorCode: nullable(en('access_denied', 'dependency_unavailable', 'invalid_input', 'limit_reached', 'function_failed', 'action_unavailable')), effects: arr(ref('AutomationEffectResult'), 0, 3) }),
  AutomationRunPage: obj({ items: arr(ref('AutomationRun'), 0, 100), nextCursor: nullable(str(512)) }),
};
