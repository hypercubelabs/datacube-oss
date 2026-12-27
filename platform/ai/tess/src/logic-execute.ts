import {digest,Refusal} from '@datacube/contracts-ts';
import type {WithScope} from '@datacube/ai-router';
import {policyEgressHosts} from '@datacube/ai-router';
import {createLogicSources} from './logic-sources.ts';
import {bad,pathValue,textOf,uniqueEvidence,privateIdentity,LogicLimitError} from './logic-types.ts';
import type {Options,Receipt,Context,Variable,Trace,Evidence} from './logic-types.ts';

class LogicFailure extends Error{
  readonly code:string;
  constructor(code:string){super(code);this.code=code;}
}
export async function executeLogic(options:Options,auth:WithScope,receipt:Receipt,ctx:Context,
  save:(receipt:Receipt)=>Promise<void>):Promise<Receipt>{
  const sources=createLogicSources(options),variables=new Map<string,Variable>();
  const started=Date.parse(receipt.view.createdAt),deadline=Math.min(started+120000,ctx.deadlineAt??Infinity);
  let promptBytes=0,remainingCalls=3,activeStarted=started,inputTokens:number|null=0,outputTokens:number|null=0;
  const checkTime=()=>{if(Date.now()>=deadline)throw new LogicFailure('deadline_exceeded');};
  const fresh:WithScope=fn=>auth(async scope=>{
    checkTime();privateIdentity(scope.identity);
    await sources.revalidate(scope.session,scope.identity,receipt.evidence,ctx);
    await sources.revalidateStages(scope.session,scope.identity,receipt.stages,ctx);
    checkTime();return fn(scope);
  });
  const recordEvidence=(values:Evidence[])=>{receipt.evidence=uniqueEvidence([...receipt.evidence,...values]);};
  try{
    const inputs=receipt.inputs as Record<string,{text?:string;objectId?:string}>;
    for(const input of receipt.definition.inputs){
      const value=inputs[input.id];
      if(!value){if(input.required)throw bad();variables.set(input.id,{value:null,evidence:[]});continue;}
      let variable:Variable;
      if(input.kind==='text'){
        if(typeof value.text!=='string')throw bad();variable={value:value.text,evidence:[]};
      }else{
        if(typeof value.objectId!=='string')throw bad();
        variable=await fresh(({session,identity})=>sources.object(session,identity,value.objectId!,input.objectType,input.select,ctx));
      }
      variables.set(input.id,variable);recordEvidence(variable.evidence);
    }
    for(const block of receipt.definition.blocks){
      checkTime();const stepStart=Date.now();
      activeStarted=stepStart;
      const trace:Trace={id:block.id,kind:block.kind,state:'failed',durationMs:0,inputDigest:digest(null)};
      receipt.view.debug.blocks.push(trace);
      let output:Variable;
      if(block.kind==='object-query'){
        if(!options.ontology)throw new LogicFailure('provider_unavailable');
        trace.input=textOf({type:block.objectType,select:block.select,filters:block.filters,limit:block.limit});
        output=await fresh(({session,identity})=>sources.objectQuery(session,identity,
          {type:block.objectType,filters:block.filters,select:block.select,orderBy:[],cursor:null,limit:block.limit},ctx));
      }else if(block.kind==='semantic-search'){
        if(!options.semantic)throw new LogicFailure('provider_unavailable');
        const query=sources.template(variables,block.query);trace.input=textOf(query.value);recordEvidence(query.evidence);
        const indexes=await fresh(({session,identity})=>sources.semanticIndexes(session,identity,block.indexIds,ctx));
        let search=await fresh(({session,identity})=>{
          for(const index of block.indexIds)if(index.tenantId!==session.tenantId||index.workspaceId!==identity.principal.workspaceId||index.kind!=='semantic-index')throw bad();
          return options.semantic!.createSearch(session,identity,{query:query.value,indexIds:block.indexIds.map(x=>x.id),limit:block.maxChunks},`${receipt.view.ref.id}:${block.id}`,ctx);
        });
        while(search.state==='queued'||search.state==='running'){
          checkTime();await new Promise(resolve=>setTimeout(resolve,100));
          search=await fresh(({session,identity})=>options.semantic!.getSearch(session,identity,search.id,ctx));
        }
        if(search.state!=='succeeded')throw new LogicFailure('source_changed');
        const evidence:Evidence[]=[...query.evidence,{kind:'semantic-search',searchId:search.id,indexes,
          digest:sources.semanticDigest(search),classification:'internal'}];
        for(const result of search.results){
          const chunk=await fresh(({session,identity})=>options.semantic!.readChunk(session,identity,result.source.resource,ctx));
          if(chunk.source.contentDigest!==result.source.contentDigest)throw new LogicFailure('source_changed');
          evidence.push({kind:'semantic',source:chunk.source,classification:chunk.classification});
        }
        output={value:{items:search.results.map(r=>({text:r.text,title:r.title,source:r.source.resource}))},evidence};
      }else if(block.kind==='llm'){
        if(!options.router)throw new LogicFailure('provider_unavailable');
        const prompt=sources.template(variables,block.instruction),text=textOf(prompt.value,131072);
        promptBytes+=Buffer.byteLength(text);if(promptBytes>131072)throw new LogicFailure('limit_exceeded');
        trace.input=textOf(text,131072);trace.inputDigest=digest(text);recordEvidence(prompt.evidence);
        if(Buffer.byteLength(JSON.stringify(receipt.view.debug))>262144)throw new LogicFailure('limit_exceeded');
        // Receipt confirmed before the router. Each callback/fallback reopens identity and sources.
        await save(receipt);await fresh(async()=>undefined);
        if(remainingCalls<1)throw new LogicFailure('limit_exceeded');
        const classification=prompt.evidence.some(e=>e.kind==='object'||e.classification==='restricted')?'restricted':
          prompt.evidence.some(e=>e.kind==='semantic'&&e.classification==='internal')?'internal':'internal';
        const egressHosts=await fresh(({session,identity})=>policyEgressHosts(session,identity.principal.workspaceId,'default'));
        const remainingSeconds=Math.floor((deadline-Date.now())/1000);
        if(remainingSeconds<1)throw new LogicFailure('deadline_exceeded');
        const result=await options.router.invoke(fresh,{policy:'default',mode:'ask',classification,
          messages:[{role:'user',content:text}],maxOutputTokens:4096,hasContext:prompt.evidence.length>0,
          agent:receipt.view.function,conversation:receipt.view.ref,promptTemplate:receipt.view.function,
          sources:prompt.evidence.filter((e):e is Extract<Evidence,{kind:'semantic'}>=>e.kind==='semantic').map(e=>e.source),
          budget:{cpuMillis:1000,memoryBytes:1048576,timeoutSeconds:remainingSeconds,
            inputBytes:131072,outputBytes:32768,egressHosts,maxCalls:remainingCalls}},ctx);
        remainingCalls-=Math.max(1,result.attempts.length);
        trace.modelInvocation={...receipt.view.ref,kind:'model-invocation',id:result.invocationId,version:'v1'};
        receipt.view.modelInvocation=trace.modelInvocation;
        trace.inputTokens=result.usage.inputTokens;trace.outputTokens=result.usage.outputTokens;
        inputTokens=inputTokens===null||result.usage.inputTokens===null?null:inputTokens+result.usage.inputTokens;
        outputTokens=outputTokens===null||result.usage.outputTokens===null?null:outputTokens+result.usage.outputTokens;
        if(result.state!=='answer')throw new LogicFailure('provider_unavailable');
        await fresh(async()=>undefined);output={value:textOf(result.answer),evidence:prompt.evidence};
      }else{
        const value=await fresh(({session,identity})=>sources.stage(session,identity,block.definition,block.parameters,variables,ctx));
        receipt.stages[block.id]=value.stage;
        trace.input=textOf(value.stage.input);
        output={value:{definition:value.stage.definition,parameters:value.stage.input},evidence:value.evidence};
      }
      variables.set(block.id,output);recordEvidence(output.evidence);
      trace.state='succeeded';trace.durationMs=Date.now()-stepStart;trace.inputDigest=digest(trace.input??null);
      trace.output=textOf(output.value);trace.outputDigest=digest(output.value);
      if(Buffer.byteLength(JSON.stringify(receipt.view.debug))>262144)throw new LogicFailure('limit_exceeded');
      await save(receipt);
    }
    const output=variables.get(receipt.definition.output.blockId!);if(!output)throw bad();
    receipt.view.output=textOf(pathValue(output.value,receipt.definition.output.path));
    await fresh(async()=>undefined);receipt.view.state='succeeded';receipt.view.proposalReady=!receipt.evaluation&&Object.keys(receipt.stages).length>0;
  }catch(error){
    const active=receipt.view.debug.blocks.at(-1);
    if(active?.state==='failed')active.durationMs=Date.now()-activeStarted;
    if(receipt.view.debug.blocks.some(t=>t.kind==='llm'&&t.state==='failed')){inputTokens=null;outputTokens=null;}
    receipt.view.state='failed';receipt.view.output=null;receipt.view.proposalReady=false;
    receipt.view.error=error instanceof LogicLimitError?'limit_exceeded':error instanceof LogicFailure?error.code:error instanceof Refusal?
      [403,404].includes(error.status)?'permission_changed':error.status===400?'invalid_input':'source_changed':'provider_unavailable';
    if(Date.now()>=deadline)receipt.view.error='deadline_exceeded';
    // Repeal/change hides all derived content; a provider failure still has authorized debugger.
    if(['permission_changed','source_changed','limit_exceeded'].includes(receipt.view.error)){
      receipt.view.debug.blocks=receipt.view.debug.blocks.map(t=>({id:t.id,kind:t.kind,state:t.state,
        durationMs:t.durationMs,inputDigest:t.inputDigest,...t.modelInvocation?{modelInvocation:t.modelInvocation}:{}}));
    }
    for(const block of receipt.definition.blocks){
      if(!receipt.view.debug.blocks.some(t=>t.id===block.id))receipt.view.debug.blocks.push({id:block.id,kind:block.kind,
        state:'skipped',durationMs:0,inputDigest:digest(null)});
    }
  }
  receipt.view.updatedAt=new Date().toISOString();receipt.view.debug.durationMs=Date.now()-started;
  receipt.view.debug.inputTokens=inputTokens;receipt.view.debug.outputTokens=outputTokens;
  await save(receipt);return receipt;
}
