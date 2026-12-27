import {evaluationState as st,loadEvaluations,selectEvaluationSuite,evaluationOperation,createEvaluationSuite,saveEvaluationSuite,addEvaluationCase,changeEvaluationVersion,openEvaluationRun,runEvaluation,compareEvaluationRuns,findEvaluationObjects,moreEvaluationSuites,moreEvaluationHistory,moreEvaluationTypes,cancelEvaluationRun} from '../services/evaluations-real.js';
import {render} from '../shell/render.js';
import {EVALUATIONS as T} from '../core/evaluation-strings.js';
const current=el=>!st.busy?st.draft?.cases.find(c=>c.id===el.dataset.id):null;
function edited(){
  st.note='';st.error='';
  document.querySelectorAll('[data-a="ueRun"],[data-a="ueRunOne"],[data-a="ueResume"]').forEach(el=>{el.disabled=true;});
  const hint=document.querySelector('[data-evaluation-dirty]');if(hint)hint.textContent=T.unsaved;
}
export const EVA={
  ueView(el){location.hash=el.dataset.href;},
  ueRefresh(){if(!st.busy)void loadEvaluations().then(render);},
  ueSetup(){void evaluationOperation(createEvaluationSuite);},
  ueSave(){void evaluationOperation(saveEvaluationSuite);},
  ueAdd(){addEvaluationCase();render();},
  ueEdit(el){if(!st.busy){st.editing=st.editing===el.dataset.id?'':el.dataset.id;render();}},
  ueRemove(el){if(!st.busy&&st.draft){st.draft.cases=st.draft.cases.filter(c=>c.id!==el.dataset.id);if(st.editing===el.dataset.id)st.editing='';render();}},
  ueRun(){void runEvaluation();},ueRunOne(el){void runEvaluation(el.dataset.id);},
  ueResume(){void runEvaluation(null,true);},
  ueCancel(){void cancelEvaluationRun();},
  ueMoreSuites(){void evaluationOperation(moreEvaluationSuites);},ueMoreRuns(){void evaluationOperation(moreEvaluationHistory);},ueMoreTypes(){void evaluationOperation(moreEvaluationTypes);},
  ueResetInputs(el){const c=current(el);if(c){c.input=c.input.kind==='logic'?{kind:'logic',inputs:{}}:{kind:'studio',prompt:'',variables:[]};render();}},
  ueStop(){if(st.executing){st.stopAfter=true;render();}},
  ueHistory(el){void openEvaluationRun(el.dataset.id);},ueCompare(){void compareEvaluationRuns();},
  ueFind(el){if(!st.busy){if(el.dataset.type)st.picker.type=el.dataset.type;void findEvaluationObjects();}},
};
export const EVI={
  ueSuite(el){if(!st.busy)void selectEvaluationSuite(el.value);},
  ueSuiteName(el){if(!st.busy&&st.draft){st.draft.name=el.value;edited();}},
  ueVersion(el){changeEvaluationVersion(el.value);render();},
  ueCaseName(el){const c=current(el);if(c){c.name=el.value;edited();}},
  ueCriterion(el){const c=current(el);if(c){c.evaluator.kind=el.value;edited();}},
  ueExpected(el){const c=current(el);if(c){c.evaluator.expected=el.value;edited();}},
  uePrompt(el){const c=current(el);if(c?.input.kind==='studio'){c.input.prompt=el.value;edited();}},
  ueTextInput(el){const c=current(el);if(c?.input.kind==='logic'){if(el.value)c.input.inputs[el.dataset.slot]={text:el.value};else delete c.input.inputs[el.dataset.slot];edited();}},
  ueObjectInput(el){const c=current(el);if(c?.input.kind==='logic'){if(el.value)c.input.inputs[el.dataset.slot]={objectId:el.value};else delete c.input.inputs[el.dataset.slot];edited();}},
  ueVariable(el){const c=current(el);if(c?.input.kind==='studio'){c.input.variables=c.input.variables.filter(v=>v.name!==el.dataset.slot);c.input.variables.push({name:el.dataset.slot,values:[...el.selectedOptions].map(o=>o.value)});edited();}},
  ueBaseline(el){if(!st.busy){st.baselineId=el.value;st.baseline=null;render();}},
  ueObjectType(el){if(!st.busy){st.picker.type=el.value;st.objects=[];st.picker.sequence++;st.picker.loading=false;render();}},
  ueObjectSearch(el){if(!st.busy){st.picker.q=el.value;st.objects=[];st.picker.sequence++;st.picker.loading=false;}},
};
