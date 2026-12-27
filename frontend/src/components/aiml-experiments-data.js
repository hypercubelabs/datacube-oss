// Fictional, fixed presentation records. No training or metrics collection takes place.
export const exampleRuns=Object.freeze([
 {id:'example-run-1',name:'baseline',rate:.1,depth:4,rmse:.42,accuracy:.79,minute:'00',color:'var(--text-3)'},
 {id:'example-run-2',name:'candidate',rate:.05,depth:5,rmse:.31,accuracy:.845,minute:'01',color:'var(--primary)'},
 {id:'example-run-3',name:'regularized',rate:.02,depth:6,rmse:.35,accuracy:.825,minute:'02',color:'var(--red)'},
].map(Object.freeze));
export const exampleExperimentIds=Object.freeze(['example-experiment-0','example-experiment-1']);
export const findExampleRun=id=>exampleRuns.find(r=>r.id===id);
export const exampleMetricSteps=Object.freeze({rmse:Object.freeze([0,1,2,3,4]),accuracy:Object.freeze([4])});
export function filterExampleRuns(query){
 const text=String(query||'').trim();
 if(!/^(metrics|params|attributes)\./i.test(text))return {rows:exampleRuns.filter(r=>r.name.toLowerCase().includes(text.toLowerCase())),invalid:false};
 const fields={'metrics.rmse':r=>r.rmse,'metrics.accuracy':r=>r.accuracy,'params.model':()=> 'tree','params.learning_rate':r=>r.rate,'params.max_depth':r=>r.depth,'attributes.run_name':r=>r.name};
 const terms=text.split(/\s+and\s+/i).map(term=>term.match(/^([a-z_.]+)\s*(<=|>=|!=|=|<|>)\s*(?:"([^"]*)"|'([^']*)'|(-?\d+(?:\.\d+)?))$/i));
 if(terms.some(term=>!term||!Object.hasOwn(fields,term[1])))return {rows:[],invalid:true};
 return {invalid:false,rows:exampleRuns.filter(r=>terms.every(([,key,op,quoted,single,number])=>{const a=fields[key](r),b=number!==undefined?Number(number):quoted??single;if(typeof a!==typeof b)return false;return op==='='?a===b:op==='!='?a!==b:op==='<'?a<b:op==='>'?a>b:op==='<='?a<=b:a>=b;}))};
}

