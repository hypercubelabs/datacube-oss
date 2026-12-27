import {assertIdempotencyKey,unwrap} from '@datacube/catalog';
import type {Denied} from '@datacube/catalog';
import {Refusal} from '@datacube/contracts-ts';
import type {FastifyRequest} from 'fastify';
import {listAccess,requestAccess,transitionAccess} from '../marketplace/access.ts';
import {getListing,listListings,saveListing,transitionListing} from '../marketplace/listings.ts';
import type {ListingQuery} from '../marketplace/listings.ts';
import {getProvider,listProviders,saveProvider} from '../marketplace/providers.ts';
import type {Context,PageQuery} from '../marketplace/shared.ts';
import {authenticate,sessionRequirement,withIdentity} from '../auth.ts';
import type {ApiModule} from '../module.ts';

const root='/v1/marketplace';
const params={type:'object',required:['id'],additionalProperties:false,properties:{id:{type:'string',pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'}}};
const paging={limit:{type:'string',pattern:'^(100|[1-9][0-9]?)$'},cursor:{type:'string',maxLength:2048},manage:{type:'string',enum:['true','false']}};
const query=(extra:Record<string,unknown>={})=>({type:'object',additionalProperties:false,properties:{...paging,...extra}});
const detailQuery={type:'object',additionalProperties:false,properties:{manage:paging.manage}};
function page(q:{limit?:string;cursor?:string;manage?:string}):PageQuery{return {limit:q.limit===undefined?20:Number(q.limit),cursor:q.cursor,manage:q.manage==='true'};}
function revision(r:FastifyRequest){const h=r.headers['if-match'];if(typeof h!=='string'||!/^"[1-9][0-9]{0,8}"$/.test(h))throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:h===undefined?'required':'invalid'}]);return Number(h.slice(1,-1));}
function commandRevision(r:FastifyRequest){if(r.body!==undefined&&r.body!==null&&(typeof r.body!=='object'||Array.isArray(r.body)||Object.keys(r.body).length))throw new Refusal(400,'invalid_schema');return revision(r);}
const key=(r:FastifyRequest)=>assertIdempotencyKey(r.headers['idempotency-key']);
const module:ApiModule={name:'marketplace',register(app,context){
 const auth={onRequest:authenticate(context)};
 const run=async<T>(r:FastifyRequest,work:(c:Context)=>Promise<T|Denied>):Promise<T>=>unwrap<T>(await withIdentity(context,r,sessionRequirement,({session,identity,security})=>work({s:session,i:identity,policy:security.policy,requestId:r.id})));
 const send=async<T extends {revision:number}>(reply:{header:(k:string,v:string)=>unknown;code:(n:number)=>unknown;send:(v:T)=>unknown},value:Promise<T>,status=200)=>{const result=await value;reply.header('etag',`"${result.revision}"`);reply.code(status);return reply.send(result);};
 app.get<{Querystring:Record<string,string|undefined>}>(root+'/providers',{...auth,schema:{querystring:query()}},r=>run(r,c=>listProviders(c,page(r.query))));
 app.get<{Params:{id:string};Querystring:{manage?:string}}>(root+'/providers/:id',{...auth,schema:{params,querystring:detailQuery}},async(r,reply)=>send(reply,run(r,c=>getProvider(c,r.params.id,r.query.manage==='true'))));
 app.post(root+'/providers',auth,async(r,reply)=>send(reply,run(r,c=>saveProvider(c,null,r.body,null,key(r))),201));
 app.put<{Params:{id:string}}>(root+'/providers/:id',{...auth,schema:{params}},async(r,reply)=>send(reply,run(r,c=>saveProvider(c,r.params.id,r.body,revision(r),key(r)))));
 const filters=Object.fromEntries(['q','providerId','category','access','sort'].map(name=>[name,{type:'string',maxLength:256}]));
 const multi={type:'array',items:{type:'string',minLength:1,maxLength:128},maxItems:100};
 app.get<{Querystring:{limit?:string;cursor?:string;manage?:string;q?:string;providerId?:string;category?:string;access?:string;sort?:string;providers?:string[];categories?:string[]}}>(root+'/listings',{...auth,schema:{querystring:query({...filters,providers:multi,categories:multi})}},r=>run(r,c=>listListings(c,{...r.query,...page(r.query)} as ListingQuery)));
 app.get<{Params:{id:string};Querystring:{manage?:string}}>(root+'/listings/:id',{...auth,schema:{params,querystring:detailQuery}},async(r,reply)=>send(reply,run(r,c=>getListing(c,r.params.id,r.query.manage==='true'))));
 app.post(root+'/listings',auth,async(r,reply)=>send(reply,run(r,c=>saveListing(c,null,r.body,null,key(r))),201));
 app.put<{Params:{id:string}}>(root+'/listings/:id',{...auth,schema:{params}},async(r,reply)=>send(reply,run(r,c=>saveListing(c,r.params.id,r.body,revision(r),key(r)))));
 for(const action of ['publish','unpublish'] as const)app.post<{Params:{id:string}}>(root+'/listings/:id/'+action,{...auth,schema:{params}},async(r,reply)=>send(reply,run(r,c=>transitionListing(c,r.params.id,action,commandRevision(r),key(r)))));
 app.delete<{Params:{id:string}}>(root+'/listings/:id',{...auth,schema:{params}},async(r,reply)=>send(reply,run(r,c=>transitionListing(c,r.params.id,'archive',commandRevision(r),key(r)))));
 app.post<{Params:{id:string}}>(root+'/listings/:id/access',{...auth,schema:{params}},async(r,reply)=>send(reply,run(r,c=>requestAccess(c,r.params.id,r.body,key(r)))));
 app.get<{Querystring:Record<string,string|undefined>}>(root+'/access',{...auth,schema:{querystring:query({q:{type:'string',maxLength:256},status:{type:'string',enum:['Pending','Installed','Removed','Rejected','Cancelled','Revoked']},mode:{type:'string',enum:['instant','request']},listingId:params.properties.id})}},r=>run(r,c=>listAccess(c,{...page(r.query),q:r.query.q,status:r.query.status,mode:r.query.mode,listingId:r.query.listingId})));
 for(const action of ['approve','reject','cancel','uninstall','restore','revoke'] as const)app.post<{Params:{id:string}}>(root+'/access/:id/'+action,{...auth,schema:{params}},async(r,reply)=>send(reply,run(r,c=>transitionAccess(c,r.params.id,action,commandRevision(r),key(r)))));
}};
export default module;
