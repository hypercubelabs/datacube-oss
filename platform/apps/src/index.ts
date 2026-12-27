import {admitRestoredApps} from './action-lifecycle.ts';
export {createHostedAppResources} from './hosted-resources.ts';
export {lockHostedApps} from './hosted-lock.ts';
export {beforeArchiveAppAction} from './action-lifecycle.ts';
import {getObjectView,publishObjectView} from './object-view.ts';
import type {ObjectViewKind} from './object-view.ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { change, create, get, list, lockDocument,trash, unpublish } from './documents.ts';
import type { AppsOptions, Context, Runtime } from './runtime.ts';
import { readWidget, runWidget } from './widgets.ts';
import { access } from './runtime.ts';
import { proposeWidget } from './workshop.ts';
import { runFunctionWidget } from './workshop-functions.ts';
export { validateDraft } from './model.ts';
export { searchAppKind, lockDashboardCertification } from './search.ts';
export { dashboardLineageBindings, dashboardLineageRunIds } from './lineage.ts';
export type { AppsOptions, AppFunctionsPort } from './runtime.ts';

/** A service in the monolith. No privileged token, data cache or ontologia/consultas/resultados SQL. */
export function createAppsService(options: AppsOptions) {
  const rt: Runtime = { ...options, now: options.now ?? (() => new Date()) };
  return {
    admitRestoredApps:(s:TenantSession,i:ResolvedIdentity,ids:readonly string[],ctx:Context)=>admitRestoredApps(rt,s,i,ids,ctx),
    trash:(s:TenantSession,i:ResolvedIdentity,id:string,expected:number,ctx:Context)=>trash(rt,s,i,id,expected,ctx),
    getObjectView:(s:TenantSession,i:ResolvedIdentity,id:string,ctx:Context,view?:ObjectViewKind)=>getObjectView(rt,s,i,id,ctx,undefined,view),
    publishObjectView:(s:TenantSession,i:ResolvedIdentity,id:string,body:unknown,expected:number,key:string,ctx:Context,view?:ObjectViewKind)=>publishObjectView(rt,s,i,id,body,expected,key,ctx,view),
    create: (s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: Context, placement?: { parentId: string; uniqueName?: boolean }) => create(rt, s, i, body, key, ctx, placement),
    edit: (s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, revision: number, key: string, ctx: Context) => change(rt, s, i, id, body, revision, key, false, ctx),
    publish: (s: TenantSession, i: ResolvedIdentity, id: string, revision: number, key: string, ctx: Context) => change(rt, s, i, id, null, revision, key, true, ctx),
    unpublish: (s: TenantSession, i: ResolvedIdentity, id: string, revision: number, key: string, ctx: Context) => unpublish(rt, s, i, id, revision, key, ctx),
    get: (s: TenantSession, i: ResolvedIdentity, id: string, version: string, ctx: Context) => get(rt, s, i, id, version, ctx),
    lockDocument: (s: TenantSession, i: ResolvedIdentity, id: string, ctx: Context) => lockDocument(rt, s, i, id, ctx),
    authorize: (s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: Context) => access(rt, s, i, id, operation, ctx),
    list: (s: TenantSession, i: ResolvedIdentity, request: { limit?: number; cursor?: string; kind?: 'dashboard' | 'operational' | 'analysis' }, ctx: Context) => list(rt, s, i, request, ctx),
    readWidget: (s: TenantSession, i: ResolvedIdentity, id: string, widget: string, body: unknown, ctx: Context) => readWidget(rt, s, i, id, widget, body, ctx),
    proposeWidget: (s: TenantSession, i: ResolvedIdentity, id: string, widget: string, body: unknown, revision: number, key: string, ctx: Context) => proposeWidget(rt, s, i, id, widget, body, revision, key, ctx),
    runWidget: (s: TenantSession, i: ResolvedIdentity, id: string, widget: string, body: unknown, revision: number, key: string, ctx: Context) => runWidget(rt, s, i, id, widget, body, revision, key, ctx),
    runFunctionWidget: (s: TenantSession, i: ResolvedIdentity, id: string, widget: string, body: unknown, revision: number, key: string, ctx: Context) => runFunctionWidget(rt, s, i, id, widget, body, revision, key, ctx),
  };
}
export type AppsService = ReturnType<typeof createAppsService>;
