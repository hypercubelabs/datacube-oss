import type { JobCreateRequest } from '@datacube/contracts-ts';
import type { Actor } from './settings.ts';
import type { RunRow } from './store.ts';

export interface RunContext {
  definition:JobCreateRequest; run_as:string; run_as_kind:'human'|'service'; purpose:string;
  run_as_author:Actor; notification_author:Actor;
}
export interface RepairContext extends RunContext {
  taskIds:string[]; attemptFloor:Record<string,number>; requestedBy:Actor; configurationRevision:number; jobRevision:number; requestedAt:string;
}
/** The original facts remain in line; only the coordinator chooses the active cycle. */
export function activeContext(row:RunRow):RunContext { return row.repair_context??row; }
export function cycleStartedAt(row:RunRow):Date|null {return row.repair_number?(row.cycle_started_at??null):row.started_at;}
