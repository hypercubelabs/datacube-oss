import {Refusal} from '@datacube/contracts-ts';
import type {TrackingRun,TrackingRunDetail,TrackingMetric} from '@datacube/contracts-ts';
const invalid=()=>new Refusal(400,'invalid_schema',[{field:'q',reason:'invalid'}]);
/** Documented literal subset; no expression goes to SQL or eval. */
export function trackingFilter(query:string){
 if(query.length>1024)throw invalid();const value=query.trim();
 if(!/^(metrics|params|attributes)\./i.test(value))return {detailed:false,test:(run:TrackingRun)=>run.name.toLowerCase().includes(value.toLowerCase())};
 const terms=value.split(/\s+and\s+/i);if(terms.length>4)throw invalid();
 const parsed=terms.map(term=>{const m=/^((?:metrics|params)\.[A-Za-z0-9_.:-]+|attributes\.(?:run_name|status))\s*(<=|>=|!=|=|<|>)\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?))$/i.exec(term);if(!m)throw invalid();const [,,op,double,single,numeric]=m,target=m[1]!.replace(/^[^.]+/,prefix=>prefix.toLowerCase()).replace(/^attributes\.(run_name|status)$/i,name=>name.toLowerCase()),expected=numeric!==undefined?Number(numeric):double??single!;if(typeof expected==='number'&&!Number.isFinite(expected)||target.startsWith('metrics.')&&typeof expected!=='number')throw invalid();return {target,op,expected};});
 return {detailed:true,test:(run:TrackingRun,params:TrackingRunDetail['params']=[],metrics:TrackingMetric[]=[])=>parsed.every(({target,op,expected})=>{
  let actual:string|number|undefined=target==='attributes.run_name'?run.name:target==='attributes.status'?run.state:target.startsWith('metrics.')?metrics.find(m=>m.key===target.slice(8))?.value:params.find(p=>p.key===target.slice(7))?.value;
  if(target.startsWith('params.')&&typeof expected==='number'&&typeof actual==='string'&&/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(actual))actual=Number(actual);
  if(actual===undefined||typeof actual!==typeof expected)return false;
  return op==='='?actual===expected:op==='!='?actual!==expected:op==='<'?actual<expected:op==='>'?actual>expected:op==='<='?actual<=expected:actual>=expected;
 })};
}
