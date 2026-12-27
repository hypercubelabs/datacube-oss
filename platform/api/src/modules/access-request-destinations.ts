import { createAccessRequestDestinationsService } from '@datacube/policy';
import { isMetastoreAdmin,assertIdempotencyKey } from '@datacube/catalog';
import { workspacePrincipalEmail,workspaceAdminIdentity } from '@datacube/identity';
import { notificationDestinationPermissionTarget } from '@datacube/notifications';
import { isValid,Refusal } from '@datacube/contracts-ts';
import type { AccessRequestDestinationsRequest } from '@datacube/contracts-ts';
import { record } from '@datacube/audit';
import type { ApiModule } from '../module.ts';
import { authenticate,sessionRequirement,withIdentity } from '../auth.ts';
import { objectTarget } from '../object-target.ts';
import { metadataRevision } from './object-metadata.ts';
type Kind='catalog'|'schema'|'dataset'|'function'|'metastore';
const params={type:'object',properties:{kind:{type:'string',enum:['catalog','schema','dataset','function','metastore']},id:{type:'string',minLength:1,maxLength:128}},required:['kind','id'],additionalProperties:false} as const;
const module:ApiModule={name:'access-request-destinations',register(app,context){
 for(const method of ['GET','PUT'] as const)app.route<{Params:{kind:Kind;id:string}}>({method,url:'/v1/access-request-destinations/:kind/:id',onRequest:authenticate(context),schema:{params},handler:async(request,reply)=>{
  const result=await withIdentity(context,request,sessionRequirement,async({security,session,identity})=>{
   const {kind,id}=request.params,ctx={requestId:request.id};
   try{
    const service=createAccessRequestDestinationsService(security.policy,{target:objectTarget,isAdmin:isMetastoreAdmin,ownerEmail:workspacePrincipalEmail,notification:notificationDestinationPermissionTarget,adminIdentity:workspaceAdminIdentity,metastoreWorkspace:process.env.DATACUBE_DEFAULT_WORKSPACE??'default'});
    if(method==='GET')return await service.get(session,identity,kind,id,ctx);
    if(!isValid('AccessRequestDestinationsRequest',request.body))throw new Refusal(400,'invalid_schema');
    return await service.put(session,identity,kind,id,request.body as AccessRequestDestinationsRequest,metadataRevision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),ctx);
   }catch(error){if(!(error instanceof Refusal)||error.status>=500)throw error;await record(session,{principal:identity.principal,operation:'access-destinations.refused',resource:{kind,id},decision:'denied',policyVersion:'none',requestId:request.id,payload:{code:error.code}});return error;}
  });
  if(result instanceof Refusal)throw result;
  return reply.header('etag',`"${result.revision}"`).send(result);
 }});
}};
export default module;
