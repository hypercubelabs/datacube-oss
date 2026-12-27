import { assertIdempotencyKey, governedTagDefinitions, createGovernedTagsService, inheritedGovernedTags, isGovernedKey } from '@datacube/catalog';
import { assertValid, isValid, Refusal } from '@datacube/contracts-ts';
import { createObjectMetadataService } from '@datacube/policy';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';
import { objectTarget } from '../object-target.ts';
const kinds = ['catalog','schema','dataset','column','job','pipeline','compute','notebook','dashboard','compute_pool','volume','view','function','model','file','alert','tess_agent'];
const params = {type:'object',properties:{kind:{type:'string',enum:kinds},id:{type:'string',minLength:1,maxLength:512}},required:['kind','id'],additionalProperties:false};
export function metadataRevision(raw: unknown): number {
  const match = typeof raw === 'string' && /^"([1-9][0-9]{0,8})"$/.exec(raw);
  if (!match) throw new Refusal(400,'invalid_schema',[{field:'if-match',reason:raw === undefined ? 'required' : 'invalid'}]);
  return Number(match[1]);
}
const metadata: ApiModule = {name:'object-metadata',register(app,context) {
  app.get<{Querystring:{prefix?:string;valuePrefix?:string}}>('/v1/tags/keys',{onRequest:authenticate(context),schema:{querystring:{type:'object',properties:{prefix:{type:'string',maxLength:256,pattern:'^[^\u0000]*$'},valuePrefix:{type:'string',maxLength:256,pattern:'^[^\u0000]*$'}},additionalProperties:false}}},request=>withIdentity(context,request,sessionRequirement,async({security,session,identity})=>{
    const prefix=request.query.prefix??'',valuePrefix=request.query.valuePrefix,ctx={requestId:request.id};
    const keys=await createObjectMetadataService(security.policy,objectTarget).keys(session,identity,prefix,ctx,valuePrefix);
    const visible=await createGovernedTagsService(security.policy).list(session,identity,ctx),byKey=new Map(keys.items.map(item=>[item.key,item]));
    for(const tag of visible.items)if(tag.key.startsWith(prefix)){
      const old=byKey.get(tag.key),allowed=(tag.allowedValues??[]).filter(value=>valuePrefix===undefined||value.startsWith(valuePrefix));
      const values=[...new Set([...(old?.values??[]),...allowed])].slice(0,100);
      if(valuePrefix===undefined||values.length)byKey.set(tag.key,{key:tag.key,values});
    }
    return {items:[...byKey.values()].sort((a,b)=>a.key.localeCompare(b.key)).slice(0,200)};
  }));
  for (const method of ['GET','PUT'] as const) app.route<{Params:{kind:string;id:string};Querystring:{includeInherited?:string}}>({method,url:'/v1/tags/:kind/:id',onRequest:authenticate(context),schema:{params,querystring:{type:'object',properties:{includeInherited:{type:'string',enum:['true','false']}},additionalProperties:false}},handler:async(request,reply)=>{
    const result = await withIdentity(context,request,sessionRequirement,async({security,session,identity})=>{
      try {
      const service = createObjectMetadataService(security.policy,objectTarget), {kind,id}=request.params, ctx={requestId:request.id};
      const decorate=async(value:object)=>{const definitions=await governedTagDefinitions(session,identity.principal.workspaceId),raw=value as {tags:Array<{key:string;value?:string}>;revision:number};return {...raw,tags:raw.tags.map(tag=>({...tag,governed:['catalog','schema','dataset','column','volume','view','function','model'].includes(kind)&&definitions.has(tag.key),system:tag.key.startsWith('system.')||isGovernedKey(new Map(),tag.key)}))};};
      if (method==='GET') {
        const own=await decorate(await service.get(session,identity,'tags',kind,id,{tags:[]},ctx)) as {tags:Array<{key:string;value?:string;governed:boolean;system:boolean}>;revision:number};
        if(request.query.includeInherited!=='true')return own;
        const inherited=await inheritedGovernedTags(session,identity.principal.workspaceId,kind,id,own.tags);
        return {...own,tags:[...own.tags,...inherited.map(t=>({...t,governed:true,system:t.key.startsWith('system.')||isGovernedKey(new Map(),t.key)}))]};
      }
      if (!isValid('ObjectTagsRequest',request.body)) throw new Refusal(400,'invalid_schema');
      const value=request.body as unknown as {tags:Array<{key:string;value?:string}>};
      if (new Set(value.tags.map(t=>t.key)).size!==value.tags.length||value.tags.some(t=>isGovernedKey(new Map(),t.key))) throw new Refusal(400,'invalid_schema');
      const before=await service.tagsForWrite(session,identity,kind,id,ctx) as {tags:Array<{key:string;value?:string}>};
      // System tags (system.*, class.*, ai.*) have an owner; the common editor preserves all.
      const tags=[...before.tags.filter(tag=>isGovernedKey(new Map(),tag.key)),...value.tags];
      if(tags.length>50)throw new Refusal(400,'invalid_schema');
      return await decorate(await service.put(session,identity,'tags',kind,id,{tags},metadataRevision(request.headers['if-match']),assertIdempotencyKey(request.headers['idempotency-key']),ctx));
      } catch(error) {if(error instanceof Refusal && error.status<500)return error;throw error;}
    });
    // Confirms the refusal audit before converting it to HTTP error.
    if(result instanceof Refusal)throw result;
    const value=assertValid('ObjectTags',result);
    return reply.header('etag',`"${value.revision}"`).send(value);
  }});
}};
export default metadata;
