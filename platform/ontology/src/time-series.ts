import {randomUUID} from 'node:crypto';
import {Denied,hidden} from '@datacube/catalog';
import {Refusal,assertValid,digest,isValid} from '@datacube/contracts-ts';
import type {TimeSeriesDefinition,TimeSeriesPage,TimeSeriesQuery,TimeSeriesNumericValue} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {loadHeads,loadType} from './model.ts';
import {ProjectionError,lockJoinWorkspace,maxProjectedRows} from './projection.ts';
import {lockTypeShape} from './shape-lock.ts';
import {seriesDatasetAccess,mappingOf} from './time-series-definition.ts';
import {typeAccess} from './query.ts';
import {switchOff,timeSeriesAllowed} from './type-metadata.ts';
import {getObject} from './objects.ts';
import {keyOf,acceptsValue} from './typed.ts';
import {typeOfObjectId} from './ids.ts';
import {signCursor,verifyCursor} from '@datacube/search';
import type {Runtime,OntologyContext} from './runtime.ts';

type State={generation:string|null;source_snapshot:TimeSeriesPage['sourceSnapshot'];type_version:number|null;mapping_digest:string|null;watermark:Date|null;last_error:string|null;next_attempt_at:Date|null};
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'timeSeries',reason:'invalid'}]);
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const stateOf=async(s:TenantSession,ws:string,type:string,name:string,lock=false)=> (await s.query<State>(`SELECT generation,source_snapshot,type_version,mapping_digest,watermark,last_error,next_attempt_at FROM ontologia.time_series_state WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND property_name=$4${lock?' FOR SHARE':''}`,[s.tenantId,ws,type,name])).rows[0]??null;

