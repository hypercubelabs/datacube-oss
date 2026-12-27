import {phrase} from '../core/i18n.js';
import {computeView} from '../components/compute.js';
import {computeState} from '../actions/compute.js';
import icons from '../core/compute-icons.json';
import {S} from '../core/store.js';
import {warehouseState} from '../actions/compute-warehouses.js';
import {computeWarehousesView} from '../components/compute-warehouses.js';
import {computeWarehouseDetail} from '../components/compute-warehouse-detail.js';
import {computeWarehouses} from '../services/compute-warehouses.js';
import {computeAuxiliary,AI_SEARCH_HEADER} from '../components/compute-auxiliary.js';
import {skeleton} from '../shell/skeletons.js';
import {esc} from '../core/utils.js';
const TIP=/<button([^>]*?data-a="(?:computeWarehouseEdit|computeWarehouseStart|computeWarehouseAction)"[^>]*)>/g;
const tip=html=>html.replace(TIP,(m,attrs)=>/ disabled/.test(attrs)&&!/ title=/.test(attrs)?`<button${attrs} title="${phrase`Not available in this installation yet`}">`:m);
export const pageCompute=()=>tip(pageComputeOriginal());
function pageComputeOriginal(){const u=computeState();if(u.tab==='sql-warehouses'){const w=warehouseState();if(S.ui.params.warehouse){if(w.status==='loading')return '<section class="compute-page">'+skeleton(phrase('Loading SQL warehouse'))+'</section>';if(w.status==='error')return '<section class="compute-page"><p role="alert">'+esc(w.error)+`</p><button class="btn" data-a="computeWarehouseRetry">${phrase`Try again`}</button></section>`;if(!w.warehouse)return `<section class="compute-page"><h1>${phrase`SQL warehouse not found`}</h1><a href="#/compute?tab=sql-warehouses">SQL Warehouses</a></section>`;return computeWarehouseDetail({warehouse:w.warehouse,ui:{...w,actionsOpen:S.ui.overlay?.type==='computeWarehouseActions',tab:w.tab==='connection-details'?'connection':w.tab,connection:w.tab==='connection-details'&&w.conn?.id===w.warehouse.id?w.conn:null}});}return computeView({state:w.status,ui:{...u,icons},panel:computeWarehousesView({items:w.items,ui:{...w,actionsOpen:S.ui.overlay?.type==='computeWarehouseActions'}}),header:{title:'Compute - SQL warehouses',description:phrase('A warehouse runs your SQL queries.'),learnMore:'https://datacube.hypercubelabs.xyz/docs/features/compute/'}});}if(u.tab==='ai-search')return computeView({state:u.status,ui:{...u,icons},header:AI_SEARCH_HEADER,panel:computeAuxiliary({status:u.status,items:u.data.endpoints||[],ui:{...u.aux,truncated:u.data.truncated===true,filtered:!!(u.aux.query||u.aux.owned||u.aux.emptyOnly||u.aux.types.length)}})});return computeView({state:u.status,ui:{...u,icons},data:u.data});}
