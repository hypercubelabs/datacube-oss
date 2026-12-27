import {phrase} from '../core/i18n.js';
import {RECENT_TYPES,SUPPORTED_TYPES} from '../services/activity-api.js';
import {recentsState} from '../core/recents-state.js';
import {resourceTypeOption} from '../components/resource-type-options.js';
export function recentsOverlay(o){const u=recentsState();
 if(o.type==='recentsTypes')return `<div class="popover resource-type-menu recents-type-menu recents-filter-menu" id="recents-type-options" role="listbox" aria-label="${phrase`Asset type options`}" aria-multiselectable="true" data-pop-root>${RECENT_TYPES.map(([label,type])=>{const html=resourceTypeOption(label,type,u.types.includes(type),'recentsType').replace('role="menuitemcheckbox"','role="option"').replace('aria-checked=','aria-selected=');return SUPPORTED_TYPES.includes(type)?html:html.replace('<button ',`<button disabled aria-disabled="true" title="${phrase`Not available in this installation yet`}" `);}).join('')}</div>`;
 if(o.type==='recentsPeriod')return `<div class="popover recents-filter-menu" id="recents-period-options" role="listbox" aria-label="${phrase`Last viewed options`}" data-pop-root>${[[phrase('Anytime'),''],[phrase('Within 24 hours'),'1'],[phrase('Within 7 days'),'7']].map(([label,value])=>`<button class="menu-item" role="option" aria-selected="${u.period===value}" data-a="recentsPeriod" data-value="${value}"><span class="checkmark" aria-hidden="true">${u.period===value?'✓':''}</span><span>${label}</span></button>`).join('')}</div>`;
 return null;
}
