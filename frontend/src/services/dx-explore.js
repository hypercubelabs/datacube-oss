// DAT-9 part 2: logic of the Object Explorer for any object type: property filters, charts by any property, search around (pivot by link), comparison and CSV.
import {DX} from '../data/dx-lumina.js';
import {phrase,formatNumber} from '../core/i18n.js';
import {typeById,objectsOf,findObj,val,objId,objTitle,MON} from './dx-data.js';
import {foundFor} from './explorer-found.js';

const NUMT=['Integer','Long','Double','Decimal'];
export const isNum=p=>!!p&&NUMT.includes(p.type);
/** Primary key, title or link key: is a code, not a measure (without a thousand-thousand separator, without sum or average). */
export const isKeyProp=p=>!!p&&!!(p.pk||p.title||p.linkKey);
/** Numerical property that can be added and grouped into tracks. */
export const isMeasure=p=>isNum(p)&&!isKeyProp(p);
export const isDate=p=>!!p&&(p.type==='Date'||p.type==='Timestamp');
/** Name of an operator on screen. The value saved in the filter and sent to the server remains in English. */
export const opName=op=>/^[a-z]/.test(op)?phrase(op+'##filter'):op;
const named=(...ops)=>ops.map(op=>[op,opName(op)]);
export const opsFor=p=>isNum(p)?named('=','>','<','between'):isDate(p)?named('on','before','after','in month'):p?.type==='Boolean'?named('is'):named('is','is not','contains');
const blank=v=>v==null||v==='';
/** Number of value, or NaN when empty: empty is not zero (+null and +'' would give 0 and would enter the average, at least and in the range "0 – ..."). */
export const numOf=v=>blank(v)?NaN:+v;
/**
 * * Count, sum, average, minimum and maximum of a numerical property, only with the filled values such as count(coluna), sum, avg, min and max of SQL and the
 * Foundry aggregates: the valueless object is out of account (six photographs, one without insurance value: the average is the total divided by five).With
 * no value, sum, average, minimum and maximum are null (SQL also returns NULL), and the screen shows "—".
 */
