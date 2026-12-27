import {esc} from '../core/utils.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
export const resourceMenuButton=({action,id,name,disabled=false})=>`<button type="button" class="icon-btn" data-a="${esc(action)}" data-id="${esc(id)}" data-name="${esc(name)}" data-focus="lifecycle-${esc(action)}-${esc(id)}" aria-label="${esc(lt.actionsFor(name))}" aria-haspopup="menu" ${disabled?'disabled':''}>⋯</button>`;
export const resourceLifecycleMenu=o=>`<div class="popover" role="menu" aria-label="${lt.actions}" data-pop-root tabindex="-1"><button type="button" role="menuitem" class="menu-item ${o.label===lt.delete?'danger':''}" data-a="resourceLifecycleAction">${esc(o.label)}</button></div>`;
