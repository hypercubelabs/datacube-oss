import '../styles/pages/custom-connector.css';
import {t} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {skeleton} from '../shell/skeletons.js';
import {ingestionFileHeader} from './ingestion-file-view.js';
import {OAUTH_STATE_LABEL,oauthMissingText,oauthRevocationText} from '../services/managed-connectors-api.js';

const label=(key)=>esc(t('custom.'+key));
const attr=value=>esc(value??'');
const title=(key)=>'<h2>'+label(key)+'</h2>';
const input=(key,name,{type='text',value='',required=false,max=128,extra=''}={})=>
  `<label class="form-field">${label(key)}<input name="${attr(name)}" type="${type}" value="${attr(value)}" maxlength="${max}" ${required?'required':''} ${extra}></label>`;
const button=(key,action,u,primary=false)=>`<button type="button" class="btn${primary?' primary':''}" data-a="${action}" ${u.busy?'disabled':''}>${label(key)}</button>`;
const option=(value,name,selected)=>`<option value="${attr(value)}" ${value===selected?'selected':''}>${esc(name)}</option>`;
const select=(key,name,items,value,extra='')=>
  `<label class="form-field">${label(key)}<select name="${attr(name)}" required ${extra}>${option('',t('custom.choose'),value)}${items.map(([id,text])=>option(id,text,value)).join('')}</select></label>`;
const submit=(key,u)=>`<button type="submit" class="btn primary" ${u.busy?'disabled':''}>${label(key)}</button>`;
const form=(action,body)=>`<form data-submit="${action}" class="custom-connector-form">${body}</form>`;
const definition=u=>u.definitions.find(d=>d.ref.id===u.definitionId);

