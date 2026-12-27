// DAT-9: generic dialog of the new screens (form and confirmation). State lives in DX.ui.dlg (volatile); actions in actions/dx-dialog.js.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {DX} from '../data/dx-lumina.js';
import {T} from '../core/foundry-strings.js';
import {skeleton} from '../shell/skeletons.js';
import {dxi,modal,field} from './dx-kit.js';

const opts=(f,vals)=>typeof f.options==='function'?f.options(vals):(f.options||[]);
function input(f,v,vals,err){
 const d=`data-in="dxDlgVal" data-key="${f.key}"${err?` aria-invalid="true" aria-describedby="dlg-error-${esc(f.key)}"`:''}${f.lock?` disabled aria-disabled="true" title="${esc(f.lock)}"`:f.disabled?` disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}"`:''}`;
 if(f.type==='select')return `<select class="dx-input" ${d} aria-label="${esc(f.label)}">${opts(f,vals).map(o=>{const [val,label=val,disabled=false]=Array.isArray(o)?o:[o];return `<option value="${esc(val)}" ${String(val)===String(v)?'selected':''} ${disabled?'disabled':''}>${esc(label)}</option>`;}).join('')}</select>`;
 if(f.type==='multiselect')return `<select multiple size="6" class="dx-input" ${d} aria-label="${esc(f.label)}">${opts(f,vals).map(o=>{const [val,label=val]=Array.isArray(o)?o:[o];return `<option value="${esc(val)}" ${(Array.isArray(v)?v:[]).includes(val)?'selected':''}>${esc(label)}</option>`;}).join('')}</select>`;
 if(f.type==='button')return `<button type="button" class="btn" data-a="dxDlgField" data-key="${esc(f.key)}" ${f.disabled?'disabled':''}>${esc(f.text||f.label)}</button>`;
 if(f.type==='textarea')return `<textarea class="dx-input" rows="3" ${d} data-focus="dlg-${f.key}" placeholder="${esc(f.ph||'')}">${esc(v)}</textarea>`;
 if(f.type==='check')return `<span class="dx-check"><input type="checkbox" ${d} ${v?'checked':''}> ${esc(f.text||'')}</span>`;
 return `<input class="dx-input" type="${f.type||'text'}" ${d} data-focus="dlg-${f.key}" value="${esc(v)}" placeholder="${esc(f.ph||'')}">`;
}
/** Renders the open dialog (or nothing). */
export function dialogHtml(){
 const g=DX.ui.dlg;
 if(!g)return '';
 const c=T.c;
 if(g.kind==='info')return modal(g.title,typeof g.body==='function'?g.body():g.body,`<span class="grow"></span><button class="btn primary" data-a="dxDlgClose">${c.close}</button>`,{cls:g.wide?'wide':'',close:'dxDlgClose'});
 if(g.kind==='confirm')return modal(g.title,`<p>${esc(g.text)}</p>${g.list?.length?`<ul class="dx-ul">${g.list.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:''}${g.error?`<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(g.error)}</span></div>`:''}`,`<span class="grow"></span><button class="btn" data-a="dxDlgClose">${c.cancel}</button><button class="btn primary ${g.danger===false?'':'dx-dangerbtn'}" ${g.busy?'disabled':''} data-a="dxDlgRun" data-focus="dlg-ok">${esc(g.label||c.confirm)}</button>`,{close:'dxDlgClose'});
 const fields=typeof g.fields==='function'?g.fields(g.vals):g.fields;
 const body=`<form id="dx-dlg-form" class="dx-form" data-submit="dxDlgSubmit" novalidate>${g.note?`<p class="dx-mute">${esc(g.note)}</p>`:''}${fields.map(f=>{if(f.type==='loading')return skeleton(f.label);if(f.type==='heading')return `<h4 class="dx-form-h">${esc(f.label)}</h4>`;if(f.type==='note')return `<p class="dx-mute">${esc(f.label)}</p>`;const err=g.errors?.[f.key];return field((f.label??'')+(f.req?' *':''),input(f,g.vals[f.key]??'',g.vals,err)+(err?`<small id="dlg-error-${esc(f.key)}" role="alert">${esc(err)}</small>`:''),err?'':f.hint||'');}).join('')}${g.error&&!g.pinError?`<div class="dx-banner bad" role="alert">${dxi('warn')}<span>${esc(g.error)}</span></div>`:''}</form>`;
 const pinned=g.error&&g.pinError?`<div class="dx-banner bad dx-modal-alert" role="alert">${dxi('warn')}<span>${esc(g.error)}</span></div>`:'';
 return modal(g.title,body,`${pinned}<span class="grow"></span><button class="btn" type="button" data-a="dxDlgClose">${c.cancel}</button><button class="btn primary" type="submit" form="dx-dlg-form" ${g.busy?'disabled':''}>${esc(g.busy?(g.busyLabel||phrase('Saving…')):(g.label||c.save))}</button>`,{cls:g.wide?'wide':'',close:'dxDlgClose'});
}
