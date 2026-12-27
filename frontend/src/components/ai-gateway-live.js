import {phrase, t as tr} from '../core/i18n.js';
import {BUILTIN_MCPS} from '../core/agents-builtin.js';
import {PROVIDER_OF} from '../services/tess-connectors-api.js';
// Name of each system.ai MCP (the 7 work connectors) to its connector title.
const TITLE_OF_NAME={atlassian:'Atlassian',github:'GitHub',gmail:'Gmail',google_calendar:'Google Calendar',google_drive:'Google Drive',microsoft_365:'Microsoft 365',slack:'Slack'};
import {pageServing} from '../pages/serving-real.js';
import {header,list,modelMenu} from '../pages/ai-gateway-list.js';
import {createPage} from '../pages/ai-gateway-create.js';
import {scopeControls} from './scope-controls.js';
import {esc} from '../core/utils.js';
import {gi,raw} from './gw-kit.js';
import {gatewayText as t} from './gateway-strings.js';
import {sessionInfo} from '../core/session-info.js';
import {modelTabs,governanceAside,metricsPanel,governancePanel,policiesPanel,lineagePanel,budgetsPanel} from './ai-gateway-model.js';
import {tracesView,agentConfigView} from './ai-gateway-govern.js';
import {codingAgentsView,TOKENS_HREF} from './ai-gateway-coding-agents.js';
import {personLabel} from '../services/people.js';
import {GATEWAY_VENDORS,gatewayVendorOf} from '../services/serving-api.js';
import {permissionsSection} from './permissions-section.js';
import '../styles/pages/aiml-gateway.css';

