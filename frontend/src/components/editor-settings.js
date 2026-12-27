import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {EDITOR_SETTINGS_SECTIONS,editorSettingsDefaults} from '../core/editor-settings-schema.js';

function fieldControl(field,values){
 const value=Object.hasOwn(values,field.key)?values[field.key]:field.defaultValue;
 if(field.type==='boolean')return `<button class="editor-settings-switch" type="button" role="switch" aria-label="${esc(field.label)}" aria-checked="${value===true}" data-a="editorSettingToggle" data-key="${esc(field.key)}" data-focus="editor-setting-${esc(field.key)}"><span aria-hidden="true"></span><b>${value?phrase('On'):phrase('Off')}</b></button>`;
 if(field.type==='number')return `<input class="editor-settings-number" type="number" data-in="editorSettingNumber" data-blur="editorSettingNumber" data-key="${esc(field.key)}" data-focus="editor-setting-${esc(field.key)}" value="${esc(value)}" min="${field.min}" max="${field.max}" aria-label="${esc(field.label)}">`;
 return `<select class="editor-settings-select" data-in="editorSettingSelect" data-key="${esc(field.key)}" data-focus="editor-setting-${esc(field.key)}" aria-label="${esc(field.label)}">${field.options.map(option=>`<option value="${esc(option)}"${option===value?' selected':''}>${esc(phrase(option))}</option>`).join('')}</select>`;
}
function row(field,values){return `${field.heading?`<h4 class="editor-settings-subheading">${esc(field.heading)}</h4>`:''}<div class="editor-settings-row"><div class="editor-settings-copy"><strong>${esc(field.label)}</strong>${field.feedback?`<span class="editor-settings-feedback">${phrase`Send feedback`}</span>`:''}${field.description?`<p>${esc(field.description)}</p>`:''}</div>${fieldControl(field,values)}</div>`;}

export function editorSettingsContent({section='general',values={},error=null}={}){
 const selected=EDITOR_SETTINGS_SECTIONS.some(item=>item.id===section)?section:'general';
 const active=EDITOR_SETTINGS_SECTIONS.find(item=>item.id===selected);
 const merged={...editorSettingsDefaults(),...(values&&typeof values==='object'?values:{})};
 return `<div class="modal-wrap editor-settings-modal-wrap" data-modal-root><section class="editor-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="editor-settings-title"><header><h2 id="editor-settings-title">${phrase`Editor settings`}</h2><button class="editor-settings-close" type="button" data-a="closeOverlay" aria-label="${phrase`Close editor settings`}">×</button></header><div class="editor-settings-body"><nav class="editor-settings-nav" aria-label="${phrase`Editor settings sections`}">${EDITOR_SETTINGS_SECTIONS.map(item=>`<button type="button" data-a="editorSettingsSection" data-value="${item.id}"${item.id===selected?' aria-current="page"':''}>${esc(item.label)}</button>`).join('')}</nav><div class="editor-settings-panel" data-keep="editor-settings-panel"><h3>${esc(active.label)}</h3>${error?`<p class="editor-settings-error" role="alert">${esc(error)}</p>`:''}<div class="editor-settings-fields">${active.fields.map(field=>row(field,merged)).join('')}</div></div></div></section></div>`;
}
