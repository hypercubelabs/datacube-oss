import type { TenantSession } from '@datacube/db';
import type { AssetListQuery } from '@datacube/catalog';
import { hidden } from '@datacube/catalog';
export { backfillDashboardFiles } from './workspace.ts';
export { validateDraft as validateDashboardDraft } from './model.ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { digest } from '@datacube/contracts-ts';
import type { Run } from '@datacube/contracts-ts';
import { create, change, get, remove, load, unpublish } from './documents.ts';
import { list } from './list.ts';
import { read, run } from './widgets.ts';
import { getSchedule, notificationEvent, removeSchedule, schedule, setScheduleState, setSubscription, snapshotForSubscriber, tickSchedules, updateSchedule } from './schedules.ts';
import type { DashboardsOptions, Runtime, Context } from './runtime.ts';
export type { DashboardsOptions, DashboardNotifier } from './runtime.ts';

export function createDashboardsService(options: DashboardsOptions) {
  const rt: Runtime = { ...options, now: options.now ?? (() => new Date()) };
  return {
    create: (s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: Context) => create(rt, s, i, body, key, ctx),
    get: (s: TenantSession, i: ResolvedIdentity, id: string, version: string, ctx: Context) => get(rt, s, i, id, version, ctx),
    edit: (s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, revision: number, key: string, ctx: Context) => change(rt, s, i, id, body, revision, key, 'edit', ctx),
    rename: (s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, revision: number, ctx: Context) => change(rt, s, i, id, body, revision, digest({ id, revision, op: 'rename' }), 'rename', ctx),
    publish: (s: TenantSession, i: ResolvedIdentity, id: string, revision: number, key: string, ctx: Context) => change(rt, s, i, id, null, revision, key, 'publish', ctx),
    discard: (s: TenantSession, i: ResolvedIdentity, id: string, revision: number, key: string, ctx: Context) => change(rt, s, i, id, null, revision, key, 'discard', ctx),
    unpublish: (s: TenantSession, i: ResolvedIdentity, id: string, revision: number, key: string, ctx: Context) => unpublish(rt, s, i, id, revision, key, ctx),
    remove: (s: TenantSession, i: ResolvedIdentity, id: string, revision: number, ctx: Context) => remove(rt, s, i, id, revision, ctx),
    list: (s: TenantSession, i: ResolvedIdentity, request: AssetListQuery, ctx: Context) => list(rt, s, i, request, ctx),
    setTags: async (s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, revision: number, key: string, ctx: Context) => {
      if (!await load(s, i.principal.workspaceId, id)) return hidden();
      return rt.catalog.setAssetTags(s, i, id, 'app', body, revision, key, ctx);
    },
    readWidget: (s: TenantSession, i: ResolvedIdentity, id: string, widget: string, body: unknown, ctx: Context) => read(rt, s, i, id, widget, body, ctx),
    runWidget: (s: TenantSession, i: ResolvedIdentity, id: string, widget: string, body: unknown, revision: number, key: string, ctx: Context) => run(rt, s, i, id, widget, body, revision, key, ctx),
    schedule: (s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, revision: number, key: string, ctx: Context) => schedule(rt, s, i, id, body, revision, key, ctx),
    getSchedule: (s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) => getSchedule(rt, s, i, id, ctx),
    setScheduleState: (s: TenantSession, i: ResolvedIdentity, id: string, state: 'active' | 'paused', revision: number, key: string, ctx: Context) => setScheduleState(rt, s, i, id, state, revision, key, ctx),
    removeSchedule: (s: TenantSession, i: ResolvedIdentity, id: string, revision: number, key: string, ctx: Context) => removeSchedule(rt, s, i, id, revision, key, ctx),
    updateSchedule: (s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, revision: number, key: string, ctx: Context) => updateSchedule(rt, s, i, id, body, revision, key, ctx),
    setSubscription: (s: TenantSession, i: ResolvedIdentity, id: string, subscribed: boolean, revision: number, key: string, ctx: Context) => setSubscription(rt, s, i, id, subscribed, revision, key, ctx),
    notificationEvent: (s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) => notificationEvent(rt, s, i, id, ctx),
    snapshotForSubscriber: (s: TenantSession, i: ResolvedIdentity, id: string, version: string, deliveryId: string, state: (runId: string) => Promise<Run['state']>, ctx: Context) =>
      snapshotForSubscriber(rt, s, i, id, version, deliveryId, state, ctx),
    tick: (s: TenantSession, ctx: Context) => tickSchedules(rt, s, ctx),
  };
}
export type DashboardsService = ReturnType<typeof createDashboardsService>;
