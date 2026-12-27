// DAT-248 / ADR-28 (slice 3b): RLS by workspace (app.workspace_id) hides everything that is not of the workspace of identity from
// workspace-local tables. Some readings are from CONTA by definition (workspace directory, metastore administrator, platform safe).
// This is the explicit and rare output: swaps the setting during `fn` and restores the previous value in the finally, including in error.
// New use requires entry in platform/db/test/unit/account-scope-allowlist.test.ts, with motive.
//
// Competition: two SIRS exits in the same session (e.g. Promise.all) cannot overlap, otherwise the second guard as "previous" the value
// of the first and RLS would be disconnected until the end of the transaction. So each session has one time (row): sisters wait;
// a ANINHADA output (called from inside `fn`, same asynchronous context) already holds the turn and direct wheel, restoring the value of the parent.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TenantSession } from './tenant.ts';

export function withAccountScope<T>(session: TenantSession, fn: () => Promise<T>): Promise<T> {
  return withSetting(session, '', fn);
}

/** Same output, narrower: during `fn` the session sees only the given workspace (written or read explicit in another workspace of the account). */
export function withWorkspaceScope<T>(session: TenantSession, workspaceId: string, fn: () => Promise<T>): Promise<T> {
  return withSetting(session, workspaceId, fn);
}

const turns = new WeakMap<object, Promise<void>>();
const holding = new AsyncLocalStorage<ReadonlySet<object>>();

// Beware of circular wait: the time is per session. A `fn` CAN NOT wait (await) a sister exit started outside of it in the same session:
// the sister only starts when `fn` ends and `fn` only finishes when the sister responds (deadlock). Outputs inside `fn` are nested and pass directly.
async function withSetting<T>(session: TenantSession, value: string, fn: () => Promise<T>): Promise<T> {
  const held = holding.getStore();
  if (held?.has(session)) return apply(session, value, fn);
  let release!: () => void;
  const mine = new Promise<void>(resolve => { release = resolve; });
  const before = turns.get(session) ?? Promise.resolve();
  turns.set(session, before.then(() => mine));
  await before;
  try {
    return await holding.run(new Set([...(held ?? []), session]), () => apply(session, value, fn));
  } finally {
    release();
  }
}

async function apply<T>(session: TenantSession, value: string, fn: () => Promise<T>): Promise<T> {
  const previous = (await session.query<{ v: string | null }>("SELECT current_setting('app.workspace_id', true) AS v")).rows[0]?.v ?? '';
  await session.query("SELECT set_config('app.workspace_id', $1, true)", [value]);
  let failed = true;
  try {
    const result = await fn();
    failed = false;
    return result;
  } finally {
    try {
      await session.query("SELECT set_config('app.workspace_id', $1, true)", [previous]);
    } catch (error) {
      // If fn left the transaction aborted, fn error is what matters (and the entire transaction will be undone).
      if (!failed) throw error;
    }
  }
}
