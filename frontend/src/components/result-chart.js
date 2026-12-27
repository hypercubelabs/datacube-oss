import {extraChart,extraChartError,renderExtraChart} from './dashboard-extra-charts.js';
import {esc} from '../core/utils.js';
import {isNumericType} from '../core/numeric-type.js';
import {QUERY_VISUALIZATION as t} from '../core/query-visualization-strings.js';
// Workspace theme (SET-09): the dashboard canvas sets --chart-1..20 from the theme's visualization colors; without it, the four base colors.
const base=['var(--primary)','var(--success)','var(--warning)','var(--danger)'];
export const chartPalette=Array.from({length:20},(_,i)=>`var(--chart-${i+1},${base[i%base.length]})`);
const palette=chartPalette;
const own=(row,key)=>Object.hasOwn(row??{},key)?row[key]:undefined;
export function visualizationError(v,data){
 if(extraChart(v?.kind))return extraChartError(v,data);
 if(!data||!Array.isArray(data.columns)||!Array.isArray(data.rows)||!v?.mapping)return t.incompatible;
 const columns=new Map(data.columns.map(c=>[c.name,c]));if(columns.size!==data.columns.length)return t.incompatible;
 if(v.kind==='table'&&v.mapping.columns?.length>100||v.mapping.y?.length>10)return t.mappingLimit;
 const names=v.kind==='table'?v.mapping.columns:v.kind==='counter'?[v.mapping.value]:[v.mapping.x,...(v.mapping.y??[])];
 if(!names?.length||names.some(n=>!columns.has(n)))return t.incompatible;
 if(v.kind!=='table'){const ys=v.kind==='counter'?[v.mapping.value]:v.mapping.y;if(!ys?.length||ys.some(n=>!isNumericType(columns.get(n).type)))return t.numeric;for(const row of data.rows)for(const y of ys){const value=own(row,y);if(value!==null&&(value===undefined||value===''||!Number.isFinite(Number(value))))return t.incompatible;}}
 if(v.kind==='counter'&&data.rows.length!==1)return t.counter;
 if(!['table','counter'].includes(v.kind)){const values=data.rows.flatMap(row=>(v.mapping.y??[]).map(y=>own(row,y)).filter(x=>x!==null).map(Number));if(!Number.isFinite(Math.max(1,...values)-Math.min(0,...values)))return t.incompatible;}
 return '';
}
export function resultChart(v,data,{markAttributes=()=>''}={}){
 if(extraChart(v?.kind))return renderExtraChart(v,data);
 const error=visualizationError(v,data);if(error)return `<p role="status">${esc(error)}</p>`;
 if(v.kind==='counter')return `<strong class="dash-counter">${esc(own(data.rows[0],v.mapping.value)??'—')}</strong>`;
 const rows=data.rows.slice(0,200),ys=v.mapping.y;if(!rows.length)return `<p>${esc(t.empty)}</p>`;
 const values=rows.flatMap(row=>ys.map(y=>own(row,y)).filter(x=>x!==null).map(Number)),low=Math.min(0,...values),high=Math.max(1,...values),span=high-low||1,toY=value=>220-(value-low)/span*200,zero=toY(0),x=i=>44+(i+.5)*560/rows.length;
 const series=ys.map((y,j)=>{const color=palette[j%palette.length],dash=j>=base.length?' stroke-dasharray="6 3"':'';
  if(v.kind==='bar')return rows.map((row,i)=>{const value=own(row,y);if(value===null)return '';const width=Math.max(.3,560/rows.length/(ys.length+1)),at=toY(Number(value)),left=x(i)+(j-ys.length/2)*width;return `<rect x="${left}" y="${Math.min(at,zero)}" width="${width}" height="${Math.max(.3,Math.abs(at-zero))}" fill="${color}" ${markAttributes(i)}><title>${esc(own(row,v.mapping.x)??'—')} · ${esc(y)}: ${esc(value)}</title></rect>`;}).join('');
  let paths=[],points=[];for(const [i,row]of rows.entries()){const value=own(row,y);if(value===null){if(points.length)paths.push(points);points=[];}else points.push([x(i),toY(Number(value))]);}if(points.length)paths.push(points);
  return (v.kind==='area'?paths.map(p=>`<polygon points="${p[0][0]},${zero} ${p.map(pair=>pair.join(',')).join(' ')} ${p.at(-1)[0]},${zero}" fill="${color}" opacity=".25"/>`).join(''):'')+paths.map(p=>`<polyline points="${p.map(pair=>pair.join(',')).join(' ')}" fill="none" stroke="${color}" stroke-width="2"${dash}/>`).join('')+rows.map((row,i)=>{const value=own(row,y);return value===null?'':`<circle cx="${x(i)}" cy="${toY(Number(value))}" r="2" fill="${color}" ${markAttributes(i)}><title>${esc(own(row,v.mapping.x)??'—')} · ${esc(y)}: ${esc(value)}</title></circle>`;}).join('');
 }).join('');
 const ticks=rows.map((row,i)=>i%Math.max(1,Math.ceil(rows.length/8))===0?`<text x="${x(i)}" y="242" text-anchor="middle" fill="currentColor" font-size="10">${esc(String(own(row,v.mapping.x)??'—').slice(0,20))}</text>`:'').join('');
 return `<svg class="result-chart" viewBox="0 0 640 260" role="img" aria-label="${esc(v.title)}"><line x1="40" y1="${zero}" x2="610" y2="${zero}" stroke="currentColor" opacity=".3"/><text x="4" y="20" fill="currentColor" font-size="10">${esc(high)}</text><text x="4" y="220" fill="currentColor" font-size="10">${esc(low)}</text>${series}${ticks}</svg><div class="result-chart-legend">${ys.map((y,j)=>`<span style="color:${palette[j%palette.length]}">${esc(y)}</span>`).join('')}</div><p class="result-status">${esc(t.sample)}</p>`;
}
