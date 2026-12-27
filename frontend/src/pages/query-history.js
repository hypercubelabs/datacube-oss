import {queryHistoryView} from '../components/query-history.js';
import {historyState,meLabel} from '../actions/query-history.js';
import {historySources} from '../services/query-history.js';
import {renderHistoryDetails} from '../components/query-history-details.js';
import {phrase, formatDate} from '../core/i18n.js';
// As in the reference: "11/01/2026, 09:58:25 AM" in English (month, day and year with two digits, hour with seconds); follows the language of the interface.
const DATE={year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'};
const dates=v=>v?formatDate(v,DATE):'—';
export function pageQueryHistory(){const u=historyState(),rangeLabel=u.range==='custom'?phrase('Custom date range'):({'1':phrase('Last hour'),'8':phrase('Last 8 hours'),'24':phrase('Last 24 hours'),'168':phrase('Last 7 days'),'336':phrase('Last 14 days'),'720':phrase('Last 30 days')})[u.range],sources=historySources();return queryHistoryView({ui:{...u,rangeLabel,userLabel:u.user==='me'?meLabel():'',sourceLabel:u.sources.map(v=>sources.find(([x])=>x===v)?.[1]||v).join(', '),computeLabel:u.computeIds.map(id=>u.computes.find(x=>x.id===id)?.name||id).join(', ')},data:{rows:u.rows.map(r=>({...r,formatted:u.formatted[r.id]||r.statementText,startedAt:dates(r.startedAt),endedAt:dates(r.endedAt),executionTime:r.executionTime==null?'—':r.executionTime+' ms',durationMs:r.duration,queueMs:r.queueDuration,duration:r.duration==null?'—':r.duration<1000?Math.round(r.duration)+' ms':(r.duration/1000).toFixed(2)+' s'})),more:!!u.nextCursor,moreStatus:u.moreStatus,moreError:u.moreError,status:u.loadStatus,error:u.error}})+((u.selectedId||u.detailImported)?renderHistoryDetails(u):'');}
