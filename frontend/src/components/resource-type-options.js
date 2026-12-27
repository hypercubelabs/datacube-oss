import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {resourceTypeIcon} from './resource-type-icon.js';
export function resourceTypeOption(label,type,checked,action='workspaceType'){return `<button class="menu-item resource-type-option" role="menuitemcheckbox" aria-checked="${checked}" data-a="${action}" data-value="${esc(type)}"><span class="type-checkbox" aria-hidden="true">${checked?'✓':''}</span>${resourceTypeIcon(type,'menu')}<span>${esc(phrase(label))}</span></button>`;}
