import {Denied,hidden} from '@datacube/catalog';
import {Refusal,digest} from '@datacube/contracts-ts';
import type {ObjectTypeRequest,TimeSeriesDefinition} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import type {Runtime,OntologyContext} from './runtime.ts';
import {propertyPattern} from './ids.ts';

const invalid=()=>new Refusal(400,'invalid_schema',[{field:'timeSeries',reason:'invalid'}]);
export const mappingOf=(s:TimeSeriesDefinition)=>({seriesIdProperty:s.seriesIdProperty,dataset:s.dataset,seriesIdColumn:s.seriesIdColumn,timestampColumn:s.timestampColumn,valueColumn:s.valueColumn,valueType:s.valueType});
export async function seriesDatasetAccess(rt:Runtime,s:TenantSession,i:ResolvedIdentity,series:TimeSeriesDefinition,ctx:OntologyContext){
 if(series.dataset.kind!=='dataset'||series.dataset.tenantId!==s.tenantId||series.dataset.workspaceId!==i.principal.workspaceId)return null;
 const a=await rt.catalog.datasetAccess(s,i,series.dataset.id,ctx);if(a instanceof Denied||a.snapshot.resource.tenantId!==s.tenantId||a.snapshot.resource.workspaceId!==i.principal.workspaceId||a.snapshot.resource.id!==series.dataset.id||a.rowFilter!==null||a.decision.rowFilterDigest!==null)return null;
 const names=[series.seriesIdColumn,series.timestampColumn,series.valueColumn];
 if(a.governance&&a.governance.sql(()=>'$1').predicate!=='TRUE')return null;
 if(names.some(n=>!a.decision.allowedColumns.includes(n)||a.governance?.maskedColumns.has(n)))return null;
 return a;
}
export async function checkSeries(rt:Runtime,s:TenantSession,i:ResolvedIdentity,body:ObjectTypeRequest,ctx:OntologyContext):Promise<void>{
 const scalar=new Map(body.properties.map(p=>[p.column.name,p.column]));const used=new Set(scalar.keys());
 for(const item of body.timeSeries??[]){
  if(!propertyPattern.test(item.name)||used.has(item.name))throw invalid();used.add(item.name);
  if(item.dataset.tenantId!==s.tenantId||item.dataset.workspaceId!==i.principal.workspaceId)throw new Refusal(403,'forbidden');
  const key=scalar.get(item.seriesIdProperty);if(!key||!['string','integer'].includes(key.type)||new Set([item.seriesIdColumn,item.timestampColumn,item.valueColumn]).size!==3)throw invalid();
  const access=await seriesDatasetAccess(rt,s,i,item,ctx);if(!access)throw hidden().refusal;
  const cols=new Map(access.schema.columns.map(c=>[c.name,c]));const a=cols.get(item.seriesIdColumn),t=cols.get(item.timestampColumn),v=cols.get(item.valueColumn);
  if(!a||a.type!==key.type||!t||t.type!=='timestamp'||t.timezone!=='UTC'||!v||v.type!==item.valueType.type)throw invalid();
  if(item.valueType.type==='decimal'&&(item.valueType.scale>item.valueType.precision||v.precision!==item.valueType.precision||v.scale!==item.valueType.scale))throw invalid();
 }
}
export function assertSeriesEvolution(history:readonly {definition:ObjectTypeRequest}[],body:ObjectTypeRequest):void{
 for(const h of history)for(const old of h.definition.timeSeries??[]){const next=body.timeSeries?.find(x=>x.name===old.name);if(next&&digest(mappingOf(old))!==digest(mappingOf(next)))throw invalid();if(body.properties.some(p=>p.column.name===old.name))throw invalid();}
 for(const h of history)for(const property of h.definition.properties)if(body.timeSeries?.some(x=>x.name===property.column.name))throw invalid();
}
