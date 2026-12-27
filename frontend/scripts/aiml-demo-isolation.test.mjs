import test from 'node:test';
import assert from 'node:assert/strict';
import {newAiMlDemoState,renderAiMlDemo,sealDemoHtml,renderExperimentsDemo,renderFeaturesDemo,renderAgentsPresentation} from '../src/components/aiml-demo.js';
import {newModelDemoState,renderModelDemo} from '../src/components/aiml-models.js';
import {newFeatureDemoState} from '../src/components/aiml-features.js';
import {newPlaygroundDemoState,renderPlaygroundDemo} from '../src/components/aiml-playground.js';
import {newGatewayDemoState,renderGatewayDemo} from '../src/components/aiml-gateway.js';
import {newAgentsDemoState} from '../src/components/aiml-agents.js';

test('demo rendering never reads identity, product storage or network',()=>{
 const previous={fetch:globalThis.fetch,localStorage:globalThis.localStorage,sessionStorage:globalThis.sessionStorage};
 const refuse=()=>{throw Error('forbidden product access');};
 globalThis.fetch=refuse;globalThis.localStorage=globalThis.sessionStorage=new Proxy({},{get:refuse});
 try{
  const state=newAiMlDemoState();Object.assign(state,{principal:{email:'private-canary@example.invalid'},resources:[{name:'PRIVATE-CANARY'}]});
  for(const view of [{},{empty:true},{create:true,name:'<img src=x onerror=alert(1)>'},{menu:'create'},{menu:'columns'},
   {id:'example-experiment-0'},{id:'example-experiment-0',empty:true},
   {id:'example-experiment-0',run:'example-run-1'},{id:'example-experiment-0',run:'example-run-2',runPanel:'metrics'},
   {id:'example-experiment-0',comparison:true,compareIds:['example-run-1','example-run-2']},
   {id:'example-experiment-0',comparison:true,compareIds:['example-run-1','example-run-3'],plot:'scatter'},
   {id:'example-experiment-0',view:'models'},{id:'example-experiment-0',view:'traces'}]){
   const html=renderExperimentsDemo({...state,...view});
   assert.match(html,/class="(?:gwk|aex)/);assert.doesNotMatch(html,/PRIVATE-CANARY|private-canary|data-a=|data-in=|onerror=alert\(1\)>/);
   assert.doesNotMatch(html,/<(?:iframe|script|form)\b|(?:src|href)="https?:/);
  }
  for(const view of [{},{id:'example-model-0'},{id:'example-model-0',version:'2'},{dialog:true,name:'<script>private-canary</script>'}]){
   const html=renderModelDemo({...newModelDemoState(),...view},false,sealDemoHtml);
   assert.match(html,/class="(?:mdl|amd)/);assert.doesNotMatch(html,/PRIVATE-CANARY|data-a=|data-in=|<(?:script|iframe|form)\b|(?:src|href)="https?:/);
  }
  for(const view of [{},{id:'example-feature-0'},{service:true},{kind:'view',viewCatalog:'workspace',viewSchema:'archive'},{pop:'catalog',popQuery:'<script>'}]){
   const html=renderFeaturesDemo({...newFeatureDemoState(),...view});
   assert.match(html,/class="(?:gwk|afd)/);assert.doesNotMatch(html,/PRIVATE-CANARY|private-canary|data-a=|data-in=|<(?:script|iframe|form)\b|(?:src|href)="https?:/);
  }
  for(const view of [{},{panel:'config'},{panel:'tools'},{menu:'code'},{dialog:{kind:'models',query:'<script>',pick:'gpt-oss-120b',current:'gpt-oss-120b'}}]){
   const html=renderPlaygroundDemo({...newPlaygroundDemoState(),...view},sealDemoHtml);
   assert.match(html,/class="apg/);assert.doesNotMatch(html,/PRIVATE-CANARY|private-canary|data-a=|data-in=|<(?:script|iframe|form)\b|(?:src|href)="https?:/);
   assert.match(html,/<button[^>]*data-demo-a="pgSend"[^>]*disabled/);
  }
  for(const view of [{},{tab:'providers'},{tab:'mcps'},{tab:'skills'},{tab:'agents'},{create:'model'},{create:'provider'},{id:'example-gateway-3'},{id:'example-gateway-3',dialog:'rate'},{id:'example-gateway-3',panel:'routing'},{id:'example-gateway-3',panel:'metrics'}]){
   const html=renderGatewayDemo({...newGatewayDemoState(),...view},false,sealDemoHtml);
   assert.match(html,/class="(?:gwk|agd)/);assert.doesNotMatch(html,/PRIVATE-CANARY|private-canary|data-a=|data-in=|<(?:script|iframe|form)\b|(?:src|href)="https?:/);
  }
  for(const view of [{},{dialog:'create-agent'},{dialog:'create-agent',filter:'Functions'},{create:'ie'},{create:'dp'},{create:'tc'},{create:'ie',dialog:'table',sourceQuery:'<script>'},{create:'ie',dialog:'volume'}]){
   const html=renderAgentsPresentation({...newAgentsDemoState(),...view});
   assert.match(html,/class="(?:gwk|aad)/);assert.doesNotMatch(html,/PRIVATE-CANARY|private-canary|data-a=|data-in=|<(?:script|iframe|form)\b|(?:src|href)="https?:/);
   if(view.create)assert.match(html,/<button class="aad-drop" disabled/);
  }
 }finally{Object.assign(globalThis,previous);}
});

test('unknown and legacy execution controls cannot dispatch or navigate to product services',()=>{
 const html=sealDemoHtml('<button data-a="exCreateSave">Create</button><input type="file" data-in="legacyFile"><a href="/v1/runs" data-a="run">Run</a>');
 assert.match(html,/<button[^>]*disabled/);assert.match(html,/<input[^>]*disabled/);assert.match(html,/aria-disabled="true"/);
 assert.doesNotMatch(html,/data-a=|data-in=|href=|action=/);
 assert.equal(renderAiMlDemo('agent-studio',newAiMlDemoState()),'');
 assert.equal(renderAiMlDemo('playground',newAiMlDemoState()),'');
 assert.equal(renderAiMlDemo('ai-gateway',newAiMlDemoState()),'');
 assert.equal(renderAiMlDemo('models',newAiMlDemoState()),'');
 assert.equal(renderAiMlDemo('experiments',newAiMlDemoState()),'');
});
