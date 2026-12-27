import {phrase} from '../core/i18n.js';
import {S} from '../core/store.js';
import {WP} from './warehouse-permissions.js';
import {computeState,loadCompute} from './compute.js';
import {render} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {serverlessMenu} from '../components/compute-serverless-overlays.js';
export function closeServerlessOverlay(options={}){const opener=closeOverlay();const u=computeState();u.openActions=null;u.page.open=false;render();if(options.restoreFocus!==false)focus(opener);}
export function serverlessOverlay(o){if(!['computeActions','computePageSize'].includes(o.type))return '';return '<div class="popover '+(o.type==='computePageSize'?'compute-serverless-page-menu':'compute-serverless-menu')+'" data-pop-root role="menu" tabindex="-1">'+serverlessMenu({...o,kind:o.type==='computePageSize'?'pageSize':'actions',size:computeState().page.size})+'</div>';}
function openMenu(type,el){if(S.ui.overlay?.type===type&&S.ui.overlay.id===el.dataset.id)return closeServerlessOverlay();openOverlay(type,el);S.ui.overlay.id=el.dataset.id;computeState().openActions=type==='computeActions'?el.dataset.id:null;computeState().page.open=type==='computePageSize';render();}
export const CSP={
 computeActions(el){openMenu('computeActions',el);},
 computePageSize(el){openMenu('computePageSize',el);},
 computePageSizeChoose(el){const size=Number(el.dataset.value);if(![10,20,50].includes(size))return;const u=computeState();u.page.size=size;u.page.index=1;closeOverlay();return loadCompute();},
 // Edit permissions of a Serverless row: the same "Manage permissions" dialog and permission service as the SQL warehouse (GET/PUT /v1/permissions/compute_pool/{id}).
 async computeServerlessPermission(){const id=S.ui.overlay?.id;if(!id)return;const opener=S.ui.overlay.opener;closeOverlay();computeState().openActions=null;computeState().page.open=false;render();const name=computeState().data.serverless.find(r=>r.id===id)?.name||id;await WP.computeWarehousePermissions({dataset:{id,serverless:'1',name}});if(S.ui.overlay?.type==='warehousePermissions')S.ui.overlay.opener=opener;},
 async computeServerlessCopyId(){const id=S.ui.overlay?.id;if(!id)return;await navigator.clipboard.writeText(id);closeServerlessOverlay();toast(phrase('Compute ID copied'));},
};
// R4C: the Serverless permissions local dialog (fixed subject "Local user", saved only in the browser); Edit permissions uses the
// server dialogue (GET/PUT /v1/permissions/compute_pool/{id}). CSPI and CSPS are empty for actions.js not to change in this round.
export const CSPI={};
export const CSPS={};
