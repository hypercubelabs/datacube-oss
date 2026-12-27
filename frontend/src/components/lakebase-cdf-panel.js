// Datacube Database CDF tab (DAT-248, CMP-05): pure renderer of S.ui.lakebase.cdf; actions/lakebase-cdf.js owns the state and the timer.
import {esc} from '../core/utils.js';
import {t,formatDate,formatNumber} from '../core/i18n.js';
import {li,spinner} from './lakebase-ui.js';

const when=iso=>iso?formatDate(iso,{dateStyle:'medium',timeStyle:'short'}):'-';
const dash=value=>value?esc(value):'-';
const stateKind={STREAMING:'on',Streaming:'on',FAILED:'bad',Failed:'bad',DISABLED:'off',Skipped:'off',Stopped:'off'};
const pill=(state,key)=>`<span class="lb-status ${stateKind[state]||'wait'}" data-cdf-state="${esc(state)}"><i></i>${esc(t(key+state))}</span>`;

function tableRows(feed,entry){
 const stopped=feed.state==='DISABLED';
 if(!entry||entry.status==='loading')return `<tr><td colspan="6" class="lb-muted">${esc(t('lakebase.cdf.loadingTables'))}</td></tr>`;
 if(!entry.items.length)return `<tr><td colspan="6" class="lb-muted">${esc(t('lakebase.cdf.noTables'))}</td></tr>`;
 return entry.items.map(x=>{
  const skipped=x.state==='Skipped';
  const text=skipped?(x.message||t('lakebase.cdf.replicaNeeded')):x.message;
  const note=text?`<div class="${x.state==='Failed'?'lb-error-text':'lb-muted'}">${esc(text)}</div>`:'';
  const shown=stopped&&x.state!=='Failed'&&x.state!=='Skipped'?'Stopped':x.state;
  return `<tr data-cdf-table="${esc(x.sourceTable)}"><td><code>${esc(x.sourceTable)}</code></td><td>${x.targetName?`<code>${esc(x.targetName)}</code>`:'-'}</td><td>${pill(shown,'lakebase.cdf.table.')}${note}</td><td>${esc(formatNumber(Number(x.rowCount||0)))}</td><td class="lb-nowrap">${dash(x.lsn)}</td><td class="lb-nowrap">${esc(when(x.updatedAt))}</td></tr>`;
 }).join('');
}
function feedCard(cdf,feed,manage){
 const entry=cdf.tables[feed.id];
 const off=feed.state==='DISABLED';
 const action=manage&&!off?`<button class="lb-btn small" type="button" data-a="lbCdfDisableAsk" data-id="${esc(feed.id)}">${esc(t('lakebase.cdf.disable'))}</button>`:'';
 const meta=[['lakebase.cdf.committedLsn',dash(feed.committedLsn)],['lakebase.cdf.lastUpdate',esc(when(feed.lastUpdate))],['lakebase.cdf.target',`<code>${esc(feed.target.catalog)}.${esc(feed.target.schema)}</code>`]];
 return `<section class="lb-card lb-cdf-feed" data-cdf="${esc(feed.id)}" aria-label="${esc(feed.source.schema)}"><div class="lb-card-head"><h3><code>${esc(feed.source.schema)}</code> ${esc(t('lakebase.cdf.to'))} <code>${esc(feed.target.catalog)}.${esc(feed.target.schema)}</code></h3><div class="lb-cdf-actions">${pill(feed.state,'lakebase.cdf.state.')}${action}</div></div>`
  +`<dl class="lb-cdf-meta">${meta.map(([k,v])=>`<div><dt>${esc(t(k))}</dt><dd>${v}</dd></div>`).join('')}</dl>`
  +(feed.state==='FAILED'?`<p class="lb-error-text" role="alert">${esc(feed.message||t('lakebase.cdf.failed'))}</p>`:feed.message?`<p class="lb-muted">${esc(feed.message)}</p>`:'')
  +(entry?.error?`<p class="lb-error-text" role="alert">${esc(entry.error)}</p>`:'')
  +`<div class="lb-table-wrap"><table class="lb-table compact"><thead><tr><th>${esc(t('lakebase.cdf.col.source'))}</th><th>${esc(t('lakebase.cdf.col.destination'))}</th><th>${esc(t('lakebase.cdf.col.state'))}</th><th>${esc(t('lakebase.cdf.col.rows'))}</th><th>${esc(t('lakebase.cdf.col.lsn'))}</th><th>${esc(t('lakebase.cdf.col.updated'))}</th></tr></thead><tbody>${tableRows(feed,entry)}</tbody></table></div></section>`;
}
/** The tab body. Without Can manage (or after a 403) it is read-only: the list stays, Start and Disable go away. */
export function cdfPanel(cdf,project){
 const manage=Boolean(project.access.canManage)&&!cdf?.forbidden;
 const start=manage?`<button class="lb-btn primary" type="button" data-a="lbCdfStart" data-focus="lb-cdf-start">${li('plus',16)}<span>${esc(t('lakebase.cdf.start'))}</span></button>`:'';
 const head=`<div class="lb-card-head"><div><h3>${esc(t('lakebase.cdf.title'))}</h3><p class="lb-muted">${esc(t('lakebase.cdf.lead'))}</p></div>${start}</div>`;
 const readOnly=manage?'':`<p class="lb-note" role="status">${li('warning',16)}<span>${esc(t('lakebase.cdf.readOnly'))}</span></p>`;
 if(!cdf||cdf.status==='loading')return `<section class="lb-cdf">${head}${spinner(t('lakebase.working'))}</section>`;
 const err=cdf.error?`<p class="lb-error-text" role="alert">${esc(cdf.error)} <button class="lb-btn small" type="button" data-a="lbCdfReload">${esc(t('lakebase.retry'))}</button></p>`:'';
 if(cdf.status==='error')return `<section class="lb-cdf">${head}${err}</section>`;
 const off=cdf.items.filter(f=>f.state==='DISABLED'),active=cdf.items.filter(f=>f.state!=='DISABLED');
 const shown=cdf.showDisabled?cdf.items:active;
 const toggle=off.length?`<button class="lb-btn small lb-cdf-toggle" type="button" data-a="lbCdfShowDisabled" aria-pressed="${cdf.showDisabled?'true':'false'}">${esc(t(cdf.showDisabled?'lakebase.cdf.hideDisabled':'lakebase.cdf.showDisabled',{count:off.length}))}</button>`:'';
 const body=shown.length?shown.map(f=>feedCard(cdf,f,manage)).join('')+toggle:`<div class="lb-tab-empty"><p>${esc(t('lakebase.cdf.empty'))}</p><small>${esc(t('lakebase.cdf.emptyHint'))}</small></div>${toggle}`;
 return `<section class="lb-cdf">${head}${readOnly}${err}${body}</section>`;
}
