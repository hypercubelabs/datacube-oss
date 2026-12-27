import {digest, Refusal} from '@datacube/contracts-ts';
import type {ObjectList, ResourceRef, SemanticSearch, Source} from '@datacube/contracts-ts';
import {unwrap} from '@datacube/catalog';
import type {ObjectListOptions} from '@datacube/ontology';
import type {TessOptions} from './index.ts';
import type {Scope, Context} from './store.ts';
import {hidden, createStore} from './store.ts';
import type {createReader,Evidence} from './sources.ts';
import type {EvalError} from './evaluation-target.ts';

/** Private receipt: Borders of queries are also sources, even when there are no lines. */
export interface EvaluationProvenance {
  v:1; policy:'evaluation-read-only'; agent:ResourceRef; conversation:ResourceRef; owner:ResourceRef;
  startedAt:number; deadlineAt:number; durationMs:number; error:EvalError|null;
  sources:Source[]; modelInvocations:ResourceRef[];
  objects:Array<{query:ObjectListOptions; digest:string;accessDigest:string}>;
  searches:Array<{id:string; indexes:Array<{ref:ResourceRef;generation:number;modelDigest:string}>;digest:string}>;
}
export const evaluationTools = new Set(['query_objects','semantic_search']);
export class UnsupportedEvaluationTool extends Error {}
export const objectPageDigest=(page:ObjectList)=>digest({items:page.items.map(({policyVersion:_,...record})=>record),more:page.nextCursor!==null});
/** The global version of policies is not object content. ACL, writing and snapshot remain revalided by the owner. */
export function evaluationSource(item:Evidence):Evidence{
  if(item.source.resource.kind!=='object')return item;
  const {policyVersion:_,...record}=JSON.parse(item.content) as Record<string,unknown>;
  const content=JSON.stringify(record),contentDigest=digest(content),source={...item.source,contentDigest,
    snapshot:{...item.source.snapshot,digest:contentDigest},citationId:`s-${digest({actual:item.source.resource,contentDigest}).slice(7,39)}`};
  return {...item,content,source};
}
export const searchDigest=(search:SemanticSearch)=>digest(search.results.map(({source,...result})=>{
  const {policyVersion:_,...stable}=source;return {...result,source:stable};
}));
export function evaluationEvidence(options:TessOptions,ctx:Context,reader:ReturnType<typeof createReader>){
  async function objectAccess(scope:Scope,typeId:string){
    if(!options.ontology?.queryEvidence)throw new Refusal(503,'dependency_unavailable');
    const {session:s,identity:i}=scope;
    // Only Ontology knows effective ACL, compiled filters and the current vector of fontes/projetion.
    return unwrap(await options.ontology.queryEvidence(s,i,{tenantId:s.tenantId,workspaceId:i.principal.workspaceId,kind:'object-type',id:typeId,version:'current'},ctx)).digest;
  }
  async function indexes(scope:Scope,ids:string[]){
    if(!options.semantic?.getIndex)throw new Refusal(503,'dependency_unavailable');
    const result=[];
    for(const id of ids){
      const head=await options.semantic.getIndex(scope.session,scope.identity,id,ctx);
      if(head.state!=='ready')throw hidden();
      result.push({ref:head.ref,generation:head.generation,modelDigest:head.modelDigest});
    }
    return result;
  }
  async function validate(scope:Scope,p:EvaluationProvenance){
    const {session:s,identity:i}=scope;
    if(i.delegate||i.principal.delegatedSubjectId!==undefined||i.principal.subjectKind!=='human'||p.v!==1||p.policy!=='evaluation-read-only')throw hidden();
    const store=createStore(options.policy,ctx);
    await store.allow(s,i,p.owner,'read');
    for(const entry of p.objects){
      if(!options.ontology)throw new Refusal(503,'dependency_unavailable');
      await store.allow(s,i,{...p.agent,kind:'tool',id:'query_objects'},'invoke');
      if(await objectAccess(scope,entry.query.type)!==entry.accessDigest)throw hidden();
      const page=unwrap(await options.ontology.listObjects(s,i,entry.query,ctx));
      if(page.items.some(item=>item.state!=='fresh')||objectPageDigest(page)!==entry.digest)throw hidden();
    }
    for(const entry of p.searches){
      if(!options.semantic)throw new Refusal(503,'dependency_unavailable');
      await store.allow(s,i,{...p.agent,kind:'tool',id:'semantic_search'},'invoke');
      if(digest(await indexes(scope,entry.indexes.map(v=>v.ref.id)))!==digest(entry.indexes))throw hidden();
      const search=await options.semantic.getSearch(s,i,entry.id,ctx);
      if(search.state!=='succeeded'||searchDigest(search)!==entry.digest)throw hidden();
    }
    for(const source of p.sources){
      if(source.resource.kind==='object'){
        if(!options.ontology)throw new Refusal(503,'dependency_unavailable');
        if(unwrap(await options.ontology.getObject(s,i,source.resource.id,ctx)).state!=='fresh')throw hidden();
      }
      const fresh=evaluationSource(await reader.read(scope,source.resource));
      if(fresh.source.contentDigest!==source.contentDigest)throw hidden();
    }
  }
  return {indexes,objectAccess,validate:async(scope:Scope,p:EvaluationProvenance)=>{
    try{await validate(scope,p);}catch(error){
      // A different review is an old source, not a conflict of evaluation editing.
      if(error instanceof Refusal&&[403,404,409].includes(error.status))throw hidden();
      throw error;
    }
  }};
}
