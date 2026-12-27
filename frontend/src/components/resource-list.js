import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {ic} from '../core/icons.js';
import {resourceIcon} from './resource-icon.js';
// Home: Good / Bad suggestion record the answer on the server (POST /v1/feedback); the pressed button is the answer given in this session.
// An item without a visit (viewed === null, e.g. a Datacube AI Gateway service) has on "You viewed" text.
export function resourceList(items,{feedback=false}={}){const answers=S.ui.homeFeedback||{};return `<ul class="resource-list">${items.map(item=>`<li><a class="resource-link" href="${esc(item.href)}" data-a="openHomeResource" data-id="${esc(item.id)}"><span class="resource-main"><span class="resource-icon">${resourceIcon(item,'list')}</span><span class="resource-info"><strong>${esc(item.name)}</strong><span>${esc(item.folder??phrase('Home'))}</span></span></span>${item.viewed===null?'<span class="resource-viewed"></span>':`<span class="resource-viewed">${phrase`You viewed`} • ${esc(item.viewed||phrase('just now'))}</span>`}<span class="resource-type">${esc(phrase(item.type))}</span></a>${feedback?`<span class="resource-feedback">${['Good','Bad'].map(kind=>`<button class="icon-btn" data-a="feedback" data-id="${esc(item.id)}" data-value="${kind}" aria-label="${phrase`${kind} suggestion`}" aria-pressed="${answers[item.id]===kind}">${ic(`${kind} suggestion`)}</button>`).join('')}</span>`:''}</li>`).join('')}</ul>`;}
