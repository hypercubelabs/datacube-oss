import {esc} from '../core/utils.js';
import {sessionInfo} from '../core/session-info.js';
import {phrase, t} from '../core/i18n.js';
import {accountDemoText as acc} from '../components/account-demo-strings.js';
const modal=(title,body,footer='')=>`<div class="modal-wrap profile-local-wrap" data-modal-root><section class="modal profile-local-modal" role="dialog" aria-modal="true" aria-labelledby="profile-local-title"><header><h2 id="profile-local-title">${title}</h2><button class="icon-btn" data-a="profileLocalClose" aria-label="${phrase`Close`}">×</button></header>${body}<footer><button class="btn" data-a="profileLocalClose">${phrase`Close`}</button>${footer}</footer></section></div>`;
// SHL-12: workspace previews = account features with pre-date phase (GET /v1/account/features, ACC-06). The turn-on and off is Account admin in Account Console.
const TITLES={personal_compute:['personalCompute','personalComputeHelp'],web_terminal:['webTerminal','webTerminalHelp'],predictive_optimization:['predictive','predictiveHelp'],volume_download:['download','downloadHelp'],tess:['tess','tessHelp']};
const PHASE={public_preview:'publicPreview',beta:'beta'};
function previewsModal(p){
 const items=(p?.items||[]).filter(x=>PHASE[x.phase]&&TITLES[x.key]);
 const state=x=>!x.available?(x.reason||t('shell.previewsUnavailable')):x.enabled?t('shell.previewsOn'):t('shell.previewsOff');
 const body=p?.status==='error'?`<p class="form-error" role="alert">${esc(t('shell.previewsFailed'))}</p>`:!p||p.status==='loading'?`<p>${esc(t('shell.previewsLoading'))}</p>`:items.length?`<ul class="profile-local-previews">${items.map(x=>`<li><strong>${esc(acc[TITLES[x.key][0]]||x.key)}</strong> <span class="chip">${esc(acc[PHASE[x.phase]])}</span><br><small>${esc(acc[TITLES[x.key][1]]||'')}</small><br><small data-preview-state="${esc(x.key)}">${esc(state(x))}</small></li>`).join('')}</ul>`:`<p>${esc(t('shell.previewsEmpty'))}</p>`;
 return modal(esc(t('shell.previews')),`<p>${esc(t('shell.previewsHelp'))}</p>${body}`,`<a class="btn primary" href="#/home?account=previews" data-a="profileLocalClose">${esc(t('shell.previewsManage'))}</a>`);
}
export function profileLocalOverlay(o){
 if(!o?.type?.startsWith('profileLocal'))return '';
 if(o.type==='profileLocalInfo')return modal(phrase('Workspace information'),`<dl class="profile-local-details"><dt>Workspace</dt><dd>workspace</dd><dt>${phrase`User`}</dt><dd>`+esc(sessionInfo.get().email)+`</dd><dt>${phrase`OpenSharing ID`}</dt><dd>${phrase`Not available yet.`}</dd></dl>`);
 if(o.type==='profileLocalAccount')return modal(phrase('Manage account'),`<p>${phrase`Account management is not available yet.`}</p>`,`<button class="btn primary" data-a="profileLocalSettings">${phrase`Open Settings`}</button>`);
 if(o.type==='profileLocalPreviews')return previewsModal(o.previews);
 if(o.type==='profileLocalLogout'){const error=o.error?`<p class="form-error" role="alert">${esc(o.error)}</p>`:'';return modal(phrase('End local preview session'),`<form data-submit="profileLocalConfirmLogout"><p>${phrase`This ends only the local preview session on this device. Your local data is preserved. It does not sign you out of a real account.`}</p>${error}<button class="btn primary" type="submit">${phrase`End local session`}</button></form>`);}
 return '';
}
