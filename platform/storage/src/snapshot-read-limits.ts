// Shared resource limits and accounting; type-only contracts, no schema or service runtime.
import type {TypedValue} from '@datacube/contracts-ts';
export const MAX_FILES=256,MAX_DEPTH=256,MAX_ROWS=100001,MAX_COLUMNS=256,MAX_GROUPS=1024;
export const MAX_FILE=64*1024**2,MAX_TOTAL=128*1024**2,MAX_DESCRIPTOR=4*1024**2,MAX_CELLS=500000,DEADLINE_MS=20000,BATCH=500;
export const MAX_LOGICAL=32*1024**2,MAX_BATCH=1024*1024,MAX_CELL=256*1024,MAX_METADATA_TOTAL=8*1024**2;
/** The lines pass in lots: they limit the work, not the memory of those who read. */
export interface ReadLimits {rows:number;cells:number;logical:number}
export const TABLE_LIMITS:ReadLimits={rows:MAX_ROWS,cells:MAX_CELLS,logical:MAX_LOGICAL};
/** Few columns of a large table, to check values without saving the rows (DAT-345). */
export const COLUMN_LIMITS:ReadLimits={rows:500001,cells:2_000_000,logical:512*1024**2};
export const invalid=()=>new Error('snapshot_read_unavailable');
export function checked(condition:unknown):asserts condition{if(!condition)throw invalid();}
// Count UTF-16 storage plus object/array overhead, conservatively on both sides
// of structured clone. Repeated dictionary entries count once per logical cell.
export function logicalCell(value:TypedValue):number{
 const payload=typeof value.value==='string'?value.value.length*2:16;
 const size=128+payload;checked(size<=MAX_CELL);return size;
}
export function logicalBatch(batch:TypedValue[][]):number{
 let size=64;for(const row of batch){size+=64;for(const value of row)size+=logicalCell(value);checked(size<=MAX_BATCH);}return size;
}
