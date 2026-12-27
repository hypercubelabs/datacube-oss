import {esc} from '../core/utils.js';
import {phrase, intlLocale} from '../core/i18n.js';
// Graph of executions in the Plotly drawing of the reference: area 16 px margin, 106 px height, middle and zero line, labels
// from 12 to 12 hours and legend aligned to the left (measures copied from the DOM real /jobs/runs).
export const CHART_STATES=[['Failed','failed'],['Skipped','skipped'],['Succeeded','succeeded'],['Running','running'],['Canceled','canceled']];
const MONTHS=[phrase('Jan'),phrase('Feb'),phrase('Mar'),phrase('Apr'),phrase('May'),phrase('Jun'),phrase('Jul'),phrase('Aug'),phrase('Sep'),phrase('Oct'),phrase('Nov'),phrase('Dec')];
const tickLabel=d=>{const h=d.getHours(),h12=h%12===0?12:h%12;return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${h12} ${h<12?'AM':'PM'}`;};
const when=value=>{const t=Date.parse(value);return Number.isFinite(t)?t:NaN;};
function ticks(from,to){const out=[];if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>1000*3600*24*40)return out;const d=new Date(from);d.setMinutes(0,0,0);d.setHours(d.getHours()<12?12:24);if(d.getTime()<from)d.setHours(d.getHours()+12);while(d.getTime()<=to-3600000){out.push(d.getTime());d.setHours(d.getHours()+12);}return out;}
export function runsChart(u){
 const series=Array.isArray(u.series)?u.series:[],counts=point=>point.counts||{};
 const total=point=>CHART_STATES.reduce((n,[key])=>n+(Number(counts(point)[key])||0),0);
 const max=Math.max(1,...series.map(total));
 let from=when(u.range?.from),to=when(u.range?.to);
 if(!Number.isFinite(from)||!Number.isFinite(to)){to=Date.now();from=to-1000*3600*48;}
 const HOUR=3600000,bins=Math.max(1,Math.round((to-from)/HOUR)-1),pct=bin=>100*bin/bins;
 const bars=series.map((point,i)=>{let bottom=0;return CHART_STATES.map(([key,cls])=>{const count=Number(counts(point)[key])||0;if(!count)return '';const height=100*count/max,html=`<i class="runs-chart-bar runs-chart-${cls}" style="left:${pct((when(point.at)-from)/HOUR+0.05)}%;width:${pct(0.9)}%;bottom:${bottom}%;height:${height}%" title="${esc(new Date(point.at).toLocaleString(intlLocale()))}: ${key} ${count}"></i>`;bottom+=height;return html;}).join('');}).join('');
 const xs=ticks(from,to).map(t=>{const x=pct((t-from)/HOUR+0.5);return `<i class="runs-chart-tick" style="left:${x}%"></i><span class="runs-chart-xlabel" style="left:${x}%">${esc(tickLabel(new Date(t)))}</span>`;}).join('');
 const half=Math.round(max/2),ticksY=series.length?[[0,'0'],...(half>0&&half<max?[[50,String(half)]]:[]),[100,String(max)]]:[[0,'0']],ylabel=ticksY.map(([y,label])=>`<span class="runs-chart-ylabel" style="bottom:${y}%">${label}</span>`).join('');
 const keys=CHART_STATES.filter(([key],i)=>i<3||series.some(point=>Number(counts(point)[key])>0)).map(([label,cls])=>`<button class="runs-chart-key" data-a="jobsRunChartStatus" data-value="${label}" aria-pressed="${u.runStatus===label}"><i class="runs-chart-swatch runs-chart-${cls}"></i>${phrase(label)}</button>`).join('');
 return `<figure class="runs-chart" aria-label="${phrase`Local runs by start time and status`}"><div class="runs-chart-plot"><span class="runs-chart-grid"></span><span class="runs-chart-zero"></span>${ylabel}${bars}${xs}</div><figcaption>${keys}</figcaption></figure>`;
}
