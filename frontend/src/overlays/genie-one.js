import {spinner} from '../shell/skeletons.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import {oi} from '../components/genie-one-ui.js';
import {phrase, t} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';
import {oneChats,ONE_SHARE_MODES} from '../services/genie-one.js';
import {genieOneTopo} from '../services/genie-one-topo.js';

const modal=(title,body,{label,icon='',wide=false,id='one-dialog-title'}={})=>`<div class="modal-wrap one-modal-wrap" data-modal-root><section class="modal one-modal${wide?' wide':''}" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="${id}"><header><h2 id="${id}">${icon}${esc(title)}</h2><button class="icon-btn" data-a="closeOverlay" aria-label="${phrase`Close`}">${oi('close',18)}</button></header>${body}</section></div>`;
const err=o=>o.error?`<p class="one-form-error" role="alert">${esc(o.error)}</p>`:'';
const input=(o,name,label,{placeholder='',type='text',autocomplete='off',optional=false,inputmode=''}={})=>`<label class="one-field"><span>${label}</span><input name="${name}" type="${type}" value="${esc(o.values?.[name]??'')}" data-in="oneOverlayField" autocomplete="${autocomplete}" ${inputmode?`inputmode="${inputmode}"`:''} ${placeholder?`placeholder="${esc(placeholder)}"`:''} ${optional?'':'required'}></label>`;