function register(u){
  const links=u.definitions.map(d=>`<li><a href="#/data-ingestion?source=community-custom-connector&amp;definition=${encodeURIComponent(d.ref.id)}">${esc(d.displayName)}</a></li>`).join('');
  return title('add')+form('customRegister',
    input('sourceName','sourceName',{required:true,max:64,extra:'pattern="[a-z][a-z0-9_]{0,63}"'})+
    input('displayName','displayName')+
    `<label class="form-field">${label('sourceFileLabel')}<input type="file" name="source" accept=".py,text/x-python" required></label>
    <label class="form-field">${label('libraries')}<textarea name="libraries" rows="3" placeholder="/Volumes/…/package-1.0-py3-none-any.whl"></textarea></label>
    <p>${label('librariesHelp')}</p>
    <label class="form-field">${label('connectionSpec')}<textarea name="connectionSpec" rows="7" required maxlength="16384"></textarea></label>`+
    submit('save',u)
  )+(links?title('registered')+'<ul>'+links+'</ul>':'');
}
function connection(u){
  const connector=definition(u);
  const entries=u.connections.filter(c=>c.connector.id===connector.ref.id);
  const choose=entries.length?form('customExisting',select('chooseConnection','connection',entries.map(c=>[c.ref.id,c.name]),u.connection?.ref.id??'')+submit('useConnection',u)): '';
  // Managed: labels come from spec; with OAuth the token is not typed (enters by consent).
  const specField=name=>u.managed?.auth?.fields?.find(f=>f.name===name);
  const fields=connector.spec.parameters.filter(field=>(!u.hl7||field.name==='volume_id')&&!(u.oauth&&field.secret)).map(field=>{
    const name=attr(field.name), value=attr(field.defaultValue??'');
    const type=field.secret?'password':'text';
    const title=u.fhir?t('fhir.'+(field.name==='base_url'?'baseUrl':'bearerToken')):u.hl7?t('hl7.volume'):u.dicomweb?t('dicomweb.'+field.name):u.kafka?t('kafka.'+field.name):specField(field.name)?.label||field.name;
    return `<label class="form-field">${esc(title)}<input name="option:${name}" type="${type}" value="${value}" maxlength="4096" ${field.required?'required':''} autocomplete="${field.secret?'new-password':'off'}"></label>`+(field.description?`<small>${esc(field.description)}</small>`:'');
  }).join('');
  const create=u.creating||!entries.length&&!u.connection?form('customConnect',
    input('connectionName','name',{required:true})+(u.fhir||u.hl7||u.dicomweb||u.managed?'':input('host','host',{max:253})+
    input('port','port',{type:'number',value:443,extra:'min="1" max="65535"'})+
    `<label class="form-field"><input name="tls" type="checkbox" checked>${label('tls')}</label><p>${label('destinationHelp')}</p>`)+fields+submit('createConnection',u)
  ):button('createConnection','customNewConnection',u);
  const testable=u.connection&&(!u.oauth||u.oauthStatus?.state==='connected');
  return title('connection')+choose+create+(u.connection?title('selectedConnection')+`<p>${esc(u.connection.name)}</p>`+(u.oauth?oauthPanel(u):'')+(testable?button('test','customTest',u,true):''):'');
}
// OAuth U2M (DAT-248, slice 4): the card stops at the point of the credentials and tells what is missing; the client secret is write-only and the token never appears.
function oauthPanel(u){
  const st=u.oauthStatus;
  if(!st)return `<p role="status">${label('oauth.loading')}</p>`+button('oauth.refresh','customOAuthRefresh',u);
  const missing=oauthMissingText(st).map(line=>`<li>${esc(line)}</li>`).join('');
  const scopes=(st.scopes||[]).map(scope=>`<code>${esc(scope)}</code>`).join(' ');
  const canConnect=!u.busy&&st.clientId&&st.redirectUri&&st.state!=='connected';
  const appForm=form('customOAuthApp',
    `<input type="hidden" name="connection" value="${attr(u.connection.ref.id)}">`+
    input('oauth.clientId','clientId',{required:true,max:512,value:st.clientId??''})+
    input('oauth.clientSecret','clientSecret',{type:'password',required:true,max:512,extra:'autocomplete="new-password"'})+
    `<p><small>${label('oauth.redirectHelp')} ${st.redirectUri?`<code>${esc(st.redirectUri)}</code>`:label('oauth.noOrigin')}</small></p>`+
    submit(st.clientId?'oauth.replaceApp':'oauth.saveApp',u));
  return `<section class="custom-oauth" aria-label="${label('oauth.title')}"><h3>${label('oauth.title')}</h3>
    <p role="status"><strong>${esc(OAUTH_STATE_LABEL[st.state]||st.state)}</strong>${st.account?` · ${esc(st.account)}`:''}${st.consentedBy?` · ${esc(t('custom.oauth.consentedBy',{who:st.consentedBy}))}`:''}</p>
    ${oauthRevocationText(st)?`<p class="custom-oauth-warning" role="alert">${esc(oauthRevocationText(st))}${st.revocation==='failed'?' '+button('oauth.tryAgain','customOAuthDisconnect',u):''}</p>`:''}
    ${missing?`<p>${label('oauth.missing')}</p><ul class="custom-oauth-missing">${missing}</ul>`:''}
    <p><small>${label('oauth.scopes')} ${scopes}</small></p>
    ${appForm}
    <div class="custom-oauth-actions">${st.state==='connected'?button('oauth.disconnect','customOAuthDisconnect',u):`<button type="button" class="btn primary" data-a="customOAuthConnect" ${canConnect?'':'disabled'}>${label('oauth.connect')}</button>`}${button('oauth.refresh','customOAuthRefresh',u)}</div>
  </section>`;
}
function source(u){
  const parameters=definition(u).spec.externalOptions.map(name=>`<label class="form-field">${esc(name)}<input name="table:${attr(name)}" maxlength="4096"></label>`).join('');
  return title('source')+(u.tables.length?form('customDescribe',select('sourceTable','table',u.tables.map(name=>[name,name]),u.source?.table??'')+parameters+submit('next',u)):`<p role="status">${label('noTables')}</p>`);
}
function destination(u){
  return title('destination')+form('customReview',
    select('catalog','catalog',u.catalogs.map(item=>[item.id,item.name||item.id]),u.catalog??'','data-in="customCatalog"')+
    select('schema','schema',u.schemas.map(item=>[item.name,item.name]),u.schema??'')+
    input('targetTable','table',{required:true,max:63,value:u.target?.table??'',extra:'pattern="[A-Za-z_][A-Za-z0-9_]{0,62}"'})+
    submit('next',u)
  );
}
function review(u){
  const frequencies=u.kafka?['continuous','15m','hourly','daily','weekly']:['15m','hourly','daily','weekly'];
  return title('review')+`<dl><dt>${label('sourceTable')}</dt><dd>${esc(u.source.table)}</dd>
    <dt>${label('destination')}</dt><dd>${esc([u.target.catalog,u.target.schema,u.target.table].join('.'))}</dd></dl>`+
    form('customRun',input('pipelineName','name',{value:u.target.table})+`<label class="form-field">${label('schedule')}<select name="every">${option('',t('custom.runOnce'),'')}${frequencies.map(value=>option(value,t('ingestion.schedule.'+value),'')).join('')}</select></label>`+submit('start',u));
}
function schedules(u){
  const entries=u.schedules.filter(s=>s.connection.id===u.connection?.ref.id);
  if(!entries.length)return '';
  return title('schedules')+'<ul>'+entries.map(s=>`<li>${esc(s.name)} · ${esc(t('ingestion.schedule.'+s.every))} · ${esc(t('ingestion.schedule.'+s.state))}
    <button type="button" class="btn" data-a="customSchedule" data-id="${attr(s.ref.id)}" ${u.busy?'disabled':''}>${esc(t('ingestion.schedule.'+(s.state==='active'?'pause':'resume')))}</button></li>`).join('')+'</ul>';
}
export function customConnectorPage(u){
  const head=ingestionFileHeader('',u?.managed?.title||t(u?.fhir?'fhir.title':u?.hl7?'hl7.title':u?.dicomweb?'dicomweb.title':u?.kafka?'kafka.title':'custom.title'));
  if(!u||u.status==='loading')return head+skeleton(t('custom.loading'));
  if(u.status==='error')return head+`<div class="form-error" role="alert">${esc(u.error)}</div>`+button('retry','customRetry',u);
  const renderStep={register,connection,source,destination,review}[u.step];
  const steps=['connection','source','destination','review'];
  const nav=u.step==='register'?'':`<ol class="dbc-steps" aria-label="${label('steps')}">${steps.map(key=>`<li ${u.step===key?'aria-current="step"':''}>${label(key)}</li>`).join('')}</ol>`;
  const status=u.operation?`<p role="status">${esc(t('custom.state.'+u.operation.state))}${u.operation.rows==null?'':' · '+esc(t('custom.rows',{count:u.operation.rows}))}</p>`:'';
  const results=u.step==='run'&&u.operation?.run?.id?`<a class="btn" href="#/runs?id=${encodeURIComponent(u.operation.run.id)}&amp;kind=run">${label('viewRun')}</a>`:'';
  const notice=u.notice?`<div class="custom-oauth-notice" role="status">${esc(u.notice)} <button type="button" class="btn" data-a="customNoticeClose">${label('oauth.dismiss')}</button></div>`:'';
  return `<section class="ingestion-index">${head}<div class="ingestion-index-page custom-connector-page">${nav}${notice}${u.error?`<div class="form-error" role="alert">${esc(u.error)}</div>`:''}${status}
    ${renderStep?renderStep(u):results}${['source','destination','review','run'].includes(u.step)?button('back','customBack',u):''}${schedules(u)}</div></section>`;
}