export function measureOf(typeId,rows,key){
 let count=0,sum=0,min=Infinity,max=-Infinity;
 for(const r of rows){const v=numOf(val(typeId,r,key));if(!Number.isFinite(v))continue;count++;sum+=v;if(v<min)min=v;if(v>max)max=v;}
 return count?{count,sum,avg:sum/count,min,max}:{count:0,sum:null,avg:null,min:null,max:null};
}
/** Text without accent and in lower case, for the search of the screen marry "Corumbatai" with "Corumbatai". */
export const foldText=v=>String(v??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
/** True when the value passes the filter {op,value}. */
export function matches(v,f){
 const s=String(v??'');
 switch(f.op){
  case 'is':return s===String(f.value);
  case 'is not':return s!==String(f.value);
  case 'contains':return s.toLowerCase().includes(String(f.value).toLowerCase());
  case '=':return !blank(v)&&+v===+f.value;
  case '>':return !blank(v)&&+v>+f.value;
  case '<':return !blank(v)&&+v<+f.value;
  case 'between':{const [lo,hi]=String(f.value).split('|');return !blank(v)&&+v>=+lo&&+v<=+hi;}
  case 'on':return s===f.value;
  case 'before':return !!s&&s<f.value;
  case 'after':return !!s&&s>f.value;
  case 'in month':return s.startsWith(f.value);
 }
 return true;
}
// Only the text follows the language (120.5 in Portuguese); the filter value continues with point. No thousand-fold separator, because the range can be years.
const label=n=>formatNumber(Math.round(n*100)/100,{maximumFractionDigits:2,useGrouping:false});
/** Text that describes a filter value for the chip. */
export function filterText(f,p){
 if(f.op==='between'){const [a,b]=String(f.value).split('|');return `${label(+a)} – ${label(+b)}`;}
 if(f.op==='in month'){const m=/^(\d{4})-(\d\d)$/.exec(f.value);return m?`${MON[+m[2]-1]} ${m[1]}`:f.value;}
 if(['=','>','<'].includes(f.op)&&Number.isFinite(+f.value))return formatNumber(f.value,{maximumFractionDigits:20,useGrouping:false});
 return String(f.value);
}

// ---------- state of each exploration (volatile) ----------
const ORDER_CHARTS=[{prop:'region',metric:'sum:total_value'},{prop:'days_late',metric:'count'},{prop:'supplier',metric:'count'},{prop:'status',metric:'count'}];
export function defaultCharts(typeId){
 const t=typeById(typeId);if(!t)return [];
 const has=s=>t.props.some(p=>p.key===s.prop);
 if(typeId==='order'){const c=ORDER_CHARTS.filter(has);if(c.length)return c;}
 const rows=objectsOf(typeId);
 const cat=t.props.filter(p=>!p.pk&&!p.title&&p.type==='String'&&(()=>{const n=new Set(rows.map(r=>val(typeId,r,p.key))).size;return n>=2&&n<=8;})()).slice(0,3).map(p=>({prop:p.key,metric:'count'}));
 const num=t.props.find(isMeasure);
 return [...cat,...(num?[{prop:num.key,metric:'count'}]:[])].slice(0,4);
}
export function fresh(typeId){
 return {q:'',filters:typeId==='order'?[{id:'f0',prop:'status',op:'is',value:'Late'}]:[],charts:defaultCharts(typeId),mode:'explore',sel:[],base:null};
}
/** Exploration state of a type (created when first used). */
export function xs(typeId){
 const E=DX.explorer;E.x||={};
 return E.x[typeId]||(E.x[typeId]=fresh(typeId));
}
export function resetState(typeId,patch={}){const E=DX.explorer;E.x||={};E.x[typeId]={...fresh(typeId),filters:[],...patch};return E.x[typeId];}
export const newFilterId=()=>'f'+Date.now()+Math.floor(Math.random()*1000);

// ----------rows ----------
// The starting set (saved list or search around) saves the server ids (`tipo:chave`); the older ones, the key.
export function baseRows(typeId,st,skip){
 // Type larger than the loaded set: worth the objects the server found. The graph of the filtered property itself shows the other values, which the server left out.
 const found=skip&&!st.q?.trim()&&st.filters.some(f=>f.prop===skip)?null:foundFor(typeId,st);
 const all=found&&(found.rows.length||found.status==='ready')?found.rows:objectsOf(typeId);
 if(!st.base)return all;
 const t=typeById(typeId),set=new Set(st.base.ids);
 return all.filter(r=>(r.__oid&&set.has(r.__oid))||set.has(objId(t,r)));
}
/** Rows of an exploration. skip: property whose own filters are ignored (so its chart still shows the other values). */
export function exploreRows(typeId,st,skip){
 const t=typeById(typeId),q=foldText((st.q||'').trim());
 // In the actual type, the free search follows the server contract: only text with Searchable turned on.
 const textProps=t.real?t.props.filter(p=>p.type==='String'&&p.searchable!==false):t.props;
 return baseRows(typeId,st,skip).filter(r=>(!q||foldText(textProps.map(p=>val(typeId,r,p.key)).join(' ')).includes(q))&&st.filters.every(f=>f.prop===skip||matches(val(typeId,r,f.prop),f)));
}
/** Groups of a chart: [{key,label,n,value,filter:{op,value}}]. The sum ignores the void; group without any value of the measure has value null ("—"). */
export function chartData(typeId,spec,rows){
 const t=typeById(typeId),p=t?.props.find(x=>x.key===spec.prop);
 if(!p)return null;
 const mp=String(spec.metric||'').startsWith('sum:')?t.props.find(x=>x.key===spec.metric.slice(4)):null;
 const agg=rs=>{if(!mp)return rs.length;const m=measureOf(typeId,rs,mp.key);return m.count?Math.round(m.sum*100)/100:null;};
 let groups=[];
 if(isMeasure(p)){
  // Tracks with only the objects that have value: the void does not fall into the first track or pull the minimum to zero.
  const m=measureOf(typeId,rows,p.key);
  if(m.count){
   const lo=m.min,hi=m.max,nb=hi===lo?1:6,step=(hi-lo)/nb||1;
   const bins=Array.from({length:nb},(_,i)=>({a:lo+i*step,b:i===nb-1?hi:lo+(i+1)*step-step*1e-6,rows:[]}));
   rows.forEach(r=>{const v=numOf(val(typeId,r,p.key));if(!Number.isFinite(v))return;bins[Math.min(nb-1,Math.floor((v-lo)/step))].rows.push(r);});
   groups=bins.map((b,i)=>({key:String(i),label:nb===1?label(lo):`${label(b.a)} – ${label(i===nb-1?hi:b.a+step)}`,value:agg(b.rows),n:b.rows.length,filter:{op:'between',value:`${b.a}|${b.b}`}}));
  }
 }else if(isDate(p)){
  const m=new Map();
  rows.forEach(r=>{const v=String(val(typeId,r,p.key)||'').slice(0,7);if(!/^\d{4}-\d\d$/.test(v))return;(m.get(v)||m.set(v,[]).get(v)).push(r);});
  groups=[...m.entries()].sort((x,y)=>x[0]<y[0]?-1:1).map(([k,rs])=>({key:k,label:`${MON[+k.slice(5)-1]} ${k.slice(0,4)}`,value:agg(rs),n:rs.length,filter:{op:'in month',value:k}}));
 }else{
  const m=new Map();
  rows.forEach(r=>{const v=String(val(typeId,r,p.key)??'');if(!v)return;(m.get(v)||m.set(v,[]).get(v)).push(r);});
  groups=[...m.entries()].map(([k,rs])=>({key:k,label:k,value:agg(rs),n:rs.length,filter:{op:'is',value:k}})).sort((x,y)=>(y.value??-Infinity)-(x.value??-Infinity)).slice(0,10);
 }
 return {prop:p,metric:mp,groups,max:Math.max(1,...groups.map(g=>g.value??0))};
}
export const hasFilter=(st,prop,f)=>st.filters.find(x=>x.prop===prop&&x.op===f.op&&String(x.value)===String(f.value));

// ---------- comparison ----------
export function compareSets(typeId,a,b){
 const t=typeById(typeId),ia=new Set(a.map(r=>objId(t,r))),ib=new Set(b.map(r=>objId(t,r)));
 const both=[...ia].filter(x=>ib.has(x)),onlyA=[...ia].filter(x=>!ib.has(x)),onlyB=[...ib].filter(x=>!ia.has(x));
 return {both,onlyA,onlyB,nA:ia.size,nB:ib.size};
}
export function titleOf(typeId,id){const t=typeById(typeId);const r=findObj(typeId,id);return r?objTitle(t,r):id;}
// ---------- CSV ----------
export const csv=rows=>rows.map(r=>r.map(c=>`"${String(c??'').replace(/"/g,'""')}"`).join(',')).join('\n');
export function toCsv(typeId,rows){
 const t=typeById(typeId),props=t.props.filter(p=>p.vis!=='Hidden');
 return csv([props.map(p=>p.name),...rows.map(r=>props.map(p=>val(typeId,r,p.key)))]);
}
/** Stored form of an exploration state (saved explorations and lists). */
export const snapshot=(st)=>({q:st.q,filters:st.filters.map(f=>({...f})),charts:st.charts.map(c=>({...c})),mode:st.mode,base:st.base?{...st.base,ids:[...st.base.ids]}:null});
/** Applies a stored exploration, including the ones saved before the filters existed (status/region or prop/val). */
export function parseSaved(typeId,f={},ids){
 const filters=Array.isArray(f.filters)?f.filters.map(x=>({...x})):[];
 if(!Array.isArray(f.filters)){
  if(typeId==='order'){if(f.status&&f.status!=='All')filters.push({id:newFilterId(),prop:'status',op:'is',value:f.status});if(f.region)filters.push({id:newFilterId(),prop:'region',op:'is',value:f.region});}
  else if(f.prop&&f.val)filters.push({id:newFilterId(),prop:f.prop,op:'is',value:f.val});
 }
 const st={...fresh(typeId),q:f.q||'',filters,charts:Array.isArray(f.charts)&&f.charts.length?f.charts.map(c=>({...c})):defaultCharts(typeId),mode:f.mode||'explore',base:f.base||null};
 if(ids)st.base={ids:[...ids],label:''};
 return st;
}
export function restore(typeId,f={},ids){const E=DX.explorer;E.x||={};return E.x[typeId]=parseSaved(typeId,f,ids);}
