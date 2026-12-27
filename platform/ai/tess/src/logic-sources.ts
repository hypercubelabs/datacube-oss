import {digest,isValid,Refusal} from '@datacube/contracts-ts';
import type {ResourceRef,TypedValue,ObjectRecord,ObjectQuery,SemanticSearch} from '@datacube/contracts-ts';
import {unwrap} from '@datacube/catalog';
import {acceptsValue} from '@datacube/ontology';
import type {TenantSession} from '@datacube/db';
import type {ResolvedIdentity} from '@datacube/identity';
import {bad,missing,pathValue,templateRefs,uniqueEvidence,textOf} from './logic-types.ts';
import type {Options,Context,Evidence,Variable,Binding,Stage} from './logic-types.ts';

export function createLogicSources(options:Options){
  function selected(record:ObjectRecord,select:string[]){
    if(record.state!=='fresh')throw missing();
    const properties:Record<string,TypedValue>=Object.create(null);
    for(const key of select){if(!Object.hasOwn(record.properties,key))throw missing();properties[key]=record.properties[key]!;}
    const evidence:Evidence={kind:'object',object:record.object,select,digest:digest(properties)};
    return {value:{objectId:record.object.objectId,properties},evidence:[evidence]} satisfies Variable;
  }
  async function object(s:TenantSession,i:ResolvedIdentity,id:string,type:ResourceRef,select:string[],ctx:Context){
    if(!options.ontology)throw new Refusal(503,'dependency_unavailable');
    if(type.tenantId!==s.tenantId||type.workspaceId!==i.principal.workspaceId||type.kind!=='object-type')throw missing();
    const record=unwrap(await options.ontology.getObject(s,i,id,ctx));
    if(record.object.typeId!==type.id)throw missing();return selected(record,select);
  }
  async function objectQuery(s:TenantSession,i:ResolvedIdentity,query:ObjectQuery,ctx:Context):Promise<Variable>{
    if(!options.ontology)throw new Refusal(503,'dependency_unavailable');
    if(query.orderBy.length===0){
      if(query.type.tenantId!==s.tenantId||query.type.workspaceId!==i.principal.workspaceId||query.type.kind!=='object-type')throw missing();
      const type=unwrap(await options.ontology.getTypeVersion(s,i,query.type.id,query.type.version,ctx));
      query={...query,type:type.ref,orderBy:[{property:type.identifierProperty,direction:'asc'}]};
    }
    let accessDigest:string|undefined;
    if(options.ontology.queryEvidence){
      accessDigest=unwrap(await options.ontology.queryEvidence(s,i,query.type,ctx)).digest;
    }else if(ctx.evaluation)throw new Refusal(503,'dependency_unavailable');
    const page=unwrap(await options.ontology.queryObjects(s,i,query,ctx));
    if(page.page.partial)throw missing();
    const rows=page.items.map(record=>selected(record,query.select));
    // Selection and predicates are allowed by the owner even when the query returns zero lines.
    // Digest includes selected objetos/revisons and page border, without storing extra properties.
    const fingerprint=digest({rows:rows.map(r=>({value:r.value,evidence:r.evidence})),
      ...(accessDigest?{accessDigest}:{}),filterDigest:page.page.filterDigest,order:page.page.order,more:page.page.nextCursor!==null});
    const dependency:Evidence={kind:'object-query',query:structuredClone(query),digest:fingerprint,classification:'restricted'};
    return {value:{items:rows.map(r=>r.value)},evidence:[dependency,...rows.flatMap(r=>r.evidence)]};
  }
  async function semanticIndexes(s:TenantSession,i:ResolvedIdentity,refs:ResourceRef[],ctx:Context){
    if(!options.semantic)throw new Refusal(503,'dependency_unavailable');
    const indexes=[];
    for(const ref of refs){
      if(ref.tenantId!==s.tenantId||ref.workspaceId!==i.principal.workspaceId||ref.kind!=='semantic-index')throw missing();
      const head=await options.semantic.getIndex(s,i,ref.id,ctx);
      if(head.state!=='ready')throw missing();
      indexes.push({ref:head.ref,generation:head.generation,modelDigest:head.modelDigest});
    }
    return indexes;
  }
  // Authorization is remade by the owner. The overall version of the policy also changes to
  // other people's resources; this does not change the content derived from this query.
  const semanticDigest=(search:SemanticSearch)=>digest(search.results.map(({source,...result})=>{
    const {policyVersion:_policyVersion,...contentSource}=source;
    return {...result,source:contentSource};
  }));
  async function revalidate(s:TenantSession,i:ResolvedIdentity,evidence:Evidence[],ctx:Context){
    for(const entry of uniqueEvidence(evidence)){
      if(entry.kind==='object'){
        if(!options.ontology)throw new Refusal(503,'dependency_unavailable');
        const record=unwrap(await options.ontology.getObject(s,i,entry.object.objectId,ctx));
        const fresh=selected(record,entry.select).evidence[0]!;
        if(fresh.kind!=='object'||fresh.digest!==entry.digest||record.object.revision!==entry.object.revision||
          digest(record.object.sourceSnapshot)!==digest(entry.object.sourceSnapshot))throw missing();
      }else if(entry.kind==='object-query'){
        const fresh=await objectQuery(s,i,entry.query,ctx);
        if(fresh.evidence[0]?.kind!=='object-query'||fresh.evidence[0].digest!==entry.digest)throw missing();
      }else if(entry.kind==='semantic-search'){
        if(!options.semantic)throw new Refusal(503,'dependency_unavailable');
        const indexes=await semanticIndexes(s,i,entry.indexes.map(v=>v.ref),ctx);
        if(digest(indexes)!==digest(entry.indexes))throw missing();
        const search=await options.semantic.getSearch(s,i,entry.searchId,ctx);
        if(search.state!=='succeeded'||semanticDigest(search)!==entry.digest)throw missing();
      }else{
        if(!options.semantic)throw new Refusal(503,'dependency_unavailable');
        const fresh=await options.semantic.readChunk(s,i,entry.source.resource,ctx);
        if(fresh.source.contentDigest!==entry.source.contentDigest||fresh.classification!==entry.classification)throw missing();
      }
    }
  }
  async function revalidateStages(s:TenantSession,i:ResolvedIdentity,stages:Record<string,Stage>,ctx:Context){
    for(const stage of Object.values(stages)){
      if(!options.actions)throw new Refusal(503,'dependency_unavailable');
      if(!await options.actions.canPropose(s,i,stage.definition.id,ctx))throw missing();
      const current=unwrap(await options.actions.getDefinition(s,i,stage.definition.id,ctx)).value;
      if(current.ref.version!==stage.definition.version)throw missing();
    }
  }
  function binding(variables:Map<string,Variable>,entry:Binding):Variable{
    if('literal' in entry)return {value:entry.literal,evidence:[]};
    const variable=variables.get('input' in entry?entry.input:entry.blockId);if(!variable)throw bad();
    return {value:pathValue(variable.value,entry.path),evidence:variable.evidence};
  }
  function template(variables:Map<string,Variable>,value:string):Variable{
    templateRefs(value);const evidence:Evidence[]=[];
    const text=value.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*){0,4})\s*\}\}/g,(_,v:string)=>{
      const [id,...path]=v.split('.'),variable=variables.get(id!);if(!variable)throw bad();
      evidence.push(...variable.evidence);return textOf(pathValue(variable.value,path),131072);
    });
    return {value:textOf(text,131072),evidence:uniqueEvidence(evidence)};
  }
  async function stage(s:TenantSession,i:ResolvedIdentity,definition:ResourceRef,parameters:Record<string,Binding>,variables:Map<string,Variable>,ctx:Context):Promise<{stage:Stage;evidence:Evidence[]}>{
    if(!options.actions)throw new Refusal(503,'dependency_unavailable');
    if(definition.tenantId!==s.tenantId||definition.workspaceId!==i.principal.workspaceId||definition.kind!=='action')throw missing();
    if(!await options.actions.canPropose(s,i,definition.id,ctx))throw missing();
    const current=unwrap(await options.actions.getDefinition(s,i,definition.id,ctx)).value;
    if(definition.version!=='current'&&definition.version!==current.ref.version)throw new Refusal(409,'revision_conflict');
    const input:Record<string,TypedValue>=Object.create(null),evidence:Evidence[]=[];
    for(const [name,source] of Object.entries(parameters)){
      const resolved=binding(variables,source);let value=resolved.value;
      if(typeof value==='string')value={type:'string',value};
      if(!isValid('TypedValue',value))throw bad();input[name]=value as TypedValue;evidence.push(...resolved.evidence);
    }
    const rules='parameters' in current.input;
    if('schema' in current.input){
      const columns=current.input.schema.columns;
      for(const name of Object.keys(input))if(!columns.some(c=>c.name===name))throw bad();
      for(const column of columns){const value=input[column.name];if(value===undefined){if(!column.nullable)throw bad();}
        else if(!acceptsValue(column,value))throw bad();}
    }else{
      for(const name of Object.keys(input))if(!current.input.parameters.some(p=>p.name===name))throw bad();
      for(const p of current.input.parameters){const value=input[p.name];if(value===undefined){if(p.required&&!('default' in p))throw bad();}
        else if(p.kind==='value'?!acceptsValue(p.column,value):value.type!=='string')throw bad();}
    }
    const readSet=uniqueEvidence(evidence).filter((e):e is Extract<Evidence,{kind:'object'}>=>e.kind==='object').map(e=>e.object);
    return {stage:{definition:current.ref,input,readSet,rules},evidence:uniqueEvidence(evidence)};
  }
  return {selected,object,objectQuery,semanticIndexes,semanticDigest,revalidate,revalidateStages,binding,template,stage};
}
