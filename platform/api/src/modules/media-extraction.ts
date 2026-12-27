import { Refusal } from '@datacube/contracts-ts';
import { assertIdempotencyKey, unwrap } from '@datacube/catalog';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { mediaExtractionFor } from '../media-runtime.ts';
import type { ApiModule } from '../module.ts';

type Params={id:string;property:string;extractionId:string};
type Query={limit?:string;cursor?:string;q?:string};
const page=(q:Query)=>({...q.cursor?{cursor:q.cursor}:{},...q.q!==undefined?{q:q.q}:{},...(q.limit===undefined?{}:{limit:Number(q.limit)})});
const base='/v1/objects/:id/properties/:property/extractions';
const module:ApiModule={name:'media-extraction',register(app,context){
 const auth={onRequest:authenticate(context)};
 const query={type:'object',additionalProperties:false,properties:{limit:{type:'string',pattern:'^[1-9][0-9]{0,2}$'},cursor:{type:'string',minLength:1,maxLength:2048},q:{type:'string',maxLength:256}}} as const;
 app.post<{Params:Params}>(base,auth,async(r,reply)=>{
  const m=typeof r.headers['if-match']==='string'?/^"([1-9][0-9]{0,8})"$/.exec(r.headers['if-match']):null;if(!m)throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:r.headers['if-match']===undefined?'required':'invalid'}]);
  const key=assertIdempotencyKey(r.headers['idempotency-key']);
  const result=unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>mediaExtractionFor(context).create(session,identity,r.params.id,r.params.property,r.body,Number(m[1]),key,{requestId:r.id})));
  return reply.code(202).header('location',`/v1/objects/${encodeURIComponent(r.params.id)}/properties/${encodeURIComponent(r.params.property)}/extractions/${encodeURIComponent(result.id)}`).send(result);
 });
 app.get<{Params:Params;Querystring:Query}>(base,{...auth,schema:{querystring:query}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>mediaExtractionFor(context).list(session,identity,r.params.id,r.params.property,page(r.query),{requestId:r.id}))));
 app.get<{Params:Params}>(`${base}/:extractionId`,auth,async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>mediaExtractionFor(context).get(session,identity,r.params.id,r.params.property,r.params.extractionId,{requestId:r.id}))));
 app.get<{Params:Params;Querystring:Query}>(`${base}/:extractionId/segments`,{...auth,schema:{querystring:query}},async r=>unwrap(await withIdentity(context,r,sessionRequirement,({session,identity})=>mediaExtractionFor(context).segments(session,identity,r.params.id,r.params.property,r.params.extractionId,page(r.query),{requestId:r.id}))));
}};
export default module;
