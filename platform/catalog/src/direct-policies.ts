import type { DirectRowFilterRequest,DirectColumnMaskRequest,TableMetadataRequest } from '@datacube/contracts-ts';
import { digest,Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { createDataPoliciesService } from './data-policies.ts';
import type { DataPolicyRow } from './data-policies.ts';
import type { Runtime,CatalogContext } from './runtime.ts';
import { expressionNames,parsePolicyExpression } from './policy-expression.ts';
const fields=(r:DataPolicyRow):DirectRowFilterRequest=>{
  const d=r.definition;return {...(d.functionName?{functionName:d.functionName}:{}),...(d.functionVersion?{functionVersion:d.functionVersion}:{}),...(d.expression?{expression:d.expression}:{}),...(d.columns?{columns:d.columns}:{}),...(d.using?{using:d.using}:{})};
};
async function rows(s:TenantSession,ws:string,id:string){return (await s.query<DataPolicyRow>("SELECT * FROM dados.data_policies WHERE tenant_id=$1 AND workspace_id=$2 AND securable_kind='dataset' AND securable_id=$3 AND definition->>'direct'='true' AND deleted_at IS NULL ORDER BY policy_id",[s.tenantId,ws,id])).rows;}
export function visibleDirectPolicies(value:{rowFilter?:DirectRowFilterRequest|null;columnMasks?:DirectColumnMaskRequest[]},allowed:ReadonlySet<string>){
  const visible=(policy:DirectRowFilterRequest)=>{
    const bindings=new Map(policy.using?.map(u=>[u.param,'alias' in u?u.alias:null]));
    const references=[...(policy.columns??[]),...(policy.using??[]).flatMap(u=>'alias' in u?[u.alias]:[]),...(policy.expression?expressionNames(parsePolicyExpression(policy.expression)).flatMap(name=>bindings.has(name)?bindings.get(name)===null?[]:[bindings.get(name)!]:[name]):[])];
    return references.every(name=>allowed.has(name));
  };
  return {rowFilter:value.rowFilter&&visible(value.rowFilter)?value.rowFilter:null,columnMasks:(value.columnMasks??[]).filter(mask=>allowed.has(mask.column)&&visible(mask))};
}
export async function readDirectPolicies(s:TenantSession,ws:string,id:string,allowed:ReadonlySet<string>):Promise<{rowFilter:DirectRowFilterRequest|null;columnMasks:DirectColumnMaskRequest[]}>{
  const data=await rows(s,ws,id),row=data.find(r=>r.definition.type==='row_filter');
  return visibleDirectPolicies({rowFilter:row?fields(row):null,columnMasks:data.filter(r=>r.definition.type==='column_mask').map(r=>({column:r.definition.columns![0]!,...fields(r)}))},allowed);
}
export async function writeDirectPolicies(rt:Runtime,s:TenantSession,i:ResolvedIdentity,dataset:string,body:TableMetadataRequest,key:string,ctx:CatalogContext){
  if(body.rowFilter===undefined&&body.columnMasks===undefined)return;
  const named=(await s.query<{table_type:string;catalog_name:string;schema_name:string;table_name:string}>('SELECT table_type,catalog_name,schema_name,table_name FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3',[s.tenantId,i.principal.workspaceId,dataset])).rows[0];
  // Reference text: Filter or mask in view is analysis error (SQLSTATE 42809), with two spaces before SQLSTATE.
  if(named?.table_type==='view')throw new Refusal(400,'invalid_schema',[{field:'policies',reason:'invalid'}],{errorClass:'parse',message:"[EXPECT_TABLE_NOT_VIEW.NO_ALTERNATIVE] '"+(body.rowFilter!==undefined?'ALTER TABLE ... SET ROW FILTER':'ALTER TABLE ... ALTER COLUMN')+"' expects a table but `"+named.catalog_name+'`.`'+named.schema_name+'`.`'+named.table_name+'` is a view.  SQLSTATE: 42809'});
  if(ctx.catalogScope&&ctx.catalogScope.storageWorkspaceId!==i.principal.workspaceId)throw new Refusal(422,'capability_unsupported',[{field:'policies',reason:'unsupported'}],{message:'Configure filtros e máscaras no workspace de origem do catálogo.'});
  if(body.columnMasks&&new Set(body.columnMasks.map(m=>m.column)).size!==body.columnMasks.length)throw new Refusal(400,'invalid_schema');
  const service=createDataPoliciesService({policy:rt.policy,functions:rt.sqlFunctions,now:rt.now}),existing=await rows(s,i.principal.workspaceId,dataset);
  const commandKey=(suffix:string)=>'direct-'+digest({key,dataset,suffix}).slice(7);
  if(body.rowFilter!==undefined){
    const previous=existing.find(r=>r.definition.type==='row_filter');
    if(body.rowFilter===null){if(previous)await service.remove(s,i,previous.policy_id,previous.revision,commandKey('row-delete'),ctx);}
    else await service.save(s,i,previous?.policy_id??null,{...body.rowFilter,name:'Filtro direto',type:'row_filter',securable:'dataset:'+dataset,direct:true},previous?.revision??null,commandKey('row-save'),ctx);
  }
  if(body.columnMasks!==undefined){
    for(const previous of existing.filter(r=>r.definition.type==='column_mask'))if(!body.columnMasks.some(m=>m.column===previous.definition.columns?.[0]))await service.remove(s,i,previous.policy_id,previous.revision,commandKey('mask-delete-'+previous.policy_id),ctx);
    for(const mask of body.columnMasks){const {column,...definition}=mask,previous=existing.find(r=>r.definition.type==='column_mask'&&r.definition.columns?.[0]===column);
      await service.save(s,i,previous?.policy_id??null,{...definition,columns:[column],name:'Máscara direta '+column,type:'column_mask',securable:'dataset:'+dataset,direct:true},previous?.revision??null,commandKey('mask-save-'+column),ctx);
    }
  }
}
