import {SERIES as t} from '../core/time-series-strings.js';
import {esc} from '../core/utils.js';
import {seriesView} from '../services/time-series-api.js';
import {skeleton} from '../shell/skeletons.js';

export function timeSeriesProperties(type){
  const rows=type.timeSeries||[];
  return `<section class="dx-box"><header><h3>${t.title} <span class="dx-count">${rows.length}</span></h3><button class="btn dx-sm" data-a="tsCreate">${t.create}</button></header>
  ${rows.length?`<div class="dx-table" style="--cols:minmax(140px,1.5fr) minmax(160px,2fr) 100px"><div class="dx-tr h"><span>${t.property}</span><span>${t.source}</span><span></span></div>${rows.map(row=>`<div class="dx-tr"><span><strong>${esc(row.displayName||row.name)}</strong><small class="dx-mute">${esc(row.name)}${row.unit?' · '+esc(row.unit):''}</small></span><span><code>${esc(row.seriesIdProperty)} → ${esc(row.seriesIdColumn)}</code><small class="dx-mute">${esc(row.timestampColumn)} · ${esc(row.valueColumn)}</small></span><span><button class="btn dx-sm" data-a="tsEdit" data-property="${esc(row.name)}">${t.edit}</button><button class="btn dx-sm" data-a="tsRemove" data-property="${esc(row.name)}">${t.remove}</button></span></div>`).join('')}</div>`:`<p class="dx-mute">${t.empty}</p>`}</section>`;
}
function plot(points){
  const values=points.map(p=>Number(p.value?.value)),times=points.map(p=>Date.parse(p.timestamp));
  if(!points.length||values.some(v=>!Number.isFinite(v))||times.some(v=>!Number.isFinite(v)))return '';
  const minT=Math.min(...times),maxT=Math.max(...times),scale=Math.max(...values.map(v=>Math.abs(v)),1);
  const normalized=values.map(v=>v/scale),minV=Math.min(...normalized),maxV=Math.max(...normalized);
  const x=i=>30+(times[i]-minT)/(maxT-minT||1)*540,y=i=>140-(normalized[i]-minV)/(maxV-minV||1)*115;
  return `<div class="dx-scrollx"><svg viewBox="0 0 600 170" role="img" aria-label="${t.chartLabel}"><path d="M30 15V145H580" fill="none" stroke="currentColor" opacity=".35"/>${points.map((p,i)=>`<circle cx="${x(i).toFixed(2)}" cy="${y(i).toFixed(2)}" r="3" fill="currentColor"><title>${esc(p.timestamp)} · ${esc(p.value?.value)}</title></circle>`).join('')}</svg></div><p class="dx-mute">${t.noInterpolation}</p>`;
}
export function timeSeriesObject(type,record){
  const view=seriesView();if(!view||view.objectId!==record.__oid)return `<p class="dx-mute">${t.empty}</p>`;
  const selected=view.properties.find(p=>p.name===view.property),busy=view.status==='loading',data=view.data;
  const value=v=>v?.type==='null'?'—':String(v?.value??'—');
  return `<form class="dx-form" data-submit="tsQuery"><div class="dx-two"><label>${t.property}<select class="dx-input" name="property">${view.properties.map(p=>`<option value="${esc(p.name)}" ${p.name===view.property?'selected':''}>${esc(p.displayName||p.name)}</option>`).join('')}</select></label><label>${t.from}<input class="dx-input" type="datetime-local" name="from" value="${esc(view.from)}" required></label><label>${t.to}<input class="dx-input" type="datetime-local" name="to" value="${esc(view.to)}" required></label></div><p class="dx-mute">${t.rangeHint}</p><button class="btn dx-sm" type="submit" ${busy?'disabled':''}>${t.apply}</button> <button class="btn dx-sm" type="button" data-a="tsRefresh" ${busy?'disabled':''}>${t.refresh}</button></form>
  ${view.error?`<p class="dx-banner bad" role="alert">${esc(view.error)}</p>`:''}${busy?skeleton(t.loading):''}
  ${t.failure[data?.error]?`<p class="dx-banner bad" role="alert">${esc(t.failure[data.error])}</p>`:''}
  ${data?`${data.state==='never_projected'?`<p class="dx-mute">${t.never}</p>`:data.state==='unassigned'?`<p class="dx-mute">${t.unassigned}</p>`:`<p class="dx-mute">${data.state==='stale'?t.stale:t.fresh} · ${t.count(view.points.length)}</p>${data.sampledFrom?`<p class="dx-mute">${t.sampled(view.points.length,data.sampledFrom)}</p>`:''}`}
    ${view.points.length?`${plot(view.points)}<div class="dx-scrollx"><table class="dx-mini"><thead><tr><th>${t.timestamp}</th><th>${t.measurement}${selected?.unit?' · '+esc(selected.unit):''}</th></tr></thead><tbody>${view.points.map(p=>`<tr><td>${esc(p.timestamp)}</td><td>${esc(value(p.value))}</td></tr>`).join('')}</tbody></table></div>`:!['never_projected','unassigned'].includes(data.state)?`<p class="dx-mute">${t.noPoints}</p>`:''}
    <p class="dx-mute">${data.sourceSnapshot?`${t.snapshot}: <code>${esc(data.sourceSnapshot.snapshotId)}</code>`:''}${data.projectedTypeVersion?' · '+t.version+': '+esc(data.projectedTypeVersion):''}${data.watermark?' · '+t.watermark+': '+esc(data.watermark):''}</p>`:''}`;
}
