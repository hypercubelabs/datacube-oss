import type { TenantSession } from '@datacube/db';
import {createVisualPrepService} from './visual-prep.ts';
export {createVisualPrepService,beforeTrashVisualPrep,isVisualPrep,visualPrepIds,readDesignerNotebook} from './visual-prep.ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { advance, readExecution, start } from './executions.ts';
import { pipelineRunListings } from './run-listing.ts';
import { observeExecution, cancelCoordinatedExecution } from './coordinated-execution.ts';
import { cleanupDeclarative, declarativeTimedOut } from './declarative-cleanup.ts';
import type { Principal } from '@datacube/contracts-ts';
import type { Context, PipelineOptions, Runtime } from './runtime.ts';
import { changeVersion, createVersion, readVersion } from './versions.ts';
import { listPipelines, listPipelineRuns } from './pages.ts';
import type { PageRequest } from './pages.ts';
import { access, createDeclarative, changeDeclarative, startDeclarative, stopDeclarative, readUpdate } from './declarative.ts';
import { pipelineView, updateView } from './declarative-store.ts';
import { listDeclarative, listUpdates, listEvents, graph } from './declarative-pages.ts';
import { reconcileDeclarative, observeDeclarativeResult } from './declarative-coordinator.ts';
export { resolveInputs, topological, validateDraft } from './dag.ts';
export type { PipelineOptions } from './runtime.ts';
export type { PageRequest } from './pages.ts';
export { prepareMaterialization, publishMaterialization } from './materialization.ts';
export type { MaterializationCandidate, PreparedMaterialization } from './materialization.ts';

/** Each operation runs in the caller tenant transaction. No credentials or principal is saved as reusable authorization. */
export function createPipelinesService(options: PipelineOptions) {
  const rt: Runtime = { ...options, now: options.now ?? (() => new Date()) };
  let visualPrep:ReturnType<typeof createVisualPrepService>|undefined;
  return {
    // DAT-281 (VDP-02): Visual data prep Schedule job starts Run all here (created in the first use).
    get visualPrep(){return visualPrep??=createVisualPrepService(options);},
    listingSources:pipelineRunListings(rt),
    declarative: {
      timedOut:(s:TenantSession,i:ResolvedIdentity,pipelineId:string,id:string,c:Context)=>declarativeTimedOut(rt,s,i,pipelineId,id,c),
      cancelCoordinatedExecution: (s:TenantSession,ws:string,id:string,caller:Pick<Principal,'subjectId'|'subjectKind'>,c:Context)=>cleanupDeclarative(rt,s,ws,id,caller,c),
      observeResult: observeDeclarativeResult,
      create: (s: TenantSession, i: ResolvedIdentity, b: unknown, k: string, c: Context) => createDeclarative(rt, s, i, b, k, c),
      get: async (s: TenantSession, i: ResolvedIdentity, id: string, c: Context) => pipelineView(await access(rt, s, i, id, 'read', c)),
      edit: (s: TenantSession, i: ResolvedIdentity, id: string, b: unknown, e: number, k: string, c: Context) => changeDeclarative(rt, s, i, id, b, e, k, false, c),
      remove: (s: TenantSession, i: ResolvedIdentity, id: string, e: number, k: string, c: Context) => changeDeclarative(rt, s, i, id, null, e, k, true, c),
      list: (s: TenantSession, i: ResolvedIdentity, q: PageRequest, c: Context) => listDeclarative(rt, s, i, q, c),
      start: (s: TenantSession, i: ResolvedIdentity, id: string, b: unknown, e: number, k: string, c: Context) => startDeclarative(rt, s, i, id, b, e, k, c),
      stop: (s: TenantSession, i: ResolvedIdentity, id: string, update: string, e: number, k: string, c: Context) => stopDeclarative(rt, s, i, id, update, e, k, c),
      getUpdate: async (s: TenantSession, i: ResolvedIdentity, id: string, update: string, c: Context) => updateView(await readUpdate(rt, s, i, id, update, c)),
      updates: (s: TenantSession, i: ResolvedIdentity, id: string, q: PageRequest, c: Context) => listUpdates(rt, s, i, id, q, c),
      events: (s: TenantSession, i: ResolvedIdentity, id: string, q: PageRequest, c: Context) => listEvents(rt, s, i, id, q, c),
      graph: (s: TenantSession, i: ResolvedIdentity, id: string, update: string | undefined, c: Context) => graph(rt, s, i, id, update, c),
      reconcile: (s: TenantSession, ws: string, update: string, c: Context,admit=true) => reconcileDeclarative(rt, s, ws, update, c,admit),
    },
    list: (session: TenantSession, identity: ResolvedIdentity, request: PageRequest, ctx: Context) => listPipelines(rt, session, identity, request, ctx),
    listRuns: (session: TenantSession, identity: ResolvedIdentity, id: string, request: PageRequest, ctx: Context) => listPipelineRuns(rt, session, identity, id, request, ctx),
    createVersion: (session: TenantSession, identity: ResolvedIdentity, body: unknown, expected: number | null, key: string, ctx: Context) => createVersion(rt, session, identity, body, expected, key, ctx),
    editVersion: (session: TenantSession, identity: ResolvedIdentity, id: string, version: string, body: unknown, expected: number, key: string, ctx: Context) => changeVersion(rt, session, identity, id, version, body, expected, key, false, ctx),
    publish: (session: TenantSession, identity: ResolvedIdentity, id: string, version: string, expected: number, key: string, ctx: Context) => changeVersion(rt, session, identity, id, version, null, expected, key, true, ctx),
    getVersion: (session: TenantSession, identity: ResolvedIdentity, id: string, version: string, ctx: Context) => readVersion(rt, session, identity, id, version, ctx),
    start: (session: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, ctx: Context) => start(rt, session, identity, id, body, expected, key, ctx),
    advance: (session: TenantSession, identity: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, ctx: Context) => advance(rt, session, identity, id, body, expected, key, ctx),
    observeExecution: (s:TenantSession,i:ResolvedIdentity,id:string,c:Context)=>observeExecution(rt,s,i,id,c),
    cancelCoordinatedExecution: (s:TenantSession,ws:string,id:string,caller:Pick<Principal,'subjectId'|'subjectKind'>,c:Context)=>cancelCoordinatedExecution(rt,s,ws,id,caller,c),
    getExecution: (session: TenantSession, identity: ResolvedIdentity, id: string, ctx: Context) => readExecution(rt, session, identity, id, ctx),
  };
}
export type PipelinesService = ReturnType<typeof createPipelinesService>;

export { describePipeline } from './describe.ts';
export { pipelineLineageBindings, runsInPipelineExecution, pipelineLineageRunIds, jobPipelineRunIds } from './lineage.ts';
