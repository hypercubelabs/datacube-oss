import {contentDigest,getArtifact,registerArtifact} from '@datacube/runs';
import {digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {ModelPredictionRequest,PortableModelArtifact,ResourceRef} from '@datacube/contracts-ts';
import type {TenantSession} from '@datacube/db';
import type {Principal} from '@datacube/contracts-ts';

export interface EndpointRow {endpoint_id:string;model_id:string;version_no:number;revision:number;enabled:boolean}

export async function findEndpoint(s:TenantSession,ws:string,id:string){
 return (await s.query<EndpointRow>('SELECT * FROM tess.endpoints WHERE tenant_id=$1 AND workspace_id=$2 AND endpoint_id=$3',[s.tenantId,ws,id])).rows[0]??null;
}

export const endpointId=(model:string,version:number)=>'ml-'+digest({model,version}).slice(7);
export const endpointRef=(s:TenantSession,ws:string,row:EndpointRow):ResourceRef=>
 ({tenantId:s.tenantId,workspaceId:ws,kind:'model-endpoint',id:row.endpoint_id,version:'r'+row.revision});

export async function portableArtifact(s:TenantSession,ref:ResourceRef,expected:string){
 const entry=await getArtifact(s,ref.workspaceId,'model',ref.id,ref.version);
 const content=entry?.content;
 if(!entry||entry.manifest.state!=='published'||entry.manifest.digest!==expected||!content||content.length>32768||contentDigest(content)!==expected)return null;
 let body:unknown;
 try{body=JSON.parse(content);}catch{return null;}
 if(!isValid('PortableModelArtifact',body))return null;
 const value=body as PortableModelArtifact;
 return value.features.length===value.coefficients.length?value:null;
}

/** Signature declared by the portable artifact itself: each variable is a numerical input and the output is prediction. It does nothing. */
export const portableSignature=(model:PortableModelArtifact)=>({
 inputs:{schemaVersion:'1',columns:model.features.map(name=>({name,type:'double' as const,nullable:false}))},
 outputs:{schemaVersion:'1',columns:[{name:'prediction',type:'double' as const,nullable:false}]},
});

export async function storePortableArtifact(s:TenantSession,actor:Principal,version:ResourceRef,model:PortableModelArtifact,requestId:string){
 if(model.features.length!==model.coefficients.length)throw new Refusal(400,'invalid_schema',[{field:'portable.coefficients',reason:'invalid'}]);
 const content=JSON.stringify(model),hash=contentDigest(content);
 const artifact={...version,kind:'model',id:'portable-model-'+digest({id:version.id,version:version.version}).slice(7)};
 await registerArtifact(s,{actor,requestId,owner:'registered-models'},{content,manifest:portableManifest(artifact,hash)});
 return {source:version,artifact,digest:hash};
}

export const portableManifest=(ref:ResourceRef,hash:string)=>({
 ref,kind:'model' as const,semver:'1.0.0',state:'published' as const,digest:hash,schemaVersion:'1' as const,
 apiCompatibility:{min:'1.0.0',max:'1.9.9'},runtimeCompatibility:{min:'1.0.0',max:'1.9.9'},
 dependencies:[],permissions:[],sbomDigest:hash,provenanceDigest:hash,
 signature:{keyId:'datacube-builtin',algorithm:'ed25519' as const,value:'artefato-declarativo-sem-assinatura'},
});

export function predict(model:PortableModelArtifact,body:unknown){
 const invalid=()=>new Refusal(400,'invalid_schema',[{field:'instances',reason:'invalid'}]);
 if(!isValid('ModelPredictionRequest',body))throw invalid();
 return (body as ModelPredictionRequest).instances.map(row=>{
  if(row.length!==model.features.length)throw invalid();
  const score=row.reduce((sum,value,index)=>sum+value*model.coefficients[index]!,model.intercept);
  return model.link==='logistic'?1/(1+Math.exp(-score)):score;
 });
}
