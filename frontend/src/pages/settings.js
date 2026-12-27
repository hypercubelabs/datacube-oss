import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import art from '../core/settings-art.json' with {type:'json'};
import {SETTINGS_NAV,SETTINGS_SECTIONS,settingsHref,settingsAllowed,currentSection} from '../core/settings-navigation.js';
import {identityContent,IDENTITY_SECTION} from '../components/identity.js';
import {identityState} from '../actions/identity.js';
import {developerContent,DEVELOPER_SECTION} from '../components/developer.js';
import {developerState} from '../actions/developer.js';
import {linkedAccountsContent} from '../components/git-folders.js';
import {linkedState,linkedSection} from '../actions/git-folders.js';
const LINKED_SECTION='linked-accounts';
import {srState} from '../actions/settings-real.js';
import {settingsRealContent, SUBTITLES} from '../components/settings-real.js';
import {sessionInfo} from '../core/session-info.js';
import {UNAVAILABLE_TEXT} from '../core/capabilities.js';

// Settings sections with a real backend are enabled (User > Preferences; Workspace admin > Identity and access, Notifications, Advanced).
// The other sections stay in the menu, visible and disabled; a typed address shows that they are not available yet.
const glyph=name=>art.assets.find(asset=>asset.name===name)?.svg||'';
export function pageSettings(){
 const admin=sessionInfo.isAdmin(),wanted=(new URLSearchParams(location.hash.split('?')[1]||'')).get('section'),current=currentSection(wanted,admin),allowed=settingsAllowed(current,admin);
 const view=(new URLSearchParams(location.hash.split('?')[1]||'')).get('view'),heading=(current==='workspace-notifications'&&view==='destinations')||(current===DEVELOPER_SECTION&&view==='access-tokens')||(current===IDENTITY_SECTION&&['service-principals','service-principal'].includes(view))?'':`<header class="settings-heading"><h2>${esc(SETTINGS_SECTIONS.get(current))}</h2>${SUBTITLES[current]?`<p>${esc(SUBTITLES[current])}</p>`:''}</header>`;
 const nav=SETTINGS_NAV.filter(group=>!group.admin||admin).map(group=>`<li><span class="settings-nav-label">${glyph(group.admin?'settings-admin-icon':'settings-user-icon')}<span>${group.label}</span></span><ul>${group.items.map(([id,label])=>settingsAllowed(id,admin)?`<li><a href="${settingsHref(id)}"${id===current?' aria-current="page"':''}>${esc(label)}</a></li>`:`<li><span class="settings-nav-off" aria-disabled="true" title="${esc(UNAVAILABLE_TEXT)}">${esc(label)}</span></li>`).join('')}</ul></li>`).join('');
 const u=current===IDENTITY_SECTION?identityState():current===DEVELOPER_SECTION?developerState():current===LINKED_SECTION?linkedState():srState();
 const content=!allowed?`<p class="settings-unmapped">${esc(UNAVAILABLE_TEXT)}</p>`:current===IDENTITY_SECTION?identityContent(u):current===DEVELOPER_SECTION?developerContent(u):current===LINKED_SECTION?linkedSection(linkedAccountsContent):settingsRealContent(u.section===current&&(u.view||'')===(current==='workspace-notifications'?(view||''):'')?u:{...u,status:'loading',section:current,view:current==='workspace-notifications'?(view||''):''});
 return `<div class="settings-page"><aside class="settings-sidebar" id="settings-nav"><div class="settings-nav-content"><h2>${phrase`Settings`}</h2><nav aria-label="${phrase`Settings`}"><ul>${nav}</ul></nav></div></aside><div class="settings-scroll" tabindex="0" role="region" aria-label="${phrase`Settings content`}" data-keep="settings-content"><div class="settings-content">${heading}<div class="settings-sections" aria-busy="${u.status==='loading'}">${content}</div></div></div></div>`;
}
