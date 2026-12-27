// Composition of doors of the owners; front aliases never create another identity of authorization.
import { catalogMetadataTarget, functionPermissionTarget, checkTagAssignments } from '@datacube/catalog';
import { jobPermissionTarget } from '@datacube/jobs';
import { computePermissionTarget } from '@datacube/runs';
import { volumePermissionTarget } from '@datacube/volumes';
import { alertPermissionTarget } from '@datacube/alerts';
import { tessAgentPermissionTarget } from '@datacube/ai-agents';
import type { MetadataTargetPort } from '@datacube/policy';
export const objectTarget: MetadataTargetPort = async (s,ws,raw,id) => {
  const kind = raw === 'dashboard' ? 'app' : raw === 'compute' ? 'compute_pool' : raw;
  if (kind === 'job') return jobPermissionTarget(s,ws,id);
  if (kind === 'compute_pool') {const target=await computePermissionTarget(s,ws,id);return target?{...target,storageKind:kind,storageId:target.id??id}:null;}
  if (kind === 'volume') return volumePermissionTarget(s,ws,id);
  // DAT-248 (WSP-11): Workspace items with tag tags in the detail panel (file, alert, Tess Agent), each by the target of your owner.
  if (kind === 'alert') return alertPermissionTarget(s,ws,id);
  if (kind === 'tess_agent') return tessAgentPermissionTarget(s,ws,id);
  // dados.function_names owns catalog.schema.fn. Functions inherit tags, access request destinations and certification from the schema and catalog.
  if (kind === 'function') {
    const target=await functionPermissionTarget(s,ws,id);if(!target?.id)return null;
    const fn=target.id,[catalog,schema,name]=fn.split('.') as [string,string,string];
    return {...target,workspaceId:ws,storageKind:'function',storageId:fn,tagParents:[{kind:'catalog',id:catalog},{kind:'schema',id:`${catalog}.${schema}`}],
      validateTags:(i,tags,p,c)=>checkTagAssignments(s,i,p,'function',fn,tags,c,ws),
      lockTags:async()=>{await s.query('SELECT 1 FROM dados.function_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND function_name=$5 AND deleted_at IS NULL FOR UPDATE',[s.tenantId,ws,catalog,schema,name]);}};
  }
  if (!['catalog','schema','dataset','column','pipeline','notebook','app','view','function','model','file'].includes(kind)) return null;
  const target=await catalogMetadataTarget(s,ws,kind,id);return target?{...target,storageKind:kind}:null;
};
