import { Denied, hidden } from '@datacube/catalog';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import type { TypedValue } from '@datacube/contracts-ts';
import type { OntologyContext, Runtime } from './runtime.ts';
import { getObject } from './objects.ts';

export type MediaSourceValue = Extract<TypedValue, {type:'media'|'attachment'}>;
export interface MediaSource { value:MediaSourceValue; revision:number; typeId:string; typeVersion:string; policyVersion:string }

/** It only solves visible direct property of living object by the canonical reading of ontology. */
export async function resolveMediaSource(rt:Runtime,s:TenantSession,i:ResolvedIdentity,objectId:string,property:string,c:OntologyContext & {lock?:boolean}):Promise<MediaSource|Denied>{
 let object=await getObject(rt,s,i,objectId,c);
 if(object instanceof Denied||object.state==='tombstone'||object.state==='inconsistent')return hidden();
 if(c.lock){await s.query('SELECT 1 FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND object_id=$3 FOR SHARE',[s.tenantId,i.principal.workspaceId,objectId]);object=await getObject(rt,s,i,objectId,c);if(object instanceof Denied||object.state==='tombstone'||object.state==='inconsistent')return hidden();}
 const value=object.properties[property];
 if(!value||(value.type!=='media'&&value.type!=='attachment'))return hidden();
 const row=(await s.query<{type_version_no:number}>('SELECT type_version_no FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND object_id=$3',[s.tenantId,i.principal.workspaceId,objectId])).rows[0];
 if(!row)return hidden();
 return {value,revision:object.object.revision,typeId:object.object.typeId,typeVersion:`v${row.type_version_no}`,policyVersion:object.policyVersion};
}
