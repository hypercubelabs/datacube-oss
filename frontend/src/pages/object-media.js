import {esc} from '../core/utils.js';
import {MEDIA as t} from '../core/media-extraction-strings.js';
import {objectView} from '../services/object-view-state.js';
import {mediaState} from '../services/media-extraction.js';
import {skeleton} from '../shell/skeletons.js';

export function objectMedia(){
  const view=objectView();if(!view)return '';
  const files=view.type.properties.filter(p=>['media','attachment'].includes(p.type)&&view.record.properties[p.name]?.volume);
  if(!files.length)return '';
  return `<section class="dx-card"><h3>${t.title}</h3><p class="dx-mute">${t.hint}</p>${files.map(p=>{
    const state=mediaState(p.name),file=view.record.properties[p.name],job=state.job,busy=state.busy;
    return `<section data-media-property="${esc(p.name)}"><h4>${esc(p.displayName||p.name)} · ${esc(String(file.path).split('/').pop())}</h4><div class="dx-btnrow"><select class="dx-input" data-in="mediaLanguage" data-property="${esc(p.name)}" aria-label="${t.language}" ${busy?'disabled':''}>${['auto','pt','en'].map(lang=>`<option value="${lang}" ${state.language===lang?'selected':''}>${t[lang]}</option>`).join('')}</select><button class="btn" data-a="mediaExtract" data-property="${esc(p.name)}" ${busy||['queued','running'].includes(job?.state)?'disabled':''}>${job?t.reprocess:(file.contentType?.startsWith('audio/')||/\.wav$/i.test(file.path))?t.transcribe:t.extract}</button><button class="btn" data-a="mediaRefresh" data-property="${esc(p.name)}" ${busy?'disabled':''}>${state.loaded?t.refresh:t.load}</button><button class="btn" data-a="dxRichOpenFile" data-volume="${esc(file.volume.id)}" data-path="${esc(file.path)}">${esc(String(file.path).split('/').pop())}</button></div>
    ${busy?skeleton(t.running):''}${state.error?`<p class="dx-banner bad" role="alert">${esc(state.error)}</p>`:''}${job?`<p role="status">${esc(job.state==='failed'?t.failedState:t[job.state]||t.requestFailed)}</p>${job.state==='failed'?`<p class="dx-mute">${t.failed}</p>`:''}`:state.loaded?`<p class="dx-mute">${t.none}</p>`:''}
    ${job?.state==='succeeded'?`<form data-submit="mediaSearch" data-property="${esc(p.name)}" class="dx-btnrow"><input class="dx-input" name="q" value="${esc(state.q)}" maxlength="200" placeholder="${t.query}" aria-label="${t.query}"><button class="btn" ${busy?'disabled':''}>${t.search}</button></form>${state.items.length?state.items.map(s=>`<article><small>${esc(t[s.method]||'')}${s.page?' · '+t.page(s.page):''}${s.startMillis!==undefined?' · '+t.time(s.startMillis,s.endMillis):''}</small><p style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(s.text)}</p></article>`).join(''):state.loaded&&!busy?`<p class="dx-mute">${t.empty}</p>`:''}${state.cursor?`<button class="btn" data-a="mediaMore" data-property="${esc(p.name)}" ${busy?'disabled':''}>${t.more}</button>`:''}`:''}</section>`;
  }).join('')}</section>`;
}