const button=(label,action='',extra='')=>`<button class="btn" ${action?`data-a="${action}"`:'disabled'} ${extra}>${label}</button>`;
export const sourceId=source=>source.model.id+'@'+source.policy;
const href=(s,p={})=>'#/ai-gateway?'+new URLSearchParams({tab:s.tab,id:s.id,...p});
function provider(s){
 const saved=s.id?s.registry.providers.find(p=>p.ref.id===s.id):null,f=s.providerForm,readonly=!!saved||s.busy||!!s.pending;
 const vendor=saved?gatewayVendorOf(saved):f.vendor;
 const local=GATEWAY_VENDORS[vendor].kind==='local';
 const items=saved?s.registry.models.filter(m=>m.provider.id===saved.ref.id):[];
 return `<section class="gwk gwk-create-page agd-provider-form"><div class="gwk-create-main"><nav class="gwk-crumbs"><a href="#/ai-gateway?tab=providers">${phrase`Datacube AI Gateway`}</a> › Providers ›</nav><h1>${saved?phrase('Model Provider Service'):t.createProvider}</h1>${s.error?`<p role="alert" class="form-error">${esc(s.error)}</p>`:''}<div class="gwk-create-cols"><div class="gwk-create-form"><div class="gwk-frow"><strong class="gwk-flabel2">${phrase`Name`}</strong><div class="gwk-ffields"><div class="gwk-name3"><label>${phrase`Catalog`}<select class="gwk-input" disabled><option>${phrase`Workspace`}</option></select></label><label>${phrase`Schema`}<select class="gwk-input" disabled><option>${phrase`Model providers`}</option></select></label><label>${phrase`Name`}<input class="gwk-input" aria-label="${phrase`Name`}" data-in="agProvider" data-key="name" value="${esc(saved?.ref.id||f.name)}" ${readonly?'disabled':''}></label></div><small>${phrase`Name cannot be changed after creation.`}</small></div></div><div class="gwk-frow"><strong class="gwk-flabel2">${phrase`Provider`}</strong><div class="agd-provider-types" role="radiogroup" aria-label="${phrase`Provider`}">${['OpenAI','Azure OpenAI','Anthropic','Microsoft Foundry','Gemini Enterprise','Amazon Bedrock','Amazon Bedrock Mantle','Custom','Local'].map(p=>`<button class="btn" role="radio" aria-checked="${vendor===p}" ${!saved&&!readonly&&GATEWAY_VENDORS[p]?`data-a="agVendor" data-value="${p}"`:'disabled'}>${p==='Local'?esc(tr('gateway.localModel')):p==='Custom'?phrase('Custom'):p}</button>`).join('')}</div></div><div class="gwk-frow"><strong class="gwk-flabel2">${phrase`Authentication`}</strong><div class="gwk-ffields">${local?`<p>${esc(tr('gateway.localHelp'))}</p>`:`<label class="agd-provider-field">${phrase`API key`}<div class="agd-key">${button(phrase('Plaintext'))}<input class="gwk-input" type="password" aria-label="${phrase`API key`}" placeholder="${saved?phrase('Stored in secrets vault'):f.apiKey?'••••••••••••':phrase('API key')}" data-in="agProvider" data-key="apiKey" autocomplete="off" ${readonly?'disabled':''}></div></label>${!saved&&f.apiKey&&s.error?`<small>${phrase`The API key you typed is kept. Create sends it again.`}</small>`:''}`}<label class="agd-provider-field">${phrase`Base URL`}<input class="gwk-input" aria-label="${phrase`Base URL`}" data-in="agProvider" data-key="endpoint" placeholder="${local?'http://llama-local:8080/v1':'https://api.example.com/v1'}" value="${esc(saved?.endpoint||f.endpoint)}" ${readonly?'disabled':''}></label></div></div><div class="gwk-frow"><strong class="gwk-flabel2">${phrase`Models`}</strong><div class="gwk-ffields"><p>${t.noImports}</p><label><input type="checkbox" disabled> ${phrase`Allow all and auto-import new models`}</label><div class="afd-view-table"><table><thead><tr>${[phrase('Name'),phrase('Capabilities'),phrase('Input / 1M tokens (USD)'),phrase('Output / 1M tokens (USD)')].map(v=>`<th>${v}</th>`).join('')}</tr></thead><tbody>${items.map(m=>`<tr><td>${esc(m.providerModelId)}</td><td>${esc(m.capabilities.join(', '))}</td><td>${esc(m.price.inputPerMillion ?? '—')}</td><td>${esc(m.price.outputPerMillion ?? '—')}</td></tr>`).join('')}</tbody></table></div></div></div><h3>${phrase`Advanced options`}</h3><div class="gwk-frow"><strong class="gwk-flabel2">${phrase`Region`}${saved?'':' *'}</strong><div class="gwk-ffields"><input class="gwk-input" aria-label="${phrase`Region`}" aria-required="true" data-in="agProvider" data-key="region" value="${esc(saved?.regions.join(', ')||f.region)}" ${readonly?'disabled':''}>${saved?'':`<small>${phrase`Required, also for a local model. Where the provider processes the data, for example us or eu.`}</small>`}<label class="agd-provider-field">${phrase`Retention`}<select class="gwk-input" aria-label="${phrase`Retention`}" data-in="agProvider" data-key="retention" ${readonly||local?'disabled':''}><option value="provider_policy" ${(saved?.retention||f.retention)==='provider_policy'?'selected':''}>${phrase`Provider policy`}</option><option value="none" ${local||(saved?.retention||f.retention)==='none'?'selected':''}>${phrase`No retention (provider guarantee)`}</option></select></label></div></div></div><aside class="gwk-summary"><h2>${phrase`Summary`}</h2><dl><div><dt>${phrase`Name`}</dt><dd>${esc(saved?.ref.id||f.name)||phrase('Not set')}</dd></div><div><dt>${phrase`Provider`}</dt><dd>${esc(local?tr('gateway.localModel'):vendor)}</dd></div><div><dt>${phrase`Models`}</dt><dd>${saved?items.length:t.noImports}</dd></div></dl></aside></div><footer class="gwk-create-foot">${button(saved?phrase('Back'):phrase('Cancel'),'gwCreateCancel')}${saved&&saved.allowed&&s.registry.canCreateModel?`<a class="btn primary" href="#/ai-gateway?create=external&amp;provider=${encodeURIComponent(saved.ref.id)}">${esc(tr('gateway.externalModel'))}</a>`:''}${saved?'':button(s.pending?phrase('Try again'):s.busy?phrase('Saving…'):phrase('Create'),'agProviderSubmit',s.busy?'disabled':'')}</footer></div></section>`;
}
function detail(s){
 const m=s.detail?.model;if(!m)return `<section class="agd-detail"><p role="${s.error?'alert':'status'}">${esc(s.error||phrase('Loading…'))}</p>${button(phrase('Try again'),'gwRetry')}</section>`;
 const policies=s.detail.policies,policy=[...policies].sort((a,b)=>Number(b.ref.id.startsWith('gateway.'))-Number(a.ref.id.startsWith('gateway.'))).find(p=>(['serving','default'].includes(p.ref.id)||p.ref.id.startsWith('gateway.'))&&s.registry.sources.some(source=>source.model.id===m.ref.id&&source.policy===p.ref.id));
 const codeBody={model:m.ref,policy:policy?.ref.id||'',messages:[{role:'user',content:phrase('Hello!')}],maxOutputTokens:256,parameters:{}};
 const code=s.code==='python'?`import json, os, urllib.request\nbody = ${JSON.stringify(JSON.stringify(codeBody))}\nrequest = urllib.request.Request(os.environ['DATACUBE_URL'] + '/v1/playground/requests', data=body.encode(), headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + os.environ['DATACUBE_TOKEN'], 'Idempotency-Key': 'replace-with-unique-request-key'})\nprint(urllib.request.urlopen(request).read().decode())`:`curl "$DATACUBE_URL/v1/playground/requests" \\\n  -H "Authorization: Bearer $DATACUBE_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: replace-with-unique-request-key" \\\n  -d '${JSON.stringify(codeBody)}'`;
 const title=`<nav class="agd-crumb"><a href="#/ai-gateway">${phrase`Datacube AI Gateway`}</a> › <a href="#/ai-gateway">${phrase`Models`}</a> ›</nav><header class="agd-head"><h1>${esc(m.ref.id)}</h1><span class="spacer"></span>${policy?`<a class="btn primary" href="#/playground?model=${esc(m.ref.id)}&amp;policy=${esc(policy.ref.id)}">${phrase`Chat in playground`}</a>`:button(phrase('Chat in playground'))}<span class="agd-more">${modelMenu(m.ref.id,s)}</span></header>${modelTabs(s,href)}`;
 const started=`<section class="agd-card"><h4>${phrase`Get started`} <span class="spacer"></span>${button(phrase('Datacube API'))}</h4><div class="agd-start"><h4><span class="agd-step">1</span> ${phrase`Get your access token`}</h4>${button(phrase('Generate Access Token'))}<h4><span class="agd-step">2</span> ${phrase`Make your first request`}</h4><nav class="amd-tabs" role="tablist" aria-label="${phrase`Request`}">${[['curl','cURL'],['python',phrase('Python')]].map(([v,label])=>button(label,'gdCode',`role="tab" aria-selected="${s.code===v}" data-value="${v}"`)).join('')}</nav><pre>${esc(policy?code:t.empty)}</pre>${button(phrase('Try in Browser'))}</div></section>`;
 const governance=governanceAside(m,policies,`${policies.some(p=>p.ref.id==='serving'&&p.allowedModels.some(ref=>ref.id===m.ref.id))?`<a class="btn" href="#/ai-gateway?tab=endpoints&amp;id=${encodeURIComponent(m.ref.id)}">${esc(tr('gateway.manageEndpoint'))}</a>`:''}`);
 let body=`<div class="agd-layout">${started}${governance}</div>`;
 if(s.panel==='routing')body=`<section class="agd-card"><h4>${phrase`Model`}</h4><div class="agd-start"><span>${esc(m.providerModelId)}</span>${policies.map(p=>`<p>${esc(p.ref.id)} · ${esc(p.mode)} · ${esc(p.ref.version)} · ${esc(p.retention)}</p>`).join('')||`<p>${phrase`No readable routing policy uses this version.`}</p>`}</div></section>`;
 if(s.panel==='metrics')body=metricsPanel(s,m);
 if(s.panel==='lineage')body=lineagePanel(s,m,policies);
 if(s.panel==='budgets')body=budgetsPanel(s,m,policies);
 if(s.panel==='governance')body=governancePanel(s,m);
 if(s.panel==='policies')body=policiesPanel(m,policies);
 if(s.panel==='permissions')body='';
 return `<section class="agd-detail">${title}${body}</section>`;
}
// Delete confirmation. The reason of a refusal (still used by an endpoint or an agent) stays in the dialog, next to what to do.
function deleteDialog(s){
 const d=s.deleting;if(!d)return '';
 const off=d.busy?'disabled':'',name=key=>esc(tr('gateway.delete.'+key,{name:d.id}));
 return `<div class="modal-wrap" data-modal-root><section class="modal" role="dialog" aria-modal="true" aria-labelledby="gw-delete-title" aria-describedby="gw-delete-text"><header><h2 id="gw-delete-title">${name('title')}</h2><button type="button" class="icon-btn" data-a="gwDeleteCancel" aria-label="${name('close')}" ${off}>${gi('alertClose')}</button></header><form><p id="gw-delete-text">${name('confirm')}</p>${d.error?`<div class="form-error" role="alert">${esc(d.error)}</div>`:''}<footer><button class="btn" type="button" data-a="gwDeleteCancel" data-focus="gw-delete-cancel" ${off}>${name('cancel')}</button><button class="btn danger" type="button" data-a="gwDeleteConfirm" data-focus="gw-delete-confirm" ${off}>${name('item')}</button></footer></form></section></div>`;
}
function externalModel(s){
 const form=s.externalForm,disabled=s.busy||s.pending?'disabled':'';
 const providers=s.registry.providers.filter(p=>p.allowed);
 const field=(label,key,max=256)=>`<label class="agd-provider-field">${esc(label)}<input class="gwk-input" maxlength="${max}" data-in="agExternal" data-key="${key}" value="${esc(form[key])}" ${disabled}></label>`;
 return `<section class="gwk gwk-create-page agd-provider-form"><div class="gwk-create-main"><nav class="gwk-crumbs"><a href="#/ai-gateway">${esc(tr('playground.gatewayName'))}</a></nav>
 <h1>${esc(tr('gateway.externalModel'))}</h1>
 ${s.error?`<p role="alert">${esc(s.error)}</p>`:''}
 <div class="agd-external-fields"><label class="agd-provider-field">${esc(tr('gateway.externalProvider'))}<select class="gwk-input" data-in="agExternal" data-key="provider" ${disabled}><option value="">—</option>${providers.map(p=>`<option value="${esc(p.ref.id)}" ${form.provider===p.ref.id?'selected':''}>${esc(p.ref.id)}</option>`).join('')}</select></label>
 <a class="text-link" href="#/ai-gateway?tab=providers&amp;create=provider">${esc(tr('gateway.externalAddProvider'))}</a>
 ${field(tr('gateway.externalName'),'name',110)}
 ${field(tr('gateway.externalModelId'),'model')}
 ${field(tr('gateway.externalContextTokens'),'contextTokens',8)}
 ${field(tr('gateway.externalInputPrice'),'inputPrice',24)}
 ${field(tr('gateway.externalOutputPrice'),'outputPrice',24)}</div>
 <footer class="gwk-create-foot">${button(esc(tr('settings.cancel')),'gwCreateCancel')}${button(esc(tr(s.pending?'gateway.retry':'gateway.create')),'agExternalSubmit',s.busy||!s.registry.canCreateModel||!providers.length?'disabled':'')}</footer></div></section>`;
}
function agents(s){
 const search=esc(tr('gateway.agentsSearch'));
 const rows=s.agents.map(agent=>`<li><a class="text-link" href="#/agents?id=${encodeURIComponent(agent.ref.id)}">${esc(agent.name)}</a></li>`).join('');
 return `<div class="gwk-controls"><input type="search" class="gwk-input" aria-label="${search}" placeholder="${search}" value="${esc(s.query)}" data-in="gwQuery" data-focus="gateway-agents-query"></div>
 ${s.status==='error'?`<p role="alert">${esc(s.error)}</p>${button(esc(tr('gateway.retry')),'gwRetry')}`:''}
 ${s.status==='loading'?`<p role="status">${esc(tr('gateway.agentsLoading'))}</p>`:''}
 ${rows?`<ul>${rows}</ul>`:s.status==='ready'?`<p>${esc(tr('gateway.agentsEmpty'))}</p>`:''}
 ${s.agentCursor&&s.status==='ready'?button(esc(tr('gateway.agentsMore')),'agMoreAgents'):''}`;
}
export function renderGatewayLive(s, endpoints){
 const choices=s.registry.sources.map(source=>[source.name,sourceId(source),null,source.model.id]);
 // "Owned by me" / "Created by: Me": the server saves who saved the first version (createdBy); without registered creator the line does not enter.
 const me=sessionInfo.get().subjectId,by=r=>r.createdByName||r.createdBy||'—';
 const matches=r=>(s.owner!=='mine'||(!!r.createdBy&&r.createdBy===me))&&(!s.query||[r.ref.id,r.providerModelId||''].join(' ').toLowerCase().includes(s.query.toLowerCase()))&&s.tracking!=='off'&&s.inference!=='on'&&s.rate!=='on';
 const builtinModels=s.registry.models.filter(matches).map(m=>({demoId:m.ref.id,name:m.ref.id,tokens:'—',location:'Workspace',by:by(m),tags:'—',modified:'—'}));
 const rows=s.registry.providers.filter(matches).map(p=>({id:p.ref.id,name:p.ref.id,providerType:p.kind,usageTracking:true,rateLimited:false,inferenceTable:false,totalTokens7d:'—',location:'Workspace',by:by(p),updatedAt:null,canEdit:false}));
 const skillRows=(s.skills||[]).filter(x=>!s.query||`${x.name} ${x.description}`.toLowerCase().includes(s.query.toLowerCase())).map(x=>({id:x.ref.id,name:x.name,description:x.description,location:`${x.catalog}.${x.schema}`,updatedAt:x.updatedAt,canEdit:false})).sort((a,b)=>s.sort==='name'?a.name.localeCompare(b.name):String(b.updatedAt).localeCompare(String(a.updatedAt)));
 const mcpRows=(s.mcps||[]).map(x=>({id:x.ref?.id||x.id,name:x.fullName||x.name,description:x.description||x.comment||'',enabled:x.state?x.state==='active':true,location:x.catalog&&x.schema?`${x.catalog}.${x.schema}`:phrase('Workspace'),by:personLabel(x.ownerSubjectId)}));
 // Only connectors connected by admin enter system.ai (off and blocked stay out); the list comes from the real route, never fixed.
 const known=new Set((s.connectors||[]).filter(c=>c.status!=='off'&&c.status!=='blocked').map(c=>c.connectorId));
 const systemMcps=BUILTIN_MCPS.filter(m=>known.has(PROVIDER_OF[TITLE_OF_NAME[m.name]]||m.name));
 const u={...s,live:true,visibleItems:s.tab==='providers'?rows:s.tab==='skills'?skillRows:s.tab==='mcps'?mcpRows:[],builtinMcps:systemMcps,builtinModels,modelCards:s.registry.models.map(m=>({name:m.ref.id,description:m.providerModelId,svg:gi('stack')})),presentationOnly:false,kind:s.tab==='providers'?'provider':'model',canCreate:s.tab==='skills'?true:s.tab==='mcps'?false:s.tab==='providers'?s.registry.canCreateProvider:s.registry.canCreateModel,reference:{bindingTypes:{}},page:1,pages:1};
 let html=s.tab==='endpoints'?(s.id?'':header(u)):s.tab==='traces'?tracesView(s):s.tab==='agent-config'?agentConfigView(s):s.tab==='coding-agents'?codingAgentsView(s):s.tab==='agents'?`<section class="gwk agd-list">${header(u)}${agents(s)}</section>`:s.id&&!['skills','mcps'].includes(s.tab)?(s.tab==='providers'?provider(s):detail(s)):s.create==='provider'?provider(s):s.create==='external'?externalModel(s):s.create==='model'?createPage({...u,createForm:s.createForm,createError:s.error,modelChoices:choices,canCreate:u.canCreate&&!s.busy&&!s.pending}):`<section class="gwk agd-list">${header(u)}${s.notice?`<p role="status">${esc(s.notice)}</p>`:''}${list(u)}</section>`;
 if(s.pending&&!s.busy&&s.create==='model')html+=button(phrase('Try again'),'agRetry');
 if(s.tab==='mcps'&&s.connectorsError)html+=`<p class="form-error" role="alert">${esc(tr('gateway.systemMcpsUnavailable'))}</p>`;
 html+=deleteDialog(s);
 // gwAgentInt: MCPs and Skills cards promise tools and skills in the programs; only the connection of models exists.
 const controls={buttons:new Set(['gwModelMenu','gwDeleteAsk','gwDeleteCancel','gwDeleteConfirm','gwBannerClose','gwToggleFilters','gwClearQuery','gwRadio','gwNew','gwCreateCancel','gwCreateExternal','gwCreatePick','gwCreateSubmit','gwRetry','gwCard','gdCode','agVendor','agProviderSubmit','agRetry','agMoreAgents','agExternalSubmit','gwOwnedToggle','gwGovern','gwGovernItem','gwWhatsNew','gwTraceOpen','gwPeriod','gwGovSave','gwGovReset','gwAgentInt','gwAgentPick','gwAgentCopy']),buttonAllowed:(action,tag)=>action==='gwAgentInt'?s.tab==='models':action!=='gwGovernItem'||/data-value="(Budgets|Traces|Agent Configuration)"/.test(tag)||(/data-value="Create Usage Dashboard"/.test(tag)&&!!s.canReadSystem),inputs:new Set(['gwFilter','gwQuery','gwTraceFilter','gwCreateName','gwCreateQuery','agProvider','agExternal','gwGov','gwAgentModel']),href:h=>{if(h.startsWith('#/sql-editor?new=1&amp;catalog=system')||h.startsWith('#/playground?')||h.startsWith('#/agents?id=')||h==='#/settings?section=workspace-tess'||h===TOKENS_HREF)return true;if(!h.startsWith('#/ai-gateway'))return false;const p=new URLSearchParams(h.split('?')[1]?.replaceAll('&amp;','&')||'');return !p.has('tab')||['models','endpoints','providers','agents','skills','mcps','traces','agent-config','coding-agents'].includes(p.get('tab'));}};
 const perms=s.id&&s.tab==='models'&&s.panel==='permissions'&&s.detail?.model&&!s.create?`<section class="agd-card">${permissionsSection({kind:'model_service',id:s.id,name:s.id})}</section>`:'';
 const gateway = '<div data-gateway-live>'+scopeControls(html,{...controls,scope:'gateway'})+perms+'</div>';
 return s.tab==='endpoints' ? pageServing(endpoints, gateway) : gateway;
}
