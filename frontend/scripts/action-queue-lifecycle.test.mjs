import {phrase} from '../src/core/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {LIFECYCLE_TEXT} from '../src/core/resource-lifecycle-strings.js';
import {LIMITS} from '../src/services/actions-bodies.js';
import {PROPOSAL_LIFECYCLE} from '../src/core/proposal-lifecycle-strings.js';
test('Restore resolves the archived tab version without reusing old My purpose cache',async()=>{
 const old={id:'p-one',archived:false,canArchive:true,archiveRevision:1},archived={...old,archived:true,archiveRevision:2};
 const S={ui:{route:'actions',params:{tab:'archived'},actionsQ:{real:true,lists:{mine:{items:[old]},archived:{items:[archived]}},detail:null}}};let confirm;const calls=[];
 const deps={'./action-rules-author.js':{clearActionDraft(){},loadLocation(){}},'../services/ontology-branches-api.js':{activeBranch:()=>null},'../core/action-definition-lifecycle-strings.js':{ACTION_LIFECYCLE:{}},
 './resource-lifecycle-menu.js':{openResourceMenu(){}},'./dx-dialog.js':{openConfirm:d=>confirm=d},'../core/proposal-lifecycle-strings.js':{PROPOSAL_LIFECYCLE},'../core/resource-lifecycle-strings.js':{LIFECYCLE_TEXT},'../core/store.js':{S},
 '../services/actions-api.js':{actionsApi:{proposal:async()=>archived,proposalLifecycle:async(p,state)=>{calls.push({id:p.id,archived:state,revision:p.archiveRevision});S.ui.route='home';}},allActionPages(){}},
 '../services/ontology-api.js':{ontologyApi:{}},'../services/dx-real.js':{realState:{},setRealDefinitions(){},setRealDefinitionsStatus(){}},'../core/session-info.js':{sessionInfo:{get:()=>({subjectId:'ana'})}},'./ontology.js':{ensureTypes(){}},'../shell/render.js':{render(){}},'../ui/toast.js':{toast(){}},'../services/actions-reasons.js':{refusalText(){},invocationText(){}},'../services/action-rules.js':{proposalError:e=>e.message},'./action-rules-propose.js':{openRulesAction(){}},
 '../core/approvals-strings.js':{APR:{application:{applyDone:'Approved and applied.'}}},'../core/i18n.js':{phrase,t:key=>key},'../services/url-state.js':{setUrlParams(){}},'../data/dx-lumina.js':{DX:{action:{}}},'../core/route-redirects.js':{approvalsHref:()=>''},'../services/people.js':{loadPeople:async()=>{}},'../services/action-labels.js':{objectTitles:async()=>({})},
 };
 const context=vm.createContext({console,AbortController,setTimeout,clearTimeout,location:{hash:'#/actions?tab=archived'}}),mod=new vm.SourceTextModule(await readFile(new URL('../src/actions/action-queue.js',import.meta.url),'utf8'),{context});
 await mod.link(async name=>{assert.ok(deps[name],name);const values=deps[name],child=new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v] of Object.entries(values))this.setExport(k,v);},{context});await child.link(()=>{});return child;});await mod.evaluate();
 await mod.namespace.AQA.aqProposalLifecycle({dataset:{id:'p-one'}});assert.equal(confirm.label,LIFECYCLE_TEXT.restore);await confirm.run();assert.deepEqual(calls,[{id:'p-one',archived:false,revision:2}]);
});

test('delete B preserves draft from A and new draft; delete A discards only the copy itself',async()=>{
 const source=await readFile(new URL('../src/actions/action-rules-author.js',import.meta.url),'utf8'),start=source.indexOf('let draft;'),end=source.indexOf('const current =');
 const context=vm.createContext({structuredClone,LIMITS});vm.runInContext(source.slice(start,end).replaceAll('export ',''),context);
 const a=context.actionDraft({id:'a',version:'v1'});a.actionId='unsaved';context.clearActionDraft('b');assert.equal(context.actionDraft({id:'a',version:'v1'}).actionId,'unsaved');
 context.clearActionDraft('a');assert.equal(context.actionDraft({id:'a',version:'v1'}).actionId,'a');
 const fresh=context.actionDraft();fresh.actionId='new-unsaved';context.clearActionDraft('b');assert.equal(context.actionDraft().actionId,'new-unsaved');
});
