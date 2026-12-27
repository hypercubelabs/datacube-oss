// Stop in call stop: any step not yet terminal of the message (in progress, approval) turns `failed`; the terminals stay as they are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { closePartial } from '../../src/global.ts';

const ref = (kind: string, id: string, version = 'r1') => ({ tenantId: 't', workspaceId: 'w', kind, id, version });
const base = { startedAt: '2026-11-02T10:00:00.000Z', durationMs: 0, sources: [] };
test('closePartial closes every non-terminal step and preserves the terminals and propose_action', async () => {
  const conversation: any = {
    ref: ref('conversation', 'c1'), agent: ref('agent', 'a1', '1'), subjectId: 'u', instructionVersion: 'v1', state: 'active', revision: 1, contentRevision: 1,
    messages: [{ id: 'm1', role: 'user', content: 'oi', invocation: null, sources: [] },
      { id: 'm2', role: 'assistant', content: '', invocation: ref('model-invocation', 'inv1', 'v1'), sources: [], steps: [
        { ...base, kind: 'tool', title: 'a', state: 'running' }, { ...base, kind: 'tool', title: 'b', state: 'awaiting_approval' },
        { ...base, kind: 'tool', title: 'd', state: 'done' }, { ...base, kind: 'tool', title: 'e', state: 'failed' }, { ...base, kind: 'tool', title: 'f', state: 'running', toolName: 'propose_action' }] }],
  };
  let saved: any;
  const store: any = { conversation: async () => conversation, saveConversation: async (_s: unknown, _i: unknown, next: unknown) => { saved = next; } };
  await closePartial(store, {} as any, {} as any, 'c1', 'inv1', 'Stopped');
  const states = saved.messages[1].steps.map((s: any) => s.state);
  assert.deepEqual(states, ['failed', 'failed', 'done', 'failed', 'running']);
});
