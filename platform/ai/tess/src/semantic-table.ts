import {Denied} from '@datacube/catalog';
import type {CatalogService} from '@datacube/catalog';
import type {LogicalSchema,ResourceRef,SnapshotRef,TypedValue} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';

/** Terminal, human-readable failure of a table source; the worker stores `code` and `message` on the index. */
export class SemanticSourceError extends Error {
 readonly code:'source_access_denied'|'invalid_key'|'invalid_source'|'limit';
 constructor(code:SemanticSourceError['code'],message:string){super(message);this.name='SemanticSourceError';this.code=code;}
}
export type SemanticTableName={catalog:string;schema:string;table:string};
export type SemanticTableData={dataset:ResourceRef;snapshotId:string;schema:LogicalSchema;rows:TypedValue[][]};
/** Reads the requested columns of a Catalog table as the person (policy, columns, masks); never caches across calls. */
export interface SemanticTablePort {
 read(s:TenantSession,i:ResolvedIdentity,name:SemanticTableName,columns:string[],ctx:{requestId:string},maxRows:number):Promise<SemanticTableData>;
}
export interface SemanticSnapshotReader {
 read(request:{tenantId:string;workspaceId:string;dataset:ResourceRef;snapshot:SnapshotRef;schema:LogicalSchema}):AsyncIterable<TypedValue[][]>;
}
const denied=(text:string)=>new SemanticSourceError('source_access_denied',text);

export function createSemanticTables(o:{catalog:Pick<CatalogService,'tableAccess'>;reader:SemanticSnapshotReader}):SemanticTablePort {
 return {async read(s,i,name,columns,ctx,maxRows){
  const found=await o.catalog.tableAccess(s,i,name,ctx);
  if(found instanceof Denied)throw denied('You do not have access to this table (or it no longer exists).');
  const {access}=found;
  const position=new Map(access.schema.columns.map((c,n)=>[c.name,n]));
  const allowed=new Set(access.decision.allowedColumns);
  for(const column of columns){
   if(!position.has(column))throw new SemanticSourceError('invalid_source',`Column "${column}" does not exist in ${name.catalog}.${name.schema}.${name.table}.`);
   if(!allowed.has(column)||access.governance?.maskedColumns.has(column))throw denied(`You do not have access to column "${column}".`);
  }
  if(access.rowFilter!==null)throw denied('This table has a row filter for you; AI Search indexes cannot be built from filtered tables.');
  const rows:TypedValue[][]=[];
  if(maxRows>0){
   for await(const batch of o.reader.read({tenantId:s.tenantId,workspaceId:access.snapshot.resource.workspaceId,dataset:access.snapshot.resource,snapshot:access.snapshot,schema:access.schema})){
    for(const raw of batch){
     if(access.governance&&!access.governance.allows(raw))continue;
     const row=access.governance?access.governance.mask(raw):raw;
     if(rows.length>=maxRows)throw new SemanticSourceError('limit',`The table has more than ${maxRows} rows; an AI Search index accepts at most ${maxRows}.`);
     rows.push(columns.map(c=>row[position.get(c)!]!));
    }
   }
  }
  return {dataset:access.snapshot.resource,snapshotId:access.snapshot.snapshotId,schema:access.schema,rows};
 }};
}