// Send feedback: Help center (docsUrl /v1/session) and Ideas portal (#/ideas) disappear when their key is turned off in Settings.
function resources(){const w=sessionInfo.defaults();return (w.helpCenter===false?"":`<a class="one-resource" href="${esc(sessionInfo.docsUrl())}" target="_blank" rel="noopener noreferrer">${oi('help',18)}<span><strong>${esc(t('feedback.helpCenter'))}</strong><small>${esc(t('feedback.helpCenterHelp'))}</small></span></a>`)+(w.ideasPortal===false?"":`<a class="one-resource" href="#/ideas" data-a="closeOverlay">${oi('sparkle',18)}<span><strong>${esc(t('feedback.ideas'))}</strong><small>${esc(t('feedback.ideasHelp'))}</small></span></a>`);}
function feedback(o){
 const v=o.values||{};
 return `<div class="one-scrim" data-a="closeOverlay"></div><aside class="one-feedback" role="dialog" aria-modal="true" aria-labelledby="one-feedback-title" data-modal-root><header><h2 id="one-feedback-title">${phrase`Send feedback to Datacube`}</h2><button class="icon-btn" data-a="closeOverlay" aria-label="${phrase`Close`}">${oi('close',18)}</button></header><form data-submit="oneFeedbackSubmit"><label class="one-field"><span>${phrase`Feedback`}</span><small>${phrase`Do not include sensitive information.`}</small><textarea name="text" data-in="oneFeedbackText" rows="4" maxlength="10000" placeholder="${phrase`Type your feedback or attach a screenshot here`}" aria-label="${phrase`Feedback`}">${esc(v.text||'')}</textarea></label>${v.screenshot?`<div class="one-shot"><img src="${esc(v.screenshot)}" alt="${phrase`Screenshot to send with the feedback`}"><button type="button" class="icon-btn" data-a="oneFeedbackRemoveShot" aria-label="${phrase`Remove screenshot`}">${oi('close',16)}</button></div>`:`<button type="button" class="one-pill" data-a="oneFeedbackCapture" ${o.capturing||o.sending?'disabled aria-disabled="true"':''} ${o.capturing?'aria-busy="true"':''}>${oi('image')}${phrase`Capture a screenshot`}</button>`}<p class="one-fine">${phrase`Including a screenshot will help us understand your issue better.`}</p><label class="one-check"><input type="checkbox" name="contact" data-in="oneFeedbackContact" ${v.contact?'checked':''}> ${phrase`Datacube may contact me about this feedback`}</label><p class="one-fine">${phrase`We will use the information you provide to us to improve our services.`}</p><div data-feedback-error>${err(o)}</div><div class="one-actions-row"><button type="button" class="one-pill" data-a="closeOverlay">${phrase`Cancel`}</button><button class="one-pill primary" data-feedback-send ${o.sending||!String(v.text||'').trim()?'disabled':''} ${o.sending?'aria-busy="true"':''}>${phrase`Send`}</button></div></form><h3>${phrase`More resources`}</h3><button class="one-resource" data-a="genie">${ic('Tess Code')}<span><strong>Tess Code</strong><small>${phrase`Get help with your questions`}</small></span></button>${resources()}</aside>`;
}
function rename(o){return modal(phrase('Rename chat'),`<form data-submit="oneRenameSubmit"><label class="one-field"><span class="sr-only">${phrase`Name`}</span><input name="title" data-in="oneOverlayField" value="${esc(o.values?.title||'')}" maxlength="80" aria-label="${phrase`Chat name`}" required></label>${err(o)}<footer><button type="button" class="one-pill" data-a="closeOverlay">${phrase`Cancel`}</button><button class="one-pill primary">${phrase`Save name`}</button></footer></form>`);}
function remove(o){return modal(phrase('Delete conversation'),`<form data-submit="oneDeleteSubmit"><p>${phrase`Are you sure you want to delete this conversation?`}</p>${err(o)}<footer><button type="button" class="one-pill" data-a="closeOverlay">${phrase`Cancel`}</button><button class="one-pill danger">${phrase`Delete`}</button></footer></form>`,{icon:`<span class="one-danger-icon">${oi('alert',20)}</span>`});}
function share(o){
 const copy={'Only me':['lock',phrase('Only you can access this conversation.')],'Anyone in this account':['briefcase',phrase('Anyone in this account with the link can access this conversation.')]};
 return modal(phrase('Share chat'),`<p>${phrase`Any message sent in this conversation will be visible to recipients, including future messages.`}</p><div class="one-share-modes" role="radiogroup" aria-label="${phrase`Who can open this conversation`}">${ONE_SHARE_MODES.map(mode=>`<button type="button" role="radio" aria-checked="${o.mode===mode}" class="one-share-mode${o.mode===mode?' on':''}" data-a="oneShareMode" data-value="${mode}">${oi(copy[mode][0],18)}<span class="one-share-text"><strong>${mode}</strong><small>${copy[mode][1]}</small></span>${o.mode===mode?`<span class="one-check-mark">${oi('check',16)}</span>`:''}</button>`).join('')}</div>${err(o)}`);
}
function compute(o){
 const pools=genieOneTopo.pools(),status=genieOneTopo.poolsStatus();
 const note=status==='loading'?phrase('Loading your compute...'):status==='error'?phrase('Your compute could not be loaded.'):phrase('Tess runs queries on the compute the server chooses. Picking one for a conversation is not available yet.');
 return modal(phrase('Select compute'),`<form><p>${phrase`Choose how Tess runs queries. Auto is recommended for most users and automatically chooses the best available compute.`}</p><label class="one-field"><span class="sr-only">${phrase`Compute`}</span><select name="compute" aria-label="${phrase`Compute`}" disabled aria-disabled="true"><option value="Auto" selected>${phrase`Auto`}</option>${pools.map(pool=>`<option disabled>${esc(pool.name)}${pool.status?` (${esc(pool.status)})`:''}</option>`).join('')}</select></label><p class="one-mcp-note">${esc(note)}</p><footer><button type="button" class="one-pill primary" data-a="closeOverlay">${phrase`Close`}</button></footer></form>`);
}
function install(){
 return modal(phrase('Tess on mobile'),`<p>${phrase`The Tess mobile app is not available yet.`}</p><footer><button class="one-pill primary" data-a="closeOverlay">${phrase`Close`}</button></footer>`);
}
export function oneOverlay(o){
 if(o.type==='oneFeedback')return feedback(o);
 if(o.type==='oneRename')return rename(o);
 if(o.type==='oneDelete')return remove(o);
 if(o.type==='oneShare')return share(o);
 if(o.type==='oneCompute')return compute(o);
 if(o.type==='oneInstall')return install();
 return '';
}
