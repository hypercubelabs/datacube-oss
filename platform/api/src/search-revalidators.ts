// Composição das portas dos donos: nenhuma leitura do armazenamento de outro grupo.
import { indexContains,searchItemKey } from '@datacube/search';
import { resolveCanonicalCatalog,catalogBindingAccess } from '@datacube/policy';
import { catalogPermissionTarget } from '@datacube/catalog';
import type { RevalidateCheck, SearchMetadata } from '@datacube/search';
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { createActionsService } from '@datacube/actions';
import { searchAlert } from '@datacube/alerts';
import { searchAutomation } from '@datacube/automate';
import { searchJob } from '@datacube/jobs';
import { searchVolume } from '@datacube/volumes';
import { searchAppKind } from '@datacube/apps';
import { isVisualPrep } from '@datacube/pipelines';
import { isGitFolder } from './git/is-git-folder.ts';
import { searchMetricView } from '@datacube/queries';
import { searchModel } from '@datacube/ml';
import { hostedAppsFor } from './hosted-apps/service.ts';
import { hostedAppKind } from './hosted-apps/projection.ts';
import { describeMigrationProject, migrationProjectKind } from './migration/projection.ts';

export function searchRevalidators(catalog: CatalogService, actions: ReturnType<typeof createActionsService>, policyKey: Uint8Array): Record<string,RevalidateCheck> {
 return {
  [hostedAppKind]:async(session,identity,items,context)=>{
   const allowed=new Map<string,SearchMetadata>();
   const apps=hostedAppsFor({session,identity,security:{policy:{versionKey:policyKey}}},context.requestId,null);
   for(const item of items){
    if(item.workspaceId)continue;
    const found=await apps.describe(item.id);
    if(found)allowed.set(searchItemKey(item),{kind:hostedAppKind,name:found.name,path:null,ownerSubjectId:found.ownerSubjectId});
   }
   return allowed;
  },
  [migrationProjectKind]:async(session,identity,items,context)=>{
   const allowed=new Map<string,SearchMetadata>();
   for(const item of items){
    if(item.workspaceId)continue;
    const found=await describeMigrationProject(catalog,session,identity,item.id,context);
    if(found)allowed.set(searchItemKey(item),found);
   }
   return allowed;
  },
  'catalog-resource': async(session,identity,items,context)=>{
   const allowed=new Map<string,SearchMetadata>();
   for(const item of items){
    const source=item.workspaceId??identity.principal.workspaceId,ctx={...context,...(item.workspaceId?{datasetWorkspaceId:source}:{})};
    if(item.workspaceId&&item.kind!=='dataset')continue;
    const found=item.kind==='dataset'?await catalog.datasetAccess(session,identity,item.id,ctx):await catalog.getAsset(session,identity,item.id,ctx);
    if(found instanceof Denied)continue;
    let metadata:SearchMetadata={kind:item.kind,path:null};
    if(item.kind==='dataset'){
     const table=await catalog.tableOfDataset(session,source,item.id);
     if(table&&await indexContains(session,{workspaceId:source,kind:'table',id:`${table.catalog}.${table.schema}.${table.table}`}))continue;
     const described=await catalog.describeDataset(session,identity,item.id,ctx);if(described instanceof Denied)continue;
     const target=await catalogPermissionTarget(session,source,'dataset',item.id);
     metadata={kind:'table',name:described.name,path:described.path,ownerSubjectId:target?.ownerSubjectId??null};
    }else if(['folder','query','app','notebook','pipeline','file','tess_agent'].includes(item.kind)){
     const placed=await catalog.describeWorkspaceEntry(session,identity,item.id,item.kind as 'folder'|'query'|'app'|'notebook'|'pipeline'|'file'|'tess_agent',context);
     if(placed instanceof Denied)continue;
     if(placed)metadata={kind:item.kind,name:placed.name,path:placed.path};
     if(item.kind==='app'){
      const kind=await searchAppKind(session,identity,item.id,context,catalog);if(kind===null)continue;
      // Painel abre em Dashboards, análise no Quiver e o resto (módulo do Workshop) no Workshop: o tipo do documento decide o link.
      metadata.kind=kind==='dashboard'?'dashboard':kind==='analysis'?'analysis':'app';
     }
     // DAT-248 (SRH-02): a preparação visual é um pipeline no Catálogo; a busca a mostra (e filtra) como Visual data prep.
     if(item.kind==='pipeline'&&await isVisualPrep(session,identity.principal.workspaceId,item.id))metadata.kind='visual-prep';
     // DAT-248 (GOV-01): a pasta ligada a um repositório aparece (e filtra) como Git folder, como na referência.
     if(item.kind==='folder'&&await isGitFolder(session,identity.principal.workspaceId,item.id))metadata.kind='git-folder';
    }
    allowed.set(searchItemKey(item),metadata);
   }return allowed;
  },
  'catalog-namespace':async(session,identity,items,context)=>{
   const allowed=new Map<string,SearchMetadata>();
   for(const item of items){const parts=item.id.split('.'),scope=await resolveCanonicalCatalog(session,item.workspaceId??identity.principal.workspaceId,parts[0]!);if(!scope)continue;
    if(item.workspaceId&&scope.storageWorkspaceId!==item.workspaceId)continue;
    if(!await catalogBindingAccess(session,identity,{tenantId:session.tenantId,workspaceId:scope.storageWorkspaceId,kind:item.kind,id:scope.catalogName+(item.kind==='schema'?'.'+parts[1]:''),version:'current'},'read'))continue;
    const found=item.kind==='catalog'?await catalog.getCatalogMetadata(session,identity,scope.catalogId,context):parts.length===2?await catalog.getSchemaMetadata(session,identity,scope.catalogId,parts[1]!,context):new Denied(404,'not_found');
    if(!(found instanceof Denied))allowed.set(searchItemKey(item),{kind:item.kind,name:found.name,path:item.kind==='catalog'?null:scope.storageWorkspaceId===identity.principal.workspaceId?scope.catalogName:scope.publicName,ownerSubjectId:found.ownerSubjectId});
   }return allowed;
  },
  'catalog-table':async(session,identity,items,context)=>{
   const allowed=new Map<string,SearchMetadata>();
   for(const item of items){const parts=item.id.split('.');if(parts.length!==3)continue;const scope=await resolveCanonicalCatalog(session,item.workspaceId??identity.principal.workspaceId,parts[0]!);if(!scope||item.workspaceId&&scope.storageWorkspaceId!==item.workspaceId)continue;
    const found=await catalog.getTable(session,identity,{catalog:scope.catalogId,schema:parts[1]!,table:parts[2]!},context);if(found instanceof Denied)continue;
    const display=scope.storageWorkspaceId===identity.principal.workspaceId?scope.catalogName:scope.publicName;
    allowed.set(searchItemKey(item),{kind:'table',name:parts[2]!,path:`${display}.${parts[1]}`,ownerSubjectId:found.ownerSubjectId});}return allowed;
  },
  'catalog-function':async(session,identity,items,context)=>{
   const allowed=new Map<string,SearchMetadata>();
   for(const item of items){if(item.workspaceId)continue;const found=await catalog.functionVisible(session,identity,item.id,context);if(!found)continue;const parts=item.id.split('.');
    allowed.set(searchItemKey(item),{kind:'function',name:parts[2]!,path:parts[0]+'.'+parts[1],ownerSubjectId:found.owner});}return allowed;
  },
  'action-definition':async(session,identity,items,context)=>{
   const allowed=new Map<string,SearchMetadata>();for(const item of items){const found=await actions.getDefinition(session,identity,item.id,context);if(!(found instanceof Denied))allowed.set(`${item.kind}\u0000${item.id}`,{kind:'action-type',path:'/Actions'});}return allowed;
  },
  alert:async(session,identity,items,context)=>new Map((await Promise.all(items.map(async item=>{const found=await searchAlert(session,identity,item.id,context,{versionKey:policyKey});return found?[`${item.kind}\u0000${item.id}`,{path:'/Alerts',ownerSubjectId:found.ownerSubjectId}] as const:null;}))).filter((entry):entry is NonNullable<typeof entry>=>entry!==null)),
  // DAT-248 (M7): a automação aparece a quem o GET dela mostraria (o dono, ou quem tem regra de leitura); o link abre o item (#/automate?id=).
  automation:async(session,identity,items,context)=>new Map((await Promise.all(items.map(async item=>{const found=await searchAutomation(session,identity,item.id,context,{versionKey:policyKey});return found?[`${item.kind} ${item.id}`,{path:'/Automate',ownerSubjectId:found.ownerSubjectId}] as const:null;}))).filter((entry):entry is NonNullable<typeof entry>=>entry!==null)),
  job:async(session,identity,items)=>new Map((await Promise.all(items.map(async item=>{const found=await searchJob(session,identity,item.id,{versionKey:policyKey});return found?[`${item.kind}\u0000${item.id}`,{path:'/Jobs',ownerSubjectId:found.ownerSubjectId}] as const:null;}))).filter((entry):entry is NonNullable<typeof entry>=>entry!==null)),
  // DAT-248 (GOV-01): a metric view aparece só a quem o GET mostraria (regra da metric view e tabelas de origem legíveis).
  'metric-view':async(session,identity,items,context)=>new Map((await Promise.all(items.map(async item=>{if(item.workspaceId)return null;const found=await searchMetricView(session,identity,item.id,context,{policy:{versionKey:policyKey},catalog});return found?[`${item.kind}\u0000${item.id}`,{kind:'metric_view',name:found.name,path:null,ownerSubjectId:found.ownerSubjectId}] as const:null;}))).filter((entry):entry is NonNullable<typeof entry>=>entry!==null)),
  // DAT-248 (SRH-02, GOV-01): o modelo registrado aparece só a quem o GET mostraria (schema legível e regra do modelo).
  model:async(session,identity,items,context)=>new Map((await Promise.all(items.map(async item=>{if(item.workspaceId)return null;const found=await searchModel({catalog,policy:{versionKey:policyKey}},session,identity,item.id,context);return found?[`${item.kind}\u0000${item.id}`,{name:found.name,path:found.location,ownerSubjectId:found.ownerSubjectId}] as const:null;}))).filter((entry):entry is NonNullable<typeof entry>=>entry!==null)),
  volume:async(session,identity,items,context)=>new Map((await Promise.all(items.map(async item=>{const found=await searchVolume(session,identity,item.id,context,{versionKey:policyKey});return found?[`${item.kind}\u0000${item.id}`,{path:found.path,ownerSubjectId:found.ownerSubjectId}] as const:null;}))).filter((entry):entry is NonNullable<typeof entry>=>entry!==null)),
 };
}
