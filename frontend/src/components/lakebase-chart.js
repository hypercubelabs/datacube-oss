// Datacube Database (DAT-248) connection chart: active, idle and idle in transaction lines plus the database limit line, in pure SVG with the
// token colors of the app (--lb-c*), on both themes. It only draws what the API measures (connections); no CPU or RAM.
import {esc} from '../core/utils.js';
import {t,formatNumber,intlLocale} from '../core/i18n.js';

export const SERIES=[['active','lb-s-active','active'],['idle','lb-s-idle','idle'],['idleInTransaction','lb-s-itx','idleInTransaction']];
const W=720,H=240,L=44,R=16,T=12,B=30;
const niceMax=v=>{if(v<=4)return 4;const p=10**Math.floor(Math.log10(v)),m=[1,2,2.5,5,10].find(k=>k*p>=v);return m*p;};
const tick=(ms,win)=>new Date(ms).toLocaleString(intlLocale(),win==='hour'?{hour:'2-digit',minute:'2-digit'}:{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});

/** Continuous Excerpts: a hole larger than 3x the typical interval (suspended compute) breaks the line. */
function segments(points){
 if(points.length<2)return points.length?[points]:[];
 const gaps=points.slice(1).map((p,i)=>p[0]-points[i][0]).sort((a,b)=>a-b),limit=Math.max(gaps[gaps.length>>1]*3,1);
 const out=[[points[0]]];
 for(let i=1;i<points.length;i++){if(points[i][0]-points[i-1][0]>limit)out.push([]);out.at(-1).push(points[i]);}
 return out;
}
export function connectionChart(history,{emptyText}){
 const items=(history?.items||[]).filter(i=>Number.isFinite(Date.parse(i.observedAt))).sort((a,b)=>Date.parse(a.observedAt)-Date.parse(b.observedAt));
 if(!items.length)return `<p class="lb-note" role="status">${esc(emptyText)}</p>`;
 const win=history.window,limit=[...items].reverse().find(i=>i.databaseLimit!==null&&i.databaseLimit!==undefined)?.databaseLimit??null;
 const from=Date.parse(items[0].observedAt),to=Date.parse(items.at(-1).observedAt),span=Math.max(to-from,1);
 const seriesMax=Math.max(1,...items.map(i=>Math.max(i.total,i.active,i.idle,i.idleInTransaction)));
 // Limit far above the series would flatten the lines: the scale follows the series and the limit line is at the top, with the value on the label.
 const offScale=limit!==null&&limit>Math.max(seriesMax*5,20),max=niceMax(offScale?seriesMax:Math.max(seriesMax,limit??0));
 const x=ms=>L+(items.length===1?(W-L-R)/2:(ms-from)/span*(W-L-R)),y=v=>T+(H-T-B)*(1-v/max);
 const grid=[0,1,2,3,4].map(i=>{const v=max*i/4;return `<line class="lb-ch-grid" x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}"/><text class="lb-ch-label" x="${L-6}" y="${y(v)+4}" text-anchor="end">${esc(formatNumber(v))}</text>`;}).join('');
 const xs=items.length===1?[from]:[0,1,2,3,4].map(i=>from+span*i/4);
 const axis=xs.map((ms,i)=>`<text class="lb-ch-label" x="${x(ms)}" y="${H-8}" text-anchor="${xs.length===1?'middle':i===0?'start':i===xs.length-1?'end':'middle'}">${esc(tick(ms,win))}</text>`).join('');
 const lines=SERIES.map(([key,cls])=>{
  const pts=items.map(i=>[Date.parse(i.observedAt),i[key]]);
  return segments(pts).map(seg=>seg.length===1?`<circle class="lb-ch-dot ${cls}" cx="${x(seg[0][0])}" cy="${y(seg[0][1])}" r="3"/>`:`<polyline class="lb-ch-line ${cls}" fill="none" points="${seg.map(p=>`${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ')}"/>`).join('');
 }).join('');
 const capY=limit===null?0:offScale?T:y(limit),capText=limit===null?'':esc(t('lakebase.metrics.activity.limitLabel',{n:formatNumber(limit)})),
  cap=limit===null?'':`<line class="lb-ch-limit" x1="${L}" x2="${W-R}" y1="${capY}" y2="${capY}"/><text class="lb-ch-label lb-ch-limit-label" x="${W-R}" y="${capY+(offScale||limit>=max?13:-4)}" text-anchor="end">${capText}</text>`;
 const last=items.at(-1),legend=[...SERIES.map(([key,cls,label])=>`<li><i class="lb-sw ${cls}"></i>${esc(t('lakebase.metrics.activity.'+label))}<b>${esc(formatNumber(last[key]))}</b></li>`),
  `<li><i class="lb-sw lb-s-limit"></i>${esc(t('lakebase.metrics.activity.limit'))}<b>${esc(limit===null?t('lakebase.metrics.activity.limitNone'):formatNumber(limit))}</b></li>`].join('');
 const label=t('lakebase.metrics.activity.chartLabel',{count:items.length,active:last.active,idle:last.idle,itx:last.idleInTransaction});
 return `<figure class="lb-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet">${grid}${axis}${cap}${lines}</svg><figcaption><ul class="lb-legend">${legend}</ul></figcaption></figure>`;
}
