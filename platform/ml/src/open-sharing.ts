// ML is the only owner of the shared artifact (CAT-07); Catalog delivers only ephemeral capabilities and linked to the session.
// The capture uses native reading with the actual identity of the publisher (namespace, model and version policy) and accepts only registered versions
// with portable artifact; the delivery relays the artifact by the published manifest and confers the trapped digest. Nothing executes.
import {consumeOpenSharingModelClaim,Denied,hidden} from '@datacube/catalog';
import type {OpenSharingModelArtifact,OpenSharingModelCapture,OpenSharingModelPort,OpenSharingModelVersionBinding} from '@datacube/catalog';
import {digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {RegisteredModelVersion} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import {withWorkspaceScope} from '@datacube/db';
import {contentDigest,getArtifact} from '@datacube/runs';
import {modelRow} from './model-store.ts';
import type {RegisteredModelsService} from './index.ts';

type NativeModels=Pick<RegisteredModelsService,'getMetadata'|'version'|'versions'>;
const portableVersion=(v:RegisteredModelVersion):OpenSharingModelVersionBinding|null=>v.state==='registered'&&v.artifact&&v.digest&&v.artifact.kind==='model'?{number:v.number,artifactId:v.artifact.id,artifactVersion:v.artifact.version,digest:v.digest}:null;
export function createOpenSharingModelPort(models:NativeModels):OpenSharingModelPort{
 return {
  async capture(c,proof):Promise<OpenSharingModelCapture|Denied>{
   const grant=consumeOpenSharingModelClaim(c.session,c.identity,proof);
   if(grant.kind!=='capture'||grant.workspaceId!==c.identity.principal.workspaceId)throw new Refusal(403,'forbidden');
   const ctx={requestId:c.requestId},r=grant.request;
   const model=await models.getMetadata(c.session,c.identity,r.modelId,ctx);
   if(model instanceof Denied||model.ref.workspaceId!==grant.workspaceId||model.ref.tenantId!==c.session.tenantId||model.registry!=='catalog'||model.deletedAt)return hidden();
   const row=await modelRow(c.session,grant.workspaceId,r.modelId);if(!row||!row.catalog_name||!row.schema_name)return hidden();
   const versions:OpenSharingModelVersionBinding[]=[];
   if(r.versions){
    for(const number of r.versions){
     const v=await models.version(c.session,c.identity,r.modelId,number,ctx);if(v instanceof Denied)return v;
     const bound=portableVersion(v);if(!bound||!await portable(c.session,grant.workspaceId,bound))throw new Refusal(422,'capability_unsupported',[{field:'versions',reason:'unsupported'}],{message:`Version ${number} has no portable artifact to share.`});
     versions.push(bound);
    }
   }else{
    let cursor:string|undefined;
    do{const page=await models.versions(c.session,c.identity,r.modelId,{limit:100,...(cursor?{cursor}:{})},ctx);if(page instanceof Denied)return page;
     for(const item of page.items){
      if(item.state!=='registered')continue;
      const v=await models.version(c.session,c.identity,r.modelId,item.number,ctx);if(v instanceof Denied)continue;
      const bound=portableVersion(v);if(bound&&await portable(c.session,grant.workspaceId,bound))versions.push(bound);
     }
     cursor=page.nextCursor??undefined;
    }while(cursor&&versions.length<100);
   }
   versions.sort((a,b)=>a.number-b.number);
   return {modelId:r.modelId,catalog:row.catalog_name,schema:row.schema_name,name:row.name,owner:{subjectId:row.owner_subject_id,kind:'human'},versions};
  },
  // Read from the recipient session: the record and artifact live in the workspace of PUBLICADOR (explicit scope, such as notebook authority).
  async state(s,workspaceId,modelId){
   const row=await withWorkspaceScope(s,workspaceId,()=>modelRow(s,workspaceId,modelId));
   if(!row||row.deleted_at||!row.catalog_name||!row.schema_name)return null;
   return {stamp:digest({id:row.model_id,catalog:row.catalog_name,schema:row.schema_name,name:row.name,revision:row.revision,namespace:row.namespace_generation}),owner:{subjectId:row.owner_subject_id,kind:'human'}};
  },
  async artifact(c,proof):Promise<OpenSharingModelArtifact|Denied>{
   const grant=consumeOpenSharingModelClaim(c.session,c.identity,proof);
   if(grant.kind!=='read')throw new Refusal(403,'forbidden');
   const b=grant.binding,content=await withWorkspaceScope(c.session,b.workspaceId,()=>portable(c.session,b.workspaceId,b.version));
   if(!content)return hidden();
   const live=(await withWorkspaceScope(c.session,b.workspaceId,()=>c.session.query<{artifact_digest:string}>('SELECT artifact_digest FROM tess.registered_model_versions WHERE tenant_id=$1 AND workspace_id=$2 AND model_id=$3 AND version_no=$4',[c.session.tenantId,b.workspaceId,b.modelId,b.version.number]))).rows[0];
   if(!live||live.artifact_digest!==b.version.digest)return hidden();
   return {bytes:Buffer.from(content,'utf8'),digest:b.version.digest};
  },
 };
}
/** The portable artifact published with exactly the digest stuck, or null. */
async function portable(s:TenantSession,ws:string,v:OpenSharingModelVersionBinding):Promise<string|null>{
 const entry=await getArtifact(s,ws,'model',v.artifactId,v.artifactVersion);
 const content=entry?.content;
 if(!entry||entry.manifest.state!=='published'||entry.manifest.digest!==v.digest||!content||content.length>32768||contentDigest(content)!==v.digest)return null;
 let body:unknown;try{body=JSON.parse(content);}catch{return null;}
 return isValid('PortableModelArtifact',body)?content:null;
}
