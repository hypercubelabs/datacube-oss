// Partner Connect dialog (DAT-248, CON-16): pure renderer; src/actions/marketplace.js owns the data. Like the reference tile: pick the catalog,
// the schema and the SQL warehouse, see the privileges the partner gets, connect, copy the token (shown once, never kept in the page state after
// the dialog closes) and open "Connect to <partner>" with public parameters only.
import {esc} from '../core/utils.js';
import {intlLocale,t} from '../core/i18n.js';
import {DEFAULT_TOKEN_DAYS, partnerKey, safeConnectUrl} from '../services/partner-connect-api.js';

const option=(value,label,selected)=>`<option value="${esc(value)}"${value===selected?' selected':''}>${esc(label)}</option>`;
const row=(label,value)=>`<div class="partner-row"><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
const code=value=>`<code class="partner-code">${esc(value)}</code>`;
const date=value=>{const d=new Date(value);return Number.isFinite(d.getTime())?d.toLocaleDateString(intlLocale()):'';};

function endpointRows(connection){
 const e=connection?.endpoint;
 if(!e)return row(t('partner.endpoint'),`<span class="identity-muted">${esc(t('partner.noEndpoint'))}</span>`);
 return row(t('partner.endpoint'),code(e.serverHostname+':'+e.port))+row(t('partner.httpPath'),code(e.httpPath))+row(t('partner.jdbc'),code(e.jdbcUrl))+row(t('partner.zerobus'),code(e.zerobusPath));
}
function summary(item,connection){
 return `<dl class="partner-summary">${row(t('partner.servicePrincipal'),code(connection.servicePrincipal.name))}${row(t('partner.catalog'),code(connection.catalog))}${row(t('partner.schema'),code(connection.schema))}${row(t('partner.warehouse'),connection.computePool?code(connection.computePool):`<span class="identity-muted">${esc(t('partner.noWarehouse'))}</span>`)}${row(t('partner.privilegesOf',{name:connection.servicePrincipal.name}),esc(connection.privileges.join(', ')))}${endpointRows(connection)}${row(t('partner.token'),esc(t('partner.expires',{date:date(connection.tokenExpiresAt)})))}</dl>`;
}
const siteButton=(item,connection)=>{const url=safeConnectUrl(connection?.connectUrl);return url?`<a class="btn primary" href="${esc(url)}" target="_blank" rel="noopener noreferrer" data-a="marketplacePartnerSite">${esc(t('partner.connectTo',{name:item.name}))}</a>`:'';};

function form(p){
 const {item,draft={},catalogs=[],schemas=[],pools=[]}=p,busy=p.status==='saving',dis=busy?' disabled':'';
 const key=partnerKey(item);
 return `<form data-submit="marketplacePartnerConnect"><p class="ingestion-help">${esc(t('partner.intro',{name:item.name,principal:key+'_USER'}))}</p>
  <label class="form-field">${esc(t('partner.catalog'))}<select name="catalog" data-in="marketplacePartnerCatalog"${dis}>${catalogs.map(c=>option(c.name,c.name,draft.catalog)).join('')}</select></label>
  <label class="form-field">${esc(t('partner.schema'))}<select name="schema" data-in="marketplacePartnerField"${dis}>${schemas.map(s=>option(s.name,s.name,draft.schema)).join('')}</select></label>
  <label class="form-field">${esc(t('partner.warehouse'))}<select name="computePool" data-in="marketplacePartnerField"${dis}>${option('',t('partner.createWarehouse',{name:key+'_ENDPOINT'}),draft.computePool||'')}${pools.map(w=>option(w.id,w.name||w.id,draft.computePool)).join('')}</select></label>
  <label class="form-field">${esc(t('partner.lifetime'))}<input name="tokenLifetimeDays" type="number" min="1" max="366" inputmode="numeric" data-in="marketplacePartnerField" value="${esc(String(draft.tokenLifetimeDays??DEFAULT_TOKEN_DAYS))}"${dis}></label>
  <p class="identity-muted">${esc(t('partner.privilegesOf',{name:key+'_USER'}))}: ${esc((item.privileges||[]).join(', '))}</p>
  ${p.error?`<p role="alert" class="ingestion-error">${esc(p.error)}</p>`:''}
  <footer><button type="button" class="btn" data-a="marketplacePartnerClose"${dis}>${esc(t('partner.cancel'))}</button><button type="submit" class="btn primary"${dis||(draft.catalog&&draft.schema?'':' disabled')}>${esc(busy?t('partner.connecting'):t('partner.connect'))}</button></footer></form>`;
}
function result(p){
 const {item,result:r}=p,connection=r.connection;
 const secret=r.secret?`<p class="ingestion-help">${esc(t('partner.copyHelp'))}</p><label class="form-field">${esc(t('partner.token'))}<input readonly value="${esc(r.secret)}" data-focus="partner-secret" aria-label="${esc(t('partner.token'))}"></label>`:`<p class="ingestion-help">${esc(t('partner.replayed'))}</p>`;
 return `${secret}<h3 class="partner-subtitle">${esc(t('partner.summary'))}</h3>${summary(item,connection)}<p class="identity-muted">${esc(t('partner.siteHelp'))}</p>
  <footer>${r.secret?`<button type="button" class="btn" data-a="marketplacePartnerCopy">${esc(t('partner.copy'))}</button>`:''}${siteButton(item,connection)}<button type="button" class="btn" data-a="marketplacePartnerClose">${esc(t('partner.done'))}</button></footer>`;
}
function connected(p){
 const {item,connection}=p,busy=p.status==='saving',dis=busy?' disabled':'';
 const confirm=p.confirmDisconnect?`<div class="partner-confirm" role="alertdialog" aria-labelledby="partner-confirm-title"><p id="partner-confirm-title">${esc(t('partner.disconnectConfirm',{name:item.name}))}</p><footer><button type="button" class="btn" data-a="marketplacePartnerDisconnectCancel"${dis}>${esc(t('partner.cancel'))}</button><button type="button" class="btn danger" data-a="marketplacePartnerDisconnect"${dis}>${esc(busy?t('partner.disconnecting'):t('partner.confirmDisconnect'))}</button></footer></div>`:'';
 return `<p class="partner-state">${esc(t('partner.connectedOn',{date:date(connection.createdAt),who:connection.createdBy}))}</p>${summary(item,connection)}<p class="identity-muted">${esc(t('partner.siteHelp'))}</p>${p.error?`<p role="alert" class="ingestion-error">${esc(p.error)}</p>`:''}${confirm}
  <footer>${p.confirmDisconnect?'':`<button type="button" class="btn danger" data-a="marketplacePartnerDisconnectAsk">${esc(t('partner.disconnect'))}</button>`}${siteButton(item,connection)}<button type="button" class="btn" data-a="marketplacePartnerClose">${esc(t('partner.close'))}</button></footer>`;
}
export function partnerConnectDialog(p){
 if(!p?.item)return '';
 const item=p.item;
 let body;
 if(p.status==='loading')body=`<p class="identity-muted">${esc(t('partner.loading'))}</p><footer><button type="button" class="btn" data-a="marketplacePartnerClose">${esc(t('partner.close'))}</button></footer>`;
 else if(p.status==='error'&&!p.connection&&!p.result)body=`<p role="alert" class="ingestion-error">${esc(p.error||t('partner.loadError'))}</p><footer><button type="button" class="btn" data-a="marketplacePartnerClose">${esc(t('partner.close'))}</button></footer>`;
 else if(p.result)body=result(p);
 else if(p.connection&&p.connection.state==='connected')body=connected(p);
 else body=form(p);
 return `<div class="modal-wrap" data-modal-root><section class="modal marketplace-detail partner-dialog" role="dialog" aria-modal="true" aria-labelledby="marketplace-detail-title" aria-busy="${p.status==='saving'||p.status==='loading'}"><header><h2 id="marketplace-detail-title">${esc(item.name)}</h2><p class="identity-muted">${esc(item.category||'')}</p></header>${body}</section></div>`;
}