/** A generation only appears after full validation; failures remain independent of scalar projection. */
export async function projectTimeSeriesPending(rt:Runtime,s:TenantSession):Promise<{processed:number;failed:number}>{
 if(!rt.reader)return {processed:0,failed:0};
 const heads=await s.query<{workspace_id:string;type_id:string}>(`SELECT DISTINCT workspace_id,type_id FROM ontologia.object_type_versions WHERE tenant_id=$1 ORDER BY workspace_id,type_id LIMIT 1001`,[s.tenantId]);
 if(heads.rows.length>1000)throw new Refusal(429,'quota_exceeded');
 let processed=0,failed=0;
 for(const h of heads.rows){
  await lockJoinWorkspace(s,h.workspace_id);await lockTypeShape(s,h.workspace_id,h.type_id);
  const head=await loadType(s,h.workspace_id,h.type_id);if(!head)continue;
  for(const item of head.definition.timeSeries??[]){
   const current=await rt.catalog.datasetHeadDetail(s,h.workspace_id,item.dataset.id),previous=await stateOf(s,h.workspace_id,h.type_id,item.name);
   if(!current)continue;
   const mapping=digest(mappingOf(item));if(previous?.generation&&previous.type_version===head.version_no&&previous.mapping_digest===mapping&&digest(previous.source_snapshot)===digest(current.snapshot))continue;
   if(previous?.next_attempt_at&&previous.next_attempt_at>rt.now())continue;
   await s.query('SAVEPOINT temporal_projection');
   try{
    const names=current.schema.columns.map(c=>c.name),ki=names.indexOf(item.seriesIdColumn),ti=names.indexOf(item.timestampColumn),vi=names.indexOf(item.valueColumn);
    const kcol=head.definition.properties.find(p=>p.column.name===item.seriesIdProperty)?.column;
    const keycol=current.schema.columns[ki],timecol=current.schema.columns[ti],valuecol=current.schema.columns[vi];
    if(!kcol||!keycol||keycol.type!==kcol.type||(timecol?.type!=='timestamp'||timecol.timezone!=='UTC')||valuecol?.type!==item.valueType.type||(item.valueType.type==='decimal'&&(valuecol.precision!==item.valueType.precision||valuecol.scale!==item.valueType.scale)))throw invalid();
    const generation=randomUUID();let count=0;
    for await(const batch of rt.reader.read({tenantId:s.tenantId,workspaceId:h.workspace_id,dataset:item.dataset,snapshot:current.snapshot,schema:current.schema})){
     count+=batch.length;if(count>maxProjectedRows)throw new ProjectionError('too_large');
     const keys:string[]=[],times:string[]=[],values:string[]=[];
     for(const row of batch){const k=row[ki],t=row[ti],v=row[vi],key=keyOf(k);if(row.length!==names.length||!key||!k||!acceptsValue({...keycol,nullable:false},k)||!t||t.type!=='timestamp'||!iso.test(t.value)||!v||!acceptsValue({...item.valueType,nullable:false},v))throw invalid();if((k.type==='integer'&&(BigInt(k.value)<-9223372036854775808n||BigInt(k.value)>9223372036854775807n))||(v.type==='integer'&&(BigInt(v.value)<-9223372036854775808n||BigInt(v.value)>9223372036854775807n)))throw invalid();keys.push(key);times.push(t.value);values.push(JSON.stringify(v));}
     if(keys.length)await s.query(`INSERT INTO ontologia.time_series_points(tenant_id,workspace_id,type_id,property_name,generation,series_key,instant,value) SELECT $1,$2,$3,$4,$5::uuid,x.key,x.instant::timestamptz,x.value::jsonb FROM unnest($6::text[],$7::text[],$8::text[]) AS x(key,instant,value)`,[s.tenantId,h.workspace_id,h.type_id,item.name,generation,keys,times,values]);
    }
    // The dataset serializes commits catalog on the asset line. Revalidating under the same lock prevents activating generation with already replaced head.
    const asset=await s.query('SELECT asset_id FROM fundacao.assets WHERE tenant_id=$1 AND workspace_id=$2 AND asset_id=$3 FOR SHARE',[s.tenantId,h.workspace_id,item.dataset.id]);
    const latest=await rt.catalog.datasetHeadDetail(s,h.workspace_id,item.dataset.id);
    if(!asset.rowCount||!latest||digest(latest.snapshot)!==digest(current.snapshot))throw new Refusal(409,'snapshot_conflict');
    await s.query(`INSERT INTO ontologia.time_series_state(tenant_id,workspace_id,type_id,property_name,generation,source_snapshot,type_version,mapping_digest,watermark,last_error,next_attempt_at) VALUES($1,$2,$3,$4,$5::uuid,$6::jsonb,$7,$8,$9,NULL,NULL) ON CONFLICT(tenant_id,workspace_id,type_id,property_name) DO UPDATE SET generation=EXCLUDED.generation,source_snapshot=EXCLUDED.source_snapshot,type_version=EXCLUDED.type_version,mapping_digest=EXCLUDED.mapping_digest,watermark=EXCLUDED.watermark,last_error=NULL,next_attempt_at=NULL`,[s.tenantId,h.workspace_id,h.type_id,item.name,generation,JSON.stringify(current.snapshot),head.version_no,mapping,rt.now()]);
    await s.query('DELETE FROM ontologia.time_series_points WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND property_name=$4 AND generation<>$5::uuid',[s.tenantId,h.workspace_id,h.type_id,item.name,generation]);
    await s.query('RELEASE SAVEPOINT temporal_projection');processed++;
   }catch(error){const reason=error instanceof ProjectionError&&error.code==='too_large'?'too_large':'invalid_source';
    await s.query('ROLLBACK TO SAVEPOINT temporal_projection');await s.query('RELEASE SAVEPOINT temporal_projection');await s.query(`INSERT INTO ontologia.time_series_state(tenant_id,workspace_id,type_id,property_name,last_error,next_attempt_at) VALUES($1,$2,$3,$4,$6,$5) ON CONFLICT(tenant_id,workspace_id,type_id,property_name) DO UPDATE SET last_error=EXCLUDED.last_error,next_attempt_at=$5`,[s.tenantId,h.workspace_id,h.type_id,item.name,new Date(rt.now().getTime()+60000),reason]);failed++;}
  }
 }
 return {processed,failed};
}

const minOverview=4;
/**
 * * A period with more points than fit on the page (DAT-356): real observations, no average or interpolation. The period turns into parts of the same duration
 * and each one delivers the smallest and the highest value, in addition to the first and last observation: peaks and falls continue in the graph.
 */
async function overviewOf(s:TenantSession,scope:unknown[],limit:number):Promise<{points:TimeSeriesPage['points'];total:number}>{
 const {rows}=await s.query<{timestamp:string;value:TimeSeriesNumericValue;total:number}>(`WITH raw AS MATERIALIZED (SELECT instant,value,(value->>'value')::numeric AS n,extract(epoch FROM instant) AS at FROM ontologia.time_series_points WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND property_name=$4 AND generation=$5::uuid AND series_key=$6 AND instant >= $7::timestamptz AND instant < $8::timestamptz),
  ends AS (SELECT min(at) AS a,max(at) AS b,count(*)::int AS total FROM raw),
  cut AS (SELECT raw.*,total,at=a OR at=b AS edge,least($9::int-1,floor((at-a)/nullif(b-a,0)*$9::int)) AS part FROM raw,ends),
  ranked AS (SELECT cut.*,row_number() OVER (PARTITION BY part ORDER BY n,instant) AS low,row_number() OVER (PARTITION BY part ORDER BY n DESC,instant) AS high FROM cut)
  SELECT to_char(instant AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS timestamp,value,total FROM ranked WHERE edge OR low=1 OR high=1 ORDER BY instant`,[...scope,Math.floor((limit-2)/2)]);
 return {points:rows.map(({timestamp,value})=>({timestamp,value})),total:rows[0]!.total};
}

