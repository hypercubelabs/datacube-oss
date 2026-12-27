import { unwrap } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import type { MemoryService } from '@datacube/ai-memory';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { ResourceRef, Source, TessAgentSpec } from '@datacube/contracts-ts';
import type { OntologyService } from '@datacube/ontology';
import type { QueriesService } from '@datacube/queries';
import { currentPolicyVersion } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import type { Context, Scope, Store } from './store.ts';
import type {createSemanticService} from './semantic-search.ts';
import { hidden, inScope } from './store.ts';
import { bad, safeText } from './protocol.ts';
import { guardOf, readHostedPolicy } from './hosted-data.ts';
import { capabilityEvidence, evidenceKind } from './capabilities.ts';
import type { CapabilityPorts } from './capabilities.ts';
import type { HostedGuard } from './hosted-data.ts';
import { sourceNeed, tokenAllows } from './token-scope.ts';

export interface ReadPorts {capabilities?:{ports:CapabilityPorts};catalog?:CatalogService;ontology?:OntologyService;queries?:Pick<QueriesService,'get'>;memory:MemoryService;semantic?:Pick<ReturnType<typeof createSemanticService>,'readChunk'|'createSearch'|'getSearch'>}
export interface Evidence {source:Source;content:string;classification:'public'|'internal'|'restricted'}
export function createReader(ports:ReadPorts,store:Store,policy:DecideOptions,ctx:Context) {
  // DAT-196: Data policy sent to the workspace cloud, reads once per session (call) with Tenant RLS. What admin blocked is restricted.
  const guards=new WeakMap<object,Promise<HostedGuard>>();
  const guardFor=(scope:Scope):Promise<HostedGuard>=>{
    let found=guards.get(scope.session);
    if(!found){found=readHostedPolicy(scope.session,scope.identity.principal.workspaceId).then(guardOf);guards.set(scope.session,found);found.catch(()=>guards.delete(scope.session));}
    return found;
  };
  const open=(blocked:boolean):Evidence['classification']=>blocked?'restricted':'internal';
  // Save query inherits the data owner's mark: dataset classified 'restricted' in the catalog (or that the person cannot read) keeps the query restricted.
  const anyRestricted=async({session:s,identity:i}:Scope,datasets:readonly ResourceRef[]):Promise<boolean>=>{
    if(!ports.catalog)return datasets.length>0;
    for(const d of datasets){try{if(unwrap(await ports.catalog.getDatasetVersion(s,i,d.id,d.version,ctx)).classification==='restricted')return true;}catch{return true;}}
    return false;
  };
  async function read(scope:Scope,r:ResourceRef):Promise<Evidence> {
    if(!tokenAllows(ctx.tokenScopes,sourceNeed(r.kind)))throw hidden();
    const {session:s,identity:i}=scope;inScope(s,i,r);await store.alive(s,i,r);
    let value:unknown,actual:ResourceRef,classification:Evidence['classification']='restricted',locator:string;
    let stable:unknown;
    switch(r.kind){
      case 'semantic-chunk': {
        if(!ports.semantic)throw hidden();return ports.semantic.readChunk(s,i,r,ctx);
      }
      case 'object': {
        if(!ports.ontology)throw new Refusal(503,'dependency_unavailable');
        const object=unwrap(await ports.ontology.getObject(s,i,r.id,ctx));
        if(['tombstone','inconsistent'].includes(object.state))throw hidden();
        classification=open((await guardFor(scope)).objectType(object.object.typeId));value=object;actual={...object.object.resource,version:`r${object.object.revision}`};locator=`/v1/objects/${r.id}`;break;
      }
      case 'relation': {
        if(!ports.ontology)throw new Refusal(503,'dependency_unavailable');
        const relation=unwrap(await ports.ontology.getRelation(s,i,r.id,ctx));if(relation.tombstone)throw hidden();
        {const g=await guardFor(scope);classification=open(g.objectType(relation.relationType)||g.objectType(relation.source.typeId)||g.objectType(relation.target.typeId));}value=relation;actual={...relation.ref,version:`r${relation.revision}`};locator=`/v1/relations/${r.id}`;break;
      }
      case 'dataset': {
        if(!ports.catalog)throw new Refusal(503,'dependency_unavailable');
        // Metadata and filtered schema, never lines, physical credentials or arbitrary consultation.
        const dataset=unwrap(await ports.catalog.getDatasetVersion(s,i,r.id,r.version,ctx));actual=dataset.ref;classification=(await guardFor(scope)).dataset(r.id)?'restricted':dataset.classification;
        value={ref:actual,schema:dataset.schema,snapshot:dataset.snapshot,quality:dataset.quality};locator=`/v1/datasets/${r.id}/versions/${r.version}`;break;
      }
      case 'query': {
        if(!ports.queries)throw new Refusal(503,'dependency_unavailable');
        if(!/^(?:v|r)?[1-9][0-9]*$/.test(r.version))throw bad('source.version');
        const query=unwrap(await ports.queries.get(s,i,r.id,r.version.replace(/^[vr]/,''),ctx));
        {const g=await guardFor(scope);classification=open(!g.allowed||query.datasets.some(d=>g.dataset(d.id))||await anyRestricted(scope,query.datasets));}value=query;actual=query.ref;locator=`/v1/queries/${r.id}?version=${r.version.replace(/^[vr]/,'')}`;break;
      }
      case 'knowledge-chunk': {
        const doc=await store.document(s,i,r.id,r.version);value=doc.document;actual=doc.ref;classification=doc.document.classification as Evidence['classification'];locator=`/v1/tess-documents/${r.id}?version=${r.version}`;break;
      }
      case 'memory': {
        // Current review should remain active; forget or superseder invalidates any cached response.
        const memory=unwrap(await ports.memory.get(s,i,r.id,ctx));
        if(memory.state!=='active'||memory.ref.version!==r.version)throw hidden();
        return {source:memory.sources[0]!,content:safeText(JSON.stringify({text:memory.text,reason:memory.reason})),classification:open((await guardFor(scope)).memory())};
      }
      case evidenceKind: {
        // Catalogue capacity result (DAT-176 T4 part 2): reread by the owner with the ACL of now; same quote rule from other sources.
        if(!ports.capabilities)throw new Refusal(503,'dependency_unavailable');
        if(r.version!=='r1')throw new Refusal(409,'revision_conflict');
        const found=await capabilityEvidence(ports.capabilities.ports,scope,ctx,r.id);
        classification=found.classification==='restricted'?'restricted':open(!(await guardFor(scope)).allowed);value=found.payload;stable=found.stable;actual=r;locator=`/v1/tess/capabilities/results/${r.id}`;break;
      }
      default:throw bad('source.kind');
    }
    if(actual.version!==r.version)throw new Refusal(409,'revision_conflict');
    const content=safeText(JSON.stringify(value)),contentDigest=digest(stable===undefined?content:stable);
    const source:Source={resource:actual,snapshot:{resource:actual,snapshotId:`revision-${actual.version}`,digest:contentDigest},citationId:`s-${digest({actual,contentDigest}).slice(7,39)}`,locator,policyVersion:await currentPolicyVersion(s,i.principal.workspaceId,policy.versionKey),kind:r.kind==='object'?'object':r.kind==='dataset'?'dataset':'document',contentDigest};
    return {source,content,classification};
  }
  async function documents(scope:Scope,spec:TessAgentSpec,query:string):Promise<Evidence[]> {
    if(!tokenAllows(ctx.tokenScopes,sourceNeed('knowledge-chunk')))return [];
    const result:Evidence[]=[];
    for(const id of spec.policyDocuments){
      // ACL rotates before reading the body and searching for text. Denied document equals missing.
      let doc;try{doc=await store.document(scope.session,scope.identity,id);}catch(error){if(error instanceof Refusal&&error.status===404)continue;throw error;}
      const terms=query.toLocaleLowerCase('pt-BR').split(/[^\p{L}\p{N}]+/u).filter(v=>v.length>2);
      if(terms.some(t=>doc.document.text.toLocaleLowerCase('pt-BR').includes(t)))result.push(await read(scope,doc.ref));
    }
    return result;
  }
  async function revalidate(scope:Scope,evidence:readonly Evidence[]):Promise<void>{
    for(const item of evidence){const fresh=await read(scope,item.source.resource);if(fresh.source.contentDigest!==item.source.contentDigest)throw new Refusal(403,'policy_revoked');}
  }
  return {read,documents,revalidate};
}
