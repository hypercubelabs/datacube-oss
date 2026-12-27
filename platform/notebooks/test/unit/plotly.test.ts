// DAT-248 (E6-19, SET-07): Plotly figure on output of Python cell. Harness recognizes the figure by Jupyter display protocol
// (application/vnd.plotly.v1+json) and returns date and layout; the envelope only accepts the figure coming from notebook cell.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Refusal } from '@datacube/contracts-ts';
import { envelope } from '../../src/model.ts';
import { pythonSource } from '../../src/python.ts';

const figure = { data: [{ type: 'bar', x: ['jan', 'fev'], y: [3, 5] }], layout: { title: { text: 'Retiradas' } } };

test('envelope: Plotly figure only in notebook cell, closed (without text or table attached)', () => {
  const value = { format: 'datacube.notebook.v1', failed: false, outputs: [{ kind: 'plotly', figure, truncated: false }] };
  assert.deepEqual(envelope(value, { figures: true }), value);
  assert.throws(() => envelope(value), Refusal);
  assert.throws(() => envelope({ ...value, outputs: [{ kind: 'plotly', figure, text: 'x', truncated: false }] }, { figures: true }), Refusal);
  assert.throws(() => envelope({ ...value, outputs: [{ kind: 'plotly', truncated: false }] }, { figures: true }), Refusal);
  assert.throws(() => envelope({ ...value, outputs: [{ kind: 'plotly', figure: { ...figure, frames: [] }, truncated: false }] }, { figures: true }), Refusal);
  assert.throws(() => envelope({ ...value, outputs: [{ kind: 'text', text: 'x', figure, truncated: false }] }, { figures: true }), Refusal);
});

const run = (source: string) => {
  const harness = `${pythonSource(source)}\nimport json\ndef read_dataset(name):\n    raise KeyError(name)\niter_dataset = read_dataset\nprint(json.dumps(main({}, {})))\n`;
  const done = spawnSync('python3', ['-I', '-c', harness], { encoding: 'utf8', timeout: 20000 });
  assert.equal(done.status, 0, done.stderr);
  return JSON.parse(done.stdout.trim().split('\n').at(-1)!) as { failed: boolean; outputs: Array<Record<string, unknown>> };
};

test('harness: display(fig) and the last expression draw the picture; the rest continues text', { skip: spawnSync('python3', ['--version']).status !== 0 }, () => {
  const fig = `class Fig:\n    def _repr_mimebundle_(self, include=None, exclude=None):\n        return {'application/vnd.plotly.v1+json': ${JSON.stringify(figure)}, 'text/html': '<div></div>'}\n`;
  const shown = run(`${fig}display(Fig())\nprint('ok')\nFig()`);
  assert.equal(shown.failed, false);
  assert.deepEqual(shown.outputs, [{ kind: 'text', text: 'ok\n', truncated: false }, { kind: 'plotly', figure, truncated: false }, { kind: 'plotly', figure, truncated: false }]);
  assert.deepEqual(envelope({ format: 'datacube.notebook.v1', ...shown }, { figures: true }).outputs.length, 3);
  // Without Plotly's key, or with date out of format, it is not a figure: it becomes text as before.
  const other = run(`class Html:\n    def _repr_mimebundle_(self, include=None, exclude=None):\n        return {'text/html': '<b>x</b>'}\n    def __repr__(self):\n        return 'Html()'\nclass Bad:\n    def _repr_mimebundle_(self, include=None, exclude=None):\n        return {'application/vnd.plotly.v1+json': {'data': 'x'}}\n    def __repr__(self):\n        return 'Bad()'\ndisplay(Html())\nBad()`);
  assert.deepEqual(other.outputs, [{ kind: 'text', text: 'Html()', truncated: false }, { kind: 'text', text: 'Bad()', truncated: false }]);
  // NaN is not JSON: the picture with NaN falls into text instead of breaking the envelope.
  const nan = run(`class Nan:\n    def _repr_mimebundle_(self, include=None, exclude=None):\n        return {'application/vnd.plotly.v1+json': {'data': [{'y': [float('nan')]}]}}\n    def __repr__(self):\n        return 'Nan()'\nNan()`);
  assert.deepEqual(nan.outputs, [{ kind: 'text', text: 'Nan()', truncated: false }]);
});
