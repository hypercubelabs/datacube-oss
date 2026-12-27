import {Refusal,isValid} from '@datacube/contracts-ts';
import {assertIdempotencyKey,lockWorkspace,unwrap} from '@datacube/catalog';
import {createVisualPrepService,beforeTrashVisualPrep} from '@datacube/pipelines';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import type {ApiModule} from '../module.ts';
const expected=(v:unknown)=>{const m=typeof v==='string'?/^"([1-9][0-9]{0,8})"$/.exec(v):null;if(!m)throw new Refusal(400,'invalid_schema');return Number(m[1]);};
const id={type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'};
const visualPrep:ApiModule={name:'visual-preparations',register(app,context){
 let service:ReturnType<typeof createVisualPrepService>|undefined;
 const need=()=>{if(!context.runs||!context.security?.catalog)throw new Refusal(503,'dependency_unavailable');return service??=createVisualPrepService({runs:context.runs,catalog:context.security.catalog,policy:context.security.policy});};
 context.security?.catalog?.registerAssetTrashDependent('visual-preparations',{beforeTrash:async(s,i,asset)=>{if(asset.kind==='pipeline')await beforeTrashVisualPrep(s,i,asset.id);}});
 const opts={onRequest:authenticate(context),bodyLimit:65536,schema:{params:{type:'object',properties:{id},required:['id'],additionalProperties:false}}};
 app.get<{Querystring:{cursor?:string}}>('/v1/visual-preparations',{onRequest:authenticate(context),schema:{querystring:{type:'object',properties:{cursor:id},additionalProperties:false}}},r=>withIdentity(context,r,sessionRequirement,({session,identity})=>need().list(session,identity,r.query.cursor??null,{requestId:r.id})));
 app.post('/v1/visual-preparations',{onRequest:authenticate(context),bodyLimit:65536},async(r,p)=>p.code(201).send(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().put(session,identity,null,r.body,null,assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}))));
 // DAT-281 (VDP-01): Import file › The visual data prep and Export of .designer.ipynb.
 app.post('/v1/visual-preparations::import',{onRequest:authenticate(context),bodyLimit:2097152},async(r,p)=>p.code(201).send(await withIdentity(context,r,sessionRequirement,({session,identity})=>need().importFile(session,identity,r.body,assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}))));
 app.get<{Params:{id:string}}>('/v1/visual-preparations/:id/export',opts,async(r,p)=>{const file=await withIdentity(context,r,sessionRequirement,({session,identity})=>need().exportFile(session,identity,r.params.id,{requestId:r.id}));return p.header('content-disposition',`attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`).send(file.notebook);});
 app.get<{Params:{id:string}}>('/v1/visual-preparations/:id',opts,r=>withIdentity(context,r,sessionRequirement,({session,identity})=>need().get(session,identity,r.params.id,{requestId:r.id})));
 app.put<{Params:{id:string}}>('/v1/visual-preparations/:id',opts,r=>withIdentity(context,r,sessionRequirement,({session,identity})=>need().put(session,identity,r.params.id,r.body,expected(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id})));
 app.delete<{Params:{id:string}}>('/v1/visual-preparations/:id',opts,async(r,p)=>{
  assertIdempotencyKey(r.headers['idempotency-key']);
  await withIdentity(context,r,sessionRequirement,async({session,identity})=>{await lockWorkspace(session,identity.principal.workspaceId);const c={requestId:r.id},recipe=await need().get(session,identity,r.params.id,c);if(recipe.revision!==expected(r.headers['if-match']))throw new Refusal(409,'revision_conflict');unwrap(await context.security!.catalog!.trashEntry(session,identity,recipe.id,recipe.revision,c));});
  return p.code(204).send();
 });
 app.post<{Params:{id:string}}>('/v1/visual-preparations/:id/preview',opts,async(r,p)=>{const result=await withIdentity(context,r,sessionRequirement,({session,identity})=>need().preview(session,identity,r.params.id,r.body,assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id}));return p.code(202).header('location',`/v1/runs/${result.run.ref.id}`).send(result.run);});
 app.post<{Params:{id:string}}>('/v1/visual-preparations/:id/runs',opts,async(r,p)=>{if(!isValid('VisualPrepCommand',r.body))throw new Refusal(400,'invalid_schema');const result=await withIdentity(context,r,sessionRequirement,async({session,identity})=>{
  await session.query('SAVEPOINT visual_prep_admission');
  try{const run=await need().run(session,identity,r.params.id,expected(r.headers['if-match']),assertIdempotencyKey(r.headers['idempotency-key']),{requestId:r.id});await session.query('RELEASE SAVEPOINT visual_prep_admission');return run;}
  catch(error){if(!(error instanceof Refusal))throw error;await session.query('ROLLBACK TO SAVEPOINT visual_prep_admission');await session.query('RELEASE SAVEPOINT visual_prep_admission');
    if(error.status===429&&error.details.some(d=>d.field==='compute.capacity'))await context.runs!.requestCapacity(session,identity,{tenantId:session.tenantId,workspaceId:identity.principal.workspaceId,kind:'runtime',id:'python-3.12-data',version:'1'},{requestId:r.id});
    return error;
  }
 });if(result instanceof Refusal)throw result;return p.code(202).header('location',`/v1/runs/${result.ref.id}`).header('etag',`"${result.revision}"`).send(result);});
 app.get<{Params:{id:string};Querystring:{archived?:'true'|'false';cursor?:string}}>('/v1/visual-preparations/:id/runs',{...opts,schema:{...opts.schema,querystring:{type:'object',additionalProperties:false,properties:{archived:{type:'string',enum:['true','false']},cursor:{type:'string',minLength:1,maxLength:512}}}}},r=>withIdentity(context,r,sessionRequirement,({session,identity})=>need().history(session,identity,r.params.id,{requestId:r.id},{archived:r.query.archived==='true',...(r.query.cursor?{cursor:r.query.cursor}:{})})));
 app.post<{Params:{id:string;runId:string}}>('/v1/visual-preparations/:id/runs/:runId/lifecycle',{...opts,schema:{params:{type:'object',properties:{id,runId:id},required:['id','runId'],additionalProperties:false}}},async(r,p)=>{const key=assertIdempotencyKey(r.headers['idempotency-key']),revision=expected(r.headers['if-match']);const value=await withIdentity(context,r,sessionRequirement,({session,identity})=>need().setHistoryArchived(session,identity,r.params.id,r.params.runId,r.body,revision,key,{requestId:r.id}));return p.code(201).header('etag',`"${value.historyRevision}"`).send(value);});
}};
export default visualPrep;
