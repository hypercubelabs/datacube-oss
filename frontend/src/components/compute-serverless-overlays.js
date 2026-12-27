import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
const text=value=>typeof value==='string'||typeof value==='number'?String(value):'';
/** Items only. Root wraps Actions in role=menu/.compute-serverless-menu and page size
 * in role=menu/.compute-serverless-page-menu. overlay={kind:'actions'|'pageSize',id,size}.
 * Compatible type aliases: computeActions, computePageSize. No copy/ACL action occurs here. */
export function serverlessMenu(overlay={}){
 const kind=overlay.kind||({computeActions:'actions',computePageSize:'pageSize'}[overlay.type]);
 if(kind==='pageSize')return [10,20,50].map(value=>`<button class="compute-serverless-menu-item" type="button" role="menuitemradio" aria-checked="${Number(overlay.size)===value}" data-a="computePageSizeChoose" data-value="${value}"><span>${value} / ${phrase`page`}</span><span aria-hidden="true">${Number(overlay.size)===value?'✓':''}</span></button>`).join('');
 if(kind==='actions')return `<button class="compute-serverless-menu-item" type="button" role="menuitem" data-a="computeServerlessPermission" data-id="${esc(text(overlay.id))}">${phrase`Edit permissions`}</button><button class="compute-serverless-menu-item" type="button" role="menuitem" data-a="computeServerlessCopyId" data-id="${esc(text(overlay.id))}">${phrase`Copy compute ID`}</button>`;
 return '';
}
