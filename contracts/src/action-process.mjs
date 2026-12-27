// DAT-270 (front ANL, ANL-03): Actions process over objects of a type, the Vertex Process tab. As in Palantir Foundry process mining:
// each object of the type is one case, each Action applied to it is an event (when it was applied); the steps are the following:
// Actions, the passages are "one Action followed by another in the same object" and the variants are the complete sequences per object.
// I handle the executions applied (GET /v1/action-invocations?type=...), with the same authorization: only what you read can enter.
import { arr, bool, id, int, nullable, obj, str, time } from './common.mjs';

export const PROCESS_EXECUTION_LIMIT = 500;
const seconds = int(0, Number.MAX_SAFE_INTEGER);
export const schemas = {
  ActionProcess: obj({
    type: id,
    since: nullable(time),
    executions: int(0, PROCESS_EXECUTION_LIMIT),
    events: int(0),
    cases: int(0),
    truncated: bool,
    firstAt: nullable(time),
    lastAt: nullable(time),
    steps: arr(obj({ action: id, name: str(256), events: int(1), cases: int(1), starts: int(0), ends: int(0), avgSecondsFromPrevious: nullable(seconds) }), 0, 1000),
    transitions: arr(obj({ from: id, to: id, count: int(1), cases: int(1), avgSeconds: seconds }), 0, 10000),
    variants: arr(obj({ path: arr(id, 1, 1000), cases: int(1), avgSeconds: seconds }), 0, 50),
    variantCount: int(0),
  }),
};
export const examples = {
  ActionProcess: {
    type: 'Emprestimo', since: null, executions: 3, events: 3, cases: 2, truncated: false, firstAt: '2026-11-01T10:00:00Z', lastAt: '2026-11-02T10:00:00Z',
    steps: [{ action: 'registrar-emprestimo', name: 'Registrar empréstimo', events: 2, cases: 2, starts: 2, ends: 1, avgSecondsFromPrevious: null }, { action: 'devolver', name: 'Devolver', events: 1, cases: 1, starts: 0, ends: 1, avgSecondsFromPrevious: 86400 }],
    transitions: [{ from: 'registrar-emprestimo', to: 'devolver', count: 1, cases: 1, avgSeconds: 86400 }],
    variants: [{ path: ['registrar-emprestimo'], cases: 1, avgSeconds: 0 }, { path: ['registrar-emprestimo', 'devolver'], cases: 1, avgSeconds: 86400 }],
    variantCount: 2,
  },
};
export const rejected = [
  { schema: 'ActionProcess', name: 'ActionProcess-extra', data: { ...examples.ActionProcess, extra: true } },
  { schema: 'ActionProcess', name: 'ActionProcess-variant-vazia', data: { ...examples.ActionProcess, variants: [{ path: [], cases: 1, avgSeconds: 0 }] } },
];
export const endpoints = [['get', '/v1/action-process', 'acoes', 'ActionProcess']];
export function decorateOperation(method, path, op) {
  if (path !== '/v1/action-process') return;
  op['x-implementation-status'] = 'implemented';
  op.parameters.push(
    { name: 'type', in: 'query', required: true, schema: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,31}$' }, description: 'Object type: each object of it is a case. It requires reading the type; without reading or nonexistent is 404.' },
    { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time', pattern: 'Z$' }, description: 'Inclusive UTC instante; only executions applied from it.' },
  );
  op.description = `Actions process on objects of a type (Vertex Process tab): calculated steps, passages and variants of the applied executions that those who read can see (the same GET /v1/action-invocations?type=). Counts the latest ${PROCESS_EXECUTION_LIMIT} executions; in addition, truncated=true. No execution, empty steps.`;
}
