// Traffic gate: closes by default, says why (field and reason without the operator's message) and only opens by explicit decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GateError, closedGate, defaultGatePath, fileGate, gatePathFromEnvironment, openGate, parseGate, pendingDetails, readGate, resolvePending, serializeGate, writeGate } from '../../src/gate.ts';
import type { GatePending } from '../../src/gate.ts';

const pending: GatePending[] = [
  { field: 'deletionLedger', reason: 'required', message: 'reaplicar o ledger de exclusão (texto só do operador)' },
  { field: 'reconciliation', reason: 'required', message: 'reconciliar' },
];

test('file round trip; unopened and unopened pending are the only coherent states', () => {
  const closed = closedGate(pending, { planId: 'rp-1', now: new Date('2026-10-22T12:00:00Z') });
  assert.deepEqual(parseGate(serializeGate(closed)), closed);
  const open = openGate({ planId: 'rp-1', now: new Date('2026-10-22T12:00:00Z') });
  assert.deepEqual(parseGate(serializeGate(open)), open);
  assert.throws(() => closedGate([]), GateError);
  assert.throws(() => parseGate(JSON.stringify({ ...open, pending })), /open with pending items/);
  assert.throws(() => parseGate(JSON.stringify({ ...closed, pending: [] })), /closed without pending items/);
  assert.throws(() => parseGate(JSON.stringify({ ...closed, pending: [{ field: 'x y', reason: 'required', message: '' }] })), /invalid pending item format/);
  assert.throws(() => parseGate(JSON.stringify({ ...closed, pending: [{ field: 'ok', reason: 'talvez', message: '' }] })), /invalid pending item format/);
  assert.throws(() => parseGate('{'), /is not valid JSON/);
});

test('solve to-does never open: the last to-do only leaves by openGate', () => {
  const state = closedGate(pending);
  assert.deepEqual(resolvePending(state, ['deletionLedger']).pending.map(item => item.field), ['reconciliation']);
  assert.throws(() => resolvePending(state, ['deletionLedger', 'reconciliation']), /use openGate/);
});

test('API sees only field and reason; operator message does not exit', () => {
  assert.deepEqual(pendingDetails(pending), [{ field: 'deletionLedger', reason: 'required' }, { field: 'reconciliation', reason: 'required' }]);
});

test('fileGate closed failure: missing, unreadable or inconsistent file = closed with `gate` field; open only with open file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dc-gate-'));
  try {
    const path = join(dir, 'gate.json');
    const gate = fileGate(path, { ttlMs: 0 });
    assert.deepEqual(await gate.check(), { open: false, details: [{ field: 'gate', reason: 'required' }] });
    writeFileSync(path, '{"quebrado');
    assert.equal((await gate.check()).open, false);
    writeGate(path, closedGate(pending));
    assert.deepEqual(await gate.check(), { open: false, details: pendingDetails(pending) });
    writeGate(path, openGate());
    assert.deepEqual(await gate.check(), { open: true });
    // Open pending is inconsistent file: it is worth the most restrictive.
    writeFileSync(path, JSON.stringify({ ...openGate(), pending }));
    assert.equal((await gate.check()).open, false);
    // The recording is atomic: no temporary file left.
    writeGate(path, openGate());
    assert.deepEqual(readdirSync(dir), ['gate.json']);
    assert.equal(readGate(path).open, true);
    assert.ok(readFileSync(path, 'utf8').endsWith('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the reading is valid for a short term (it does not cost a read per request) and then it is remade', async () => {
  let reads = 0;
  let now = 1_000;
  let source = serializeGate(closedGate(pending));
  const gate = fileGate('/gate.json', { ttlMs: 1000, now: () => now, read: () => { reads += 1; return source; } });
  assert.equal((await gate.check()).open, false);
  assert.equal((await gate.check()).open, false);
  assert.equal(reads, 1);
  source = serializeGate(openGate());
  now += 500;
  assert.equal((await gate.check()).open, false, 'still within the deadline');
  now += 600;
  assert.equal((await gate.check()).open, true);
  assert.equal(reads, 2);
  // Clock that goes backwards doesn't prolong validity.
  now -= 10_000;
  await gate.check();
  assert.equal(reads, 3);
});

test('the gate is from the restored installation: the variable sends, and without it the default volume file (if any) keeps the gate in a later up', () => {
  assert.equal(gatePathFromEnvironment({ DATACUBE_RESTORE_GATE_FILE: '/outro/gate.json' }, () => false), '/outro/gate.json');
  assert.equal(gatePathFromEnvironment({}, path => path === defaultGatePath), defaultGatePath);
  assert.equal(gatePathFromEnvironment({ DATACUBE_RESTORE_GATE_FILE: '' }, path => path === defaultGatePath), defaultGatePath);
  assert.equal(gatePathFromEnvironment({}, () => false), undefined, 'normal installation: no file, no gate');
});
