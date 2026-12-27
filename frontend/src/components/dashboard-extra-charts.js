import {esc} from '../core/utils.js';
import {isNumericType} from '../core/numeric-type.js';
import {t} from '../core/i18n.js';
// Same palette as result-chart.js: the workspace theme's visualization colors when the dashboard has one (SET-09).
const colors=Array.from({length:20},(_,i)=>`var(--chart-${i+1},${['var(--primary)','var(--success)','var(--warning)','var(--danger)'][i%4]})`);
const own=(row,key)=>Object.hasOwn(row??{},key)?row[key]:undefined;
const number=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
function decimal(value){const match=String(value).match(/^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);if(!match)return null;const exponent=Number(match[4]??0)-(match[3]?.length??0);if(Math.abs(exponent)>1000)return null;let coefficient=BigInt((match[1]==='-'?'-':'')+match[2]+(match[3]??''));let power=exponent;if(coefficient===0n)return {coefficient:0n,power:0};while(coefficient%10n===0n){coefficient/=10n;power++;}return {coefficient,power};}
const exactCoordinate=value=>{const a=decimal(value),b=decimal(Number(value));return a&&b&&a.coefficient===b.coefficient&&a.power===b.power;};
function rationalText(numerator,denominator){const negative=numerator<0n;if(negative)numerator=-numerator;let text=String(numerator/denominator),remainder=numerator%denominator;if(remainder){text+='.';for(let i=0;i<16&&remainder;i++){remainder*=10n;text+=String(remainder/denominator);remainder%=denominator;}if(remainder)text+='…';}return (negative?'-':'')+text;}
export const extraChart=kind=>['pie','scatter','histogram'].includes(kind);
export function extraChartError(v,data){
 if(!data||!Array.isArray(data.rows)||!Array.isArray(data.columns)||!v.mapping)return t('dashboards.charts.mapping');
 const {mapping:m,kind}=v,columns=new Map(data.columns.map(c=>[c.name,c]));
 const names=kind==='histogram'?[m.value]:[m.x,...(m.y??[])];
 if(columns.size!==data.columns.length||names.some(n=>!columns.has(n))||new Set(names).size!==names.length)return t('dashboards.charts.mapping');
 const numeric=kind==='histogram'?names:kind==='scatter'?names:m.y;
 if(!numeric?.length||numeric.some(n=>!isNumericType(columns.get(n)?.type))||numeric.some(n=>data.rows.some(row=>own(row,n)!==null&&!number(own(row,n)))))return t('dashboards.charts.numeric');
 if(kind==='scatter'&&[m.x,...(m.y??[])].some(name=>data.rows.some(row=>own(row,name)!==null&&!exactCoordinate(own(row,name)))))return t('dashboards.charts.precision');
 if(kind!=='histogram'&&(!m.y?.length||m.y.length>10))return t('dashboards.charts.mapping');
 if(kind==='histogram'){if(!Number.isInteger(m.bins)||m.bins<1||m.bins>50)return t('dashboards.charts.binsError');const values=data.rows.map(row=>own(row,m.value)).filter(number).map(Number);if(values.length&&!Number.isFinite(Math.max(...values)-Math.min(...values)))return t('dashboards.charts.numeric');}
 if(kind==='pie'){
  if(m.y.length!==1||data.rows.length>50||new Set(data.rows.map(row=>JSON.stringify(own(row,m.x)))).size!==data.rows.length)return t('dashboards.charts.pieCategories');
  const values=data.rows.map(row=>own(row,m.y[0]));
  if(values.some(value=>!number(value)||Number(value)<0)||!Number.isFinite(values.reduce((sum,value)=>sum+Number(value),0))||values.length&&values.every(value=>Number(value)===0))return t('dashboards.charts.pieValues');
 }
 return '';
}
const svg=(v,body)=>`<svg class="result-chart" viewBox="0 0 640 260" role="img" aria-label="${esc(v.title)}">${body}</svg>`;
const note=key=>`<p class="result-status">${esc(t(key))}</p>`;
export function histogramBins(values,count){
 if(!Number.isInteger(count)||count<1||count>50)return [];
 const numbers=values.filter(number).map(decimal);if(!numbers.length||numbers.some(n=>!n))return [];
 const power=Math.min(...numbers.map(n=>n.power)),scaled=numbers.map(n=>n.coefficient*10n**BigInt(n.power-power));
 const low=scaled.reduce((a,b)=>a<b?a:b),high=scaled.reduce((a,b)=>a>b?a:b),span=high-low;
 const factor=power>=0?10n**BigInt(power):1n,divisor=power<0?10n**BigInt(-power):1n;
 const edge=(numerator,denominator)=>rationalText(numerator*factor,denominator*divisor);
 if(span===0n)return [{low:edge(low,1n),high:edge(high,1n),count:numbers.length}];
 const bins=Array.from({length:count},(_,i)=>({low:edge(low*BigInt(count)+span*BigInt(i),BigInt(count)),high:edge(low*BigInt(count)+span*BigInt(i+1),BigInt(count)),count:0}));
 for(const value of scaled){const index=Number((value-low)*BigInt(count)/span);bins[Math.min(count-1,index)].count++;}
 return bins;
}
export function renderExtraChart(v,data){
 const error=extraChartError(v,data);if(error)return `<p role="status">${esc(error)}</p>`;
 if(!data.rows.length)return `<p>${esc(t('dashboards.charts.empty'))}</p>`;
 const m=v.mapping,rows=data.rows.slice(0,200);
 if(v.kind==='histogram'){
  const bins=histogramBins(rows.map(row=>own(row,m.value)),m.bins);if(!bins.length)return `<p>${esc(t('dashboards.charts.empty'))}</p>`;
  const max=Math.max(...bins.map(b=>b.count)),width=560/bins.length;
  return svg(v,bins.map((b,i)=>`<rect x="${40+i*width}" y="${220-b.count/max*200}" width="${Math.max(.1,width-1)}" height="${b.count/max*200}" fill="${colors[0]}"><title>${esc(b.low)} – ${esc(b.high)}${i===bins.length-1?' (≤)':' (<)'}: ${b.count}</title></rect>`).join('')+`<text x="40" y="245" fill="currentColor">${esc(bins[0].low)}</text><text x="600" y="245" text-anchor="end" fill="currentColor">${esc(bins.at(-1).high)}</text><text x="4" y="20" fill="currentColor">${max}</text>`)+note('dashboards.charts.histogramSample');
 }
 if(v.kind==='pie'){
  const total=rows.reduce((sum,row)=>sum+Number(own(row,m.y[0])),0);let angle=-Math.PI/2;
  const segments=rows.map((row,i)=>{const value=Number(own(row,m.y[0])),fraction=value/total,start=angle;angle+=fraction*2*Math.PI;if(!value)return '';const title=`<title>${esc(own(row,m.x)??'—')}: ${esc(own(row,m.y[0]))} (${(fraction*100).toFixed(1)}%)</title>`;return fraction===1?`<circle cx="230" cy="125" r="100" fill="${colors[i%colors.length]}">${title}</circle>`:`<path d="M230 125 L${230+100*Math.cos(start)} ${125+100*Math.sin(start)} A100 100 0 ${fraction>.5?1:0} 1 ${230+100*Math.cos(angle)} ${125+100*Math.sin(angle)} Z" fill="${colors[i%colors.length]}" stroke="var(--bg)" stroke-width="1">${title}</path>`;});
  return svg(v,segments.join(''))+`<div class="result-chart-legend">${rows.map((row,i)=>`<span style="color:${colors[i%colors.length]}">${esc(own(row,m.x)??'—')}: ${esc(own(row,m.y[0]))}</span>`).join('')}</div>`+note('dashboards.charts.pageSample');
 }
 const valid=rows.filter(row=>number(own(row,m.x))),xs=valid.map(row=>Number(own(row,m.x))),ys=valid.flatMap(row=>m.y.map(y=>own(row,y)).filter(number).map(Number));
 if(!xs.length||!ys.length)return `<p>${esc(t('dashboards.charts.empty'))}</p>`;
 const lowX=Math.min(...xs),highX=Math.max(...xs),lowY=Math.min(...ys),highY=Math.max(...ys),spanX=highX-lowX,spanY=highY-lowY;
 if(!Number.isFinite(spanX)||!Number.isFinite(spanY))return `<p>${esc(t('dashboards.charts.numeric'))}</p>`;
 return svg(v,`<path d="M40 20 V220 H600" fill="none" stroke="currentColor" opacity=".3"/>`+valid.map(row=>m.y.map((y,j)=>own(row,y)===null?'':`<circle cx="${spanX?40+(Number(own(row,m.x))-lowX)/spanX*560:320}" cy="${spanY?220-(Number(own(row,y))-lowY)/spanY*200:120}" r="3" fill="${colors[j%colors.length]}"><title>${esc(m.x)}: ${esc(own(row,m.x))} · ${esc(y)}: ${esc(own(row,y))}</title></circle>`).join('')).join('')+`<text x="40" y="245" fill="currentColor">${esc(lowX)}</text><text x="600" y="245" text-anchor="end" fill="currentColor">${esc(highX)}</text><text x="4" y="20" fill="currentColor">${esc(highY)}</text><text x="4" y="220" fill="currentColor">${esc(lowY)}</text>`)+`<div class="result-chart-legend">${m.y.map((y,j)=>`<span style="color:${colors[j%colors.length]}">${esc(y)}</span>`).join('')}</div>`+note('dashboards.charts.pageSample');
}
