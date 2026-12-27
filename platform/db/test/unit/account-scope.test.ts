// DAT-248 / ADR-28: the scope output restores app.workspace_id in error, nesting and competing sisters in the same session (the
// revision of #774 proved that two overlapping sisters left RLS off until the end of the transaction).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { withAccountScope, withWorkspaceScope } from '../../src/account-scope.ts';
import type { TenantSession } from '../../src/tenant.ts';

// False session with the same contract of the local GUC: reads and records a single value, with delay to intermediate sisters.
function fakeSession(initial: string) {
  const state = { value: initial, seen: [] as string[] };
  const session = {
    tenantId: 't', subject: null,
    async query(text: string, values?: unknown[]) {
      await sleep(Math.random() * 3);
      if (text.includes('set_config')) state.value = String(values?.[0] ?? '');
      if (text.includes('current_setting')) return { rows: [{ v: state.value }] };
      return { rows: [] };
    },
  } as unknown as TenantSession;
  const probe = async () => { state.seen.push((await session.query<{ v: string }>("SELECT current_setting('app.workspace_id', true) AS v")).rows[0]!.v); };
  return { session, state, probe };
}

test('competing sisters in the same session do not lose the original value', async () => {
  for (let round = 0; round < 20; round++) {
    const { session, state, probe } = fakeSession('ws-2');
    await Promise.all([
      withAccountScope(session, async () => { await probe(); await sleep(2); await probe(); }),
      withAccountScope(session, async () => { await sleep(1); await probe(); }),
      withWorkspaceScope(session, 'ws-9', async () => { await probe(); }),
    ]);
    assert.equal(state.value, 'ws-2');
  }
});

test('sister entering another and ending after does not leave setting zeroed (if proved in revision)', async () => {
  const { session, state } = fakeSession('ws-2');
  let openA!: () => void, openB!: () => void;
  const gateA = new Promise<void>(r => { openA = r; }), gateB = new Promise<void>(r => { openB = r; });
  const a = withAccountScope(session, () => gateA);
  while (state.value !== '') await sleep(1); // A already zeroed the setting
  const b = withAccountScope(session, () => gateB);
  await sleep(5);
  openA(); await a;
  openB(); await b;
  assert.equal(state.value, 'ws-2');
});

test('Each sister sees the value itself from beginning to end', async () => {
  const { session } = fakeSession('ws-2');
  const read = async () => (await session.query<{ v: string }>("SELECT current_setting('app.workspace_id', true) AS v")).rows[0]!.v;
  const [a, b] = await Promise.all([
    withWorkspaceScope(session, 'ws-a', async () => { const x = await read(); await sleep(3); return [x, await read()]; }),
    withWorkspaceScope(session, 'ws-b', async () => { const x = await read(); await sleep(1); return [x, await read()]; }),
  ]);
  assert.deepEqual(a, ['ws-a', 'ws-a']);
  assert.deepEqual(b, ['ws-b', 'ws-b']);
});

test('nested direct wheel (without locking) and restores the value of the parent', async () => {
  const { session, state } = fakeSession('ws-2');
  const inner = await withWorkspaceScope(session, 'ws-x', async () => {
    const got = await withAccountScope(session, async () => state.value);
    assert.equal(state.value, 'ws-x');
    return got;
  });
  assert.equal(inner, '');
  assert.equal(state.value, 'ws-2');
});

test('fn error restores value and propagates error', async () => {
  const { session, state } = fakeSession('ws-2');
  await assert.rejects(withAccountScope(session, async () => { throw new Error('falhou'); }), /falhou/);
  assert.equal(state.value, 'ws-2');
  // the session was released: the next exit is not stuck
  assert.equal(await withAccountScope(session, async () => 'ok'), 'ok');
});
