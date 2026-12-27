import {t as tr} from '../core/i18n.js';
import {objectBatchPanel} from './ingestion-object-storage.js';
import {esc} from '../core/utils.js';
import {CONNECTOR_LIFECYCLE as t} from '../core/ingestion-lifecycle-strings.js';
import {resourceMenuButton} from './resource-lifecycle-menu.js';
import {head,empty,kv,badge} from '../pages/dx-kit.js';
import {skeleton} from '../shell/skeletons.js';
const path=c=>c.destination?`${c.destination.catalog}.${c.destination.schema}.${c.destination.table}`:'—';
const href=id=>'#/data-ingestion?connectors=true&id='+encodeURIComponent(id);
export function liveConnectorsPage(m, batchState){
 const controls=`<button class="btn" data-a="ingestionManagedRefresh">${t.refresh}</button><button class="btn" data-a="ingestionManagedArchived">${m.archived?t.showActive:t.showArchived}</button>`;
 const top=`<div class="dx-page"><a class="dx-back" href="#/data-ingestion">← ${t.back}</a>${head(m.detail?.name||t.title,{actions:controls})}`;
 if(m.status==='loading')return top+skeleton(t.loading)+'</div>';
 if(m.error)return top+`<p class="dx-bad" role="alert">${esc(m.error)}</p></div>`;
 const c=m.detail;
 const upload=m.start&&c?.file&&!c.archived?`<div><label>${esc(tr('ingestion.startFile'))} <input type="file" data-in="ingestionStartFile" ${m.busy?'disabled':''}></label>${m.startError?`<p role="alert">${esc(m.startError)}</p>`:''}${m.startReceipt?`<p role="status">${esc(tr('ingestion.startState',{state:m.startReceipt.state}))}</p>`:''}</div>`:'';
 const batch=batchState?.os?.batch,batchError=m.batchId&&batchState?.os?.error;
 if(c)return top+upload+(batchError?`<p role="alert">${esc(batchError)}</p>`:'')+(m.batchId&&batch?.ref.id===m.batchId&&batch.connector.id===c.ref.id?objectBatchPanel(batchState):'')+kv([[t.name,esc(c.name||c.ref.id)],[t.destination,esc(path(c))],[t.state,badge(c.archived?t.archived:t.active,'gray')],[t.revision,esc(c.ref.version)],[t.file,esc(c.file?.format||'—')],[t.columns,esc(c.file?.columns?.map(v=>v.column.name).join(', ')||'—')]])+(c.canArchive?`<button class="btn" data-a="ingestionConnectorLifecycle" data-id="${esc(c.ref.id)}" ${m.busy?'disabled':''}>${c.archived?t.restore:t.delete}</button>`:'')+'</div>';
 return top+(m.items.length?`<div class="dx-table" style="--cols:minmax(180px,1.5fr) minmax(220px,2fr) 100px 70px 48px"><div class="dx-tr h"><span>${t.name}</span><span>${t.destination}</span><span>${t.state}</span><span>${t.revision}</span><span></span></div>${m.items.map(c=>`<div class="dx-tr"><a href="${href(c.ref.id)}">${esc(c.name||c.ref.id)}</a><span>${esc(path(c))}</span><span>${c.archived?t.archived:t.active}</span><span>${esc(c.ref.version)}</span><span>${c.canArchive?resourceMenuButton({action:'ingestionConnectorMenu',id:c.ref.id,name:c.name||c.ref.id,disabled:!!m.busy}):''}</span></div>`).join('')}</div>`:empty(t.title,t.empty))+(m.next?`<button class="btn" data-a="ingestionManagedMore">${t.more}</button>`:'')+'</div>';
}
