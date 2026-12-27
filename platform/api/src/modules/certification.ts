import { assertIdempotencyKey,assertCertificationAssignment,certificationKey,Denied } from '@datacube/catalog';
import { searchAppKind,lockDashboardCertification } from '@datacube/apps';
import { createObjectMetadataService,currentPolicyVersion,resolveCanonicalCatalog } from '@datacube/policy';
import { record } from '@datacube/audit';
import { assertValid,isValid,Refusal } from '@datacube/contracts-ts';
import type { ObjectCertification,CertificationRequest } from '@datacube/contracts-ts';
import type { ApiModule } from '../module.ts';
import { authenticate,sessionRequirement,withIdentity } from '../auth.ts';
import { objectTarget } from '../object-target.ts';
import { metadataRevision } from './object-metadata.ts';
const params={type:'object',properties:{kind:{type:'string',enum:['catalog','schema','dataset','notebook','dashboard','function']},id:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}},required:['kind','id'],additionalProperties:false};
const unwrap=<T>(value:T|Denied):T=>{if(value instanceof Denied)throw value.refusal;return value;};
const certification:ApiModule={name:'certification',register(app,context){
 for(const method of ['GET','PUT'] as const)app.route<{Params:{kind:ObjectCertification['kind'];id:string}}>({method,url:'/v1/certification/:kind/:id',onRequest:authenticate(context),schema:{params},handler:async(request,reply)=>{
  const result=await withIdentity(context,request,sessionRequirement,async({security,session:s,identity:i})=>{
   await s.query('SAVEPOINT common_certification');
   const done=async(value:ObjectCertification)=>{await s.query('RELEASE SAVEPOINT common_certification');return value;};
   try{
    const catalog=security.catalog;if(!catalog)throw new Refusal(503,'dependency_unavailable');
    const {kind,id}=request.params,ctx={requestId:request.id},canonical=kind==='dashboard'?'app':kind;
    const write=method==='PUT';
    if(kind==='dashboard'&&(write?!await lockDashboardCertification(s,i,id,ctx,catalog):await searchAppKind(s,i,id,ctx,catalog)!=='dashboard'))throw new Refusal(404,'not_found');
    // Table evolution can change dataset_id while preserving nome/revis. Solve under
    // the same moveTable locks, before authorization, ASSIGN and eventual replay.
    if(kind==='dataset'||write&&(kind==='catalog'||kind==='schema')){
     const lock=write?'pg_advisory_xact_lock':'pg_advisory_xact_lock_shared';
     for(const workspace of ['metastore',i.principal.workspaceId])await s.query(`SELECT ${lock}(hashtextextended($1,0))`,[`policies\n${s.tenantId}\n${workspace}`]);
    }
    const value=write&&isValid('CertificationRequest',request.body)?(request.body as CertificationRequest).certification:null;
    if(write&&!isValid('CertificationRequest',request.body))throw new Refusal(400,'invalid_schema');
    const expected=write?metadataRevision(request.headers['if-match']):0,key=write?assertIdempotencyKey(request.headers['idempotency-key']):'';
    if(kind==='notebook'||kind==='dashboard'){
     const asset=write?await catalog.certifyWorkspaceAsset(s,i,canonical as 'notebook'|'app',id,value,expected,key,ctx):unwrap(await catalog.getAsset(s,i,id,ctx));
     if(asset.kind!==canonical)throw new Refusal(404,'not_found');
     return done(assertValid<ObjectCertification>('ObjectCertification',{kind,id,certification:asset.certification??null,revision:asset.revision}));
    }
    // Function (catalog.schema.fn): Certification is the system tag of the function itself; ETag is the revision of its tags.
    if(kind==='function'){
     const metadata=createObjectMetadataService(security.policy,objectTarget);type Tags={tags:Array<{key:string;value?:string}>;revision:number};
     const status=(tags:Tags['tags'])=>{const v=tags.find(t=>t.key===certificationKey)?.value;return v==='certified'||v==='deprecated'?v:null;};
     if(!write){const own=await metadata.get(s,i,'tags',kind,id,{tags:[]},ctx) as Tags;return done(assertValid<ObjectCertification>('ObjectCertification',{kind,id,certification:status(own.tags),revision:own.revision}));}
     await metadata.authorize(s,i,kind,id,true,ctx,'tags');await assertCertificationAssignment({policy:security.policy},s,i,ctx);
     const before=await metadata.get(s,i,'tags',kind,id,{tags:[]},ctx) as Tags;
     const tags=[...before.tags.filter(t=>t.key!==certificationKey),...(value?[{key:certificationKey,value}]:[])];
     if(tags.length>50)throw new Refusal(400,'invalid_schema',[{field:'certification',reason:'invalid'}]);
     const after=await metadata.put(s,i,'tags',kind,id,{tags},expected,key,ctx) as Tags;
     return done(assertValid<ObjectCertification>('ObjectCertification',{kind,id,certification:status(after.tags),revision:after.revision}));
    }
    // It retains the CAS and the authority of the PUT of the object, including in common form.
    if(write){await createObjectMetadataService(security.policy,objectTarget).authorize(s,i,kind,id,true,ctx,'tags');await assertCertificationAssignment({policy:security.policy},s,i,ctx);}
    let object:{certification?:'certified'|'deprecated'|null;metadataRevision?:number;dataset?:{id:string}};
    if(kind==='catalog')object=unwrap(write?await catalog.updateCatalogMetadata(s,i,id,{certification:value},expected,key,ctx):await catalog.getCatalogMetadata(s,i,id,ctx));
    else if(kind==='schema'){
     const parts=id.split('.');if(parts.length!==2)throw new Refusal(404,'not_found');
     object=unwrap(write?await catalog.updateSchemaMetadata(s,i,parts[0]!,parts[1]!,{certification:value},expected,key,ctx):await catalog.getSchemaMetadata(s,i,parts[0]!,parts[1]!,ctx));
    }else{
     const target=await createObjectMetadataService(security.policy,objectTarget).authorize(s,i,kind,id,false,ctx);
     const workspaceId=target.workspaceId??i.principal.workspaceId;
     const lock=write?'pg_advisory_xact_lock':'pg_advisory_xact_lock_shared';
     if(workspaceId!==i.principal.workspaceId)await s.query(`SELECT ${lock}(hashtextextended($1,0))`,[`policies\n${s.tenantId}\n${workspaceId}`]);
     const table=await catalog.tableOfDataset(s,workspaceId,id);if(!table)throw new Refusal(404,'not_found');
     if(workspaceId!==i.principal.workspaceId){const scope=await resolveCanonicalCatalog(s,workspaceId,table.catalog);if(!scope)throw new Refusal(404,'not_found');table.catalog=scope.catalogId;}
     object=unwrap(write?await catalog.updateTableMetadata(s,i,table,{certification:value},expected,key,ctx):await catalog.getTable(s,i,table,ctx));
     if(object.dataset?.id!==id)throw new Refusal(404,'not_found');
    }
    if(object.metadataRevision===undefined)throw new Refusal(503,'dependency_unavailable');
    return done(assertValid<ObjectCertification>('ObjectCertification',{kind,id,certification:object.certification??null,revision:object.metadataRevision}));
   }catch(error){if(error instanceof Refusal&&error.status<500){
    await s.query('ROLLBACK TO SAVEPOINT common_certification');await s.query('RELEASE SAVEPOINT common_certification');
    await record(s,{principal:i.principal,operation:'certification.'+(method==='PUT'?'write':'read'),resource:{kind:request.params.kind==='dashboard'?'app':request.params.kind,id:request.params.id},decision:'denied',policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,security.policy.versionKey),requestId:request.id,payload:{code:error.code}});
    return error;
   }throw error;}
  });
  if(result instanceof Refusal)throw result;
  return reply.header('etag',`"${result.revision}"`).send(result);
 }});
}};
export default certification;