export async function queryTimeSeries(rt:Runtime,s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,input:unknown,ctx:OntologyContext):Promise<TimeSeriesPage|Denied>{
 if(!isValid('TimeSeriesQuery',input))throw invalid();const q=input as TimeSeriesQuery;
 // The summary is a single page, and it needs to fit into it the first, last and one pair per stretch.
 if(q.overview&&(q.cursor||(q.limit??50)<minOverview))throw invalid();
 const type=typeOfObjectId(objectId),ws=i.principal.workspaceId;if(!type)return hidden();
 const access=await typeAccess(rt,s,i,type,undefined,'read',ctx);if(access instanceof Denied)return hidden();
 // DAT-248 (ONT-14): Time series disconnected in Capabilities tab refuses query (the series remains saved; reconnect read again).
 if(!timeSeriesAllowed(access.row.definition))throw switchOff(access.row.definition.displayName??type,'series','timeSeries');
 const spec=access.row.definition.timeSeries?.find(x=>x.name===property);if(!spec||!access.decision.allowedColumns.includes(property)||!access.decision.allowedColumns.includes(spec.seriesIdProperty))return hidden();
 const object=await getObject(rt,s,i,objectId,ctx);if(object instanceof Denied||object.state==='tombstone'||object.state==='inconsistent')return hidden();
 const dataset=await seriesDatasetAccess(rt,s,i,spec,ctx);if(!dataset)return hidden();
 const bounds=await s.query<{valid:boolean}>('SELECT $1::timestamptz < $2::timestamptz AS valid',[q.from,q.to]);if(!bounds.rows[0]?.valid)throw invalid();
 const state=await stateOf(s,ws,type,property,true),key=keyOf(object.properties[spec.seriesIdProperty]);
 const mode:TimeSeriesPage['state']=!key?'unassigned':!state?.generation?'never_projected':state.last_error||state.type_version!==access.row.version_no||state.mapping_digest!==digest(mappingOf(spec))||digest(state.source_snapshot)!==digest(dataset.snapshot)?'stale':'fresh';
 const binding={u:'time-series',t:s.tenantId,w:ws,s:i.principal.subjectId,d:i.delegate?.subjectId??null,f:digest({objectId,property,from:q.from,to:q.to}),p:access.decision.policyVersion,m:digest({revision:object.object.revision,mapping:mappingOf(spec),generation:state?.generation??null,typeVersion:access.row.version_no,dataset:dataset.snapshot,decision:{policyVersion:dataset.decision.policyVersion,allowedColumns:dataset.decision.allowedColumns,rowFilterDigest:dataset.decision.rowFilterDigest,purpose:dataset.decision.purpose,obligations:dataset.decision.obligations},governance:dataset.governance?.digest??null})};
 const limit=q.limit??50,now=rt.now().getTime(),offset=q.cursor?verifyCursor(rt.cursorKey,'ontology-cursor',q.cursor,binding,now,{staleKeys:['p','m']}):0;
 const page={limit,offset,next:(more:boolean)=>more?signCursor(rt.cursorKey,'ontology-cursor',binding,offset+limit,now+rt.cursorTtlSeconds*1000):null};
 let points:TimeSeriesPage['points']=[];let more=false,sampledFrom:number|null=null;
 if(key&&state?.generation){const rows=(await s.query<{timestamp:string;value:TimeSeriesNumericValue}>(`SELECT to_char(instant AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS timestamp,value FROM ontologia.time_series_points WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=$3 AND property_name=$4 AND generation=$5::uuid AND series_key=$6 AND instant >= $7::timestamptz AND instant < $8::timestamptz ORDER BY instant LIMIT $9 OFFSET $10`,[s.tenantId,ws,type,property,state.generation,key,q.from,q.to,page.limit+1,page.offset])).rows;more=rows.length>page.limit;points=rows.slice(0,page.limit);
  if(q.overview&&more){({points,total:sampledFrom}=await overviewOf(s,[s.tenantId,ws,type,property,state.generation,key,q.from,q.to],limit));more=false;}}
 return assertValid('TimeSeriesPage',{points,nextCursor:page.next(more),sourceSnapshot:state?.source_snapshot??null,projectedTypeVersion:state?.type_version?`v${state.type_version}`:null,state:mode,watermark:state?.watermark?.toISOString()??null,...(sampledFrom===null?{}:{sampledFrom}),...(state?.last_error?{error:state.last_error==='too_large'?'too_large' as const:'invalid_source' as const}:{})});
}
