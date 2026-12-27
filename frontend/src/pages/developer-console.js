// DAT-12: Developer Console. List of developer applications; for each one: API reference generated from the real object types and actions,
// Application SDK, tokens and scopes (simulated) and settings. The same API panel is used by the "API & SDK" tab of an object type
// and by the "API" tab of an agent. The logic lives in services/dx-sdk.js; the actions in actions/dx-console.js.
import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {S} from '../core/store.js';
import {M,allTypes} from '../services/dx-data.js';
import {T} from '../core/foundry-strings-dev.js';
import {C,appsOf,appById,appTypes,appActions,activeTokens,endpointGroups,fieldsOf,fieldType,codeFor,responseOf,installFor,sdkVersion,sdkStale,fieldCount,scopeLabel,tokenState,expiryText,clientIdOf,appsUsing,PKG,API_BASE,API_V,agentOp,agentCode} from '../services/dx-sdk.js';
import {dxi,badge,head,tabs,kv,ibtn,empty,searchBox} from './dx-kit.js';
import {registerOpenIn} from '../services/dx-openin.js';

const t=T.dc;
const params=()=>S.ui.params||{};

// ---------- shared pieces ----------
const verb=v=>`<span class="dx-verb ${v}">${v}</span>`;
const langTabs=(act='dxDcLang')=>`<nav class="dx-tabs mini" role="tablist" aria-label="${esc(t.lang)}">${t.langs.map(([k,l])=>`<button role="tab" class="${C().lang===k?'on':''}" aria-selected="${C().lang===k}" data-a="${act}" data-value="${k}">${esc(l)}</button>`).join('')}</nav>`;
export const codeBox=(label,text)=>`<div class="dx-code"><div class="dx-code-h"><span>${esc(label)}</span><button class="btn dx-sm" data-a="dxDcCopy">${dxi('copy')}${t.copy}</button></div><pre>${esc(text)}</pre></div>`;
function fieldsTable(x){
 const fs=fieldsOf(x);
 return `<h4>${t.fields} <small class="dx-mute">${esc(t.fieldsSub(fs.length))}</small></h4><div class="dx-fields" role="table" aria-label="${esc(t.fields)}">${fs.map(f=>`<div class="dx-frow" role="row"><code>${esc(f.key)}</code><span>${esc(fieldType(f))}</span><span class="dx-fflags">${f.pk?badge(t.pk,'info'):''}${f.title?badge(t.titleKey,'gray'):''}${f.req&&!f.pk?badge(t.required,'warn'):''}</span>${f.desc?`<small class="dx-mute">${esc(f.desc)}</small>`:''}</div>`).join('')}</div>`;
}
function paramsTable(a){
 return `<h4>${t.params} <small class="dx-mute">${esc(t.paramsSub)}</small></h4><div class="dx-fields" role="table" aria-label="${esc(t.params)}">${(a.params||[]).map(p=>`<div class="dx-frow" role="row"><code>${esc(p.id)}</code><span>${esc(phrase(p.type))}${p.objType?' · '+esc(p.objType):''}</span><span class="dx-fflags">${p.req?badge(t.required,'warn'):badge(t.optional,'gray')}</span></div>`).join('')}</div>`;
}
/** Endpoint list + detail with code in four languages and the example response. */
export function apiPanel(types,actions){
 const groups=endpointGroups(types,actions);
 if(!groups.length)return `<p class="dx-mute">${t.noTypes}</p>`;
 const st=C(),g=groups.find(x=>x.key===st.sel)||groups[0],op=g.ops.find(o=>o.id===st.op)||g.ops[0];
 const x=op.kind==='type'?types.find(z=>z.id===op.typeId):null,a=op.kind==='action'?actions.find(z=>z.id===op.actionId):null;
 const nav=groups.map(gr=>`<div class="dx-apig"><h5>${dxi(gr.icon)}${esc(gr.label)}</h5>${gr.ops.map(o=>`<button class="${gr.key===g.key&&o.id===op.id?'on':''}" data-a="dxDcOp" data-group="${esc(gr.key)}" data-value="${esc(o.id)}">${verb(o.verb)}<span>${esc(o.title)}</span></button>`).join('')}</div>`).join('');
 return `<div class="dx-api"><aside class="dx-apinav" aria-label="${esc(t.endpoints)}">${nav}</aside><section class="dx-apimain"><h3>${esc(op.title)}</h3><p class="dx-mute">${esc(op.text)}</p><div class="dx-route">${verb(op.verb)}<code>${esc(op.path)}</code><span class="dx-chip">${esc(t.version)} ${API_V}</span></div>
 ${x?fieldsTable(x):a?paramsTable(a):''}
 <h4>${t.example}</h4>${langTabs()}${codeBox(t.langs.find(l=>l[0]===st.lang)?.[1]||'',codeFor(st.lang,op))}
 <div class="dx-resp"><button class="dx-link" data-a="dxDcResp" aria-expanded="${st.resp}">${dxi('chev')}${t.respH}</button><small class="dx-mute"> ${esc(t.respSub)}</small>${st.resp?codeBox('JSON',responseOf(op)):''}</div></section></div>`;
}

// ---------- list ----------
function landing(){
 const all=appsOf(),f=(C().q||'').toLowerCase(),rows=all.filter(a=>!f||a.name.toLowerCase().includes(f));
 return `<div class="dx-page">${head(t.title,{icon:'link',sub:t.sub,actions:`<button class="btn primary" data-a="dxDcNew">${dxi('plus')}${t.newApp}</button>`})}${all.length?`<div class="dx-bar-row">${searchBox(C().q,t.search,'dxDcQuery','dc-q')}</div>`:''}
 ${rows.length?`<div class="dx-cards dx-capps">${rows.map(a=>`<div class="dx-card dx-row dx-capp"><span class="dx-tile">${dxi('link')}</span><a class="dx-card-t" href="#/developer-console?app=${esc(a.id)}"><strong>${esc(a.name)}</strong><small>${esc(a.desc||'—')}</small></a><span class="dx-capp-m">${badge(t.typesN(appTypes(a).length),'gray')}${badge(t.actionsN(appActions(a).length),'gray')}${badge(t.tokensN(activeTokens(a).length),activeTokens(a).length?'ok':'gray')}</span><span class="dx-rowact">${ibtn('edit',t.editTitle,'dxDcEdit',`data-id="${esc(a.id)}"`)}${ibtn('trash',t.deleteTitle,'dxDcDelete',`data-id="${esc(a.id)}"`)}</span></div>`).join('')}</div>`:all.length?`<p class="dx-mute">${t.noMatch}</p>`:empty(t.none,t.noneText,`<button class="btn primary" data-a="dxDcNew">${dxi('plus')}${t.newApp}</button>`)}</div>`;
}

// ---------- application ----------
function sdkTab(a){
 const lang=C().lang,stale=sdkStale(a),files=appTypes(a).map(x=>({n:x.name,f:x.props.length}));
 const ext={ts:n=>`ontology/${n}.ts`,py:n=>`ontology/${n.toLowerCase()}.py`,java:n=>`ontology/${n}.java`,curl:()=>''}[lang];
 const pkg=lang==='curl'?'—':PKG[lang];
 return `<h3>${t.sdkH}</h3><p class="dx-mute">${t.sdkSub}</p>${langTabs()}
 ${kv([[t.pkg,`<code>${esc(pkg)}</code>`],[t.pkgVer,`<code>${sdkVersion(a)}</code>`],[t.baseUrl,`<code>${API_BASE}/${API_V}</code>`]]) }
 <p class="${stale||!a.sdk?'':'dx-mute'}">${a.sdk?esc(t.sdkAt(a.sdk)):esc(t.sdkNever)}</p>
 ${stale?`<div class="dx-banner warn" role="status">${dxi('warn')}<span>${esc(t.sdkStale)}</span></div>`:''}
 <div class="dx-btnrow"><button class="btn primary" data-a="dxDcGen" ${C().gen?'disabled':''}>${dxi('bolt')}${C().gen?t.genning+'…':a.sdk?t.regenBtn:t.genBtn}</button></div>
 <h4>${t.install}</h4>${codeBox(t.langs.find(l=>l[0]===lang)?.[1]||'',installFor(lang,a))}
 <h4>${t.contents} <small class="dx-mute">${esc(t.contentsN(files.length,fieldCount(a)))}</small></h4><ul class="dx-ul">${files.map(x=>`<li>${dxi('doc')}<span class="grow"><strong>${esc(x.n)}</strong><small class="dx-mute"> ${x.f} ${t.fields.toLowerCase()}${ext(x.n)?' · '+esc(ext(x.n)):''} · ${esc(t.files[lang])}</small></span></li>`).join('')}</ul>`;
}
function tokensTab(a){
 const rows=a.tokens||[];
 return `<div class="dx-sec-h"><h3>${t.tokH}</h3><span class="grow"></span><button class="btn primary" data-a="dxDcTokenNew" data-id="${esc(a.id)}">${dxi('plus')}${t.newToken}</button></div><p class="dx-mute">${t.tokSub}</p>
 ${rows.length?`<div class="dx-toks">${rows.map(k=>{const s=tokenState(k);return `<div class="dx-tok"><div class="dx-tokm"><strong>${esc(k.name)}</strong> ${badge(t[s],s==='active'?'ok':s==='revoked'?'bad':'warn')}<code>${esc(k.hint)}</code><small class="dx-mute">${esc(k.created)} · ${esc(expiryText(k))}</small></div><div class="dx-toksc">${k.scopes.map(sc=>`<span class="dx-chip">${esc(scopeLabel(a,sc))}</span>`).join('')||`<span class="dx-mute">${esc(t.scopesN(0))}</span>`}</div><span class="dx-rowact">${s==='active'?`<button class="btn dx-sm" data-a="dxDcRevoke" data-id="${esc(a.id)}" data-tok="${esc(k.id)}">${t.revoke}</button>`:ibtn('trash',t.deleteTok,'dxDcTokenDel',`data-id="${esc(a.id)}" data-tok="${esc(k.id)}"`)}</span></div>`;}).join('')}</div>`:`<p class="dx-mute">${t.noTokens}</p>`}
 <h3>${t.oauthH}</h3><p class="dx-mute">${t.oauthSub}</p>${kv([[t.clientId,`<code>${esc(clientIdOf(a))}</code>`],[t.grant,esc(t.grantV)],[t.redirect,`${a.redirect?`<code>${esc(a.redirect)}</code>`:`<span class="dx-mute">${t.noRedirect}</span>`} ${ibtn('edit',t.editRedirect,'dxDcRedirect',`data-id="${esc(a.id)}"`)}`]])}`;
}
function settingsTab(a){
 const chk=(group,id,label,on)=>`<label class="dx-check"><input type="checkbox" data-in="dxDcPick" data-group="${group}" data-value="${esc(id)}" data-id="${esc(a.id)}" ${on?'checked':''}> ${esc(label)}</label>`;
 return `<h3>${t.tabs[3][1]}</h3><p class="dx-mute">${t.setSub}</p><h4>${t.pickTypes}</h4><div class="dx-picks">${allTypes().map(x=>chk('types',x.id,x.name,a.types.includes(x.id))).join('')}</div><h4>${t.pickActions}</h4><div class="dx-picks">${M().actions.map(x=>chk('actions',x.id,x.name,a.actions.includes(x.id))).join('')||`<span class="dx-mute">—</span>`}</div>`;
}
function guides(){
 return `<h3>${t.guides}</h3><div class="dx-cards two">${t.guidesList.map(([n,d])=>`<div class="dx-card dx-row"><span class="dx-tile">${dxi('doc')}</span><span class="dx-card-t"><strong>${esc(n)}</strong><small>${esc(d)}</small></span></div>`).join('')}</div>`;
}
function detail(id){
 const a=appById(id);
 if(!a)return `<div class="dx-page">${empty(t.notFound,t.notFoundText,`<a class="btn" href="#/developer-console">${t.back}</a>`)}</div>`;
 const tab=C().tab,body=tab==='sdk'?sdkTab(a):tab==='tok'?tokensTab(a):tab==='set'?settingsTab(a):`${apiPanel(appTypes(a),appActions(a))}${guides()}`;
 return `<div class="dx-page"><a class="dx-back" href="#/developer-console">${dxi('back')}${t.back}</a>${head(a.name,{icon:'link',sub:esc(a.desc||''),actions:`<button class="btn" data-a="dxDcEdit" data-id="${esc(a.id)}">${dxi('edit')}${t.edit}</button><button class="btn dx-danger" data-a="dxDcDelete" data-id="${esc(a.id)}">${dxi('trash')}${T.c.delete}</button>`})}${tabs(t.tabs,tab,'dxDcTab')}<div class="dx-dcbody">${body}</div></div>`;
}
export function pageConsole(){
 const p=params();
 return p.app?detail(p.app):landing();
}

// ---------- tab of an object type (Ontology Manager) ----------
export function apiTab(x){
 const apps=appsUsing(x.id),acts=M().actions.filter(a=>a.type===x.id);
 return `${head(t.tabApi,{icon:'link',sub:t.typeSub,actions:`<button class="btn" data-a="dxDcAddType" data-value="${esc(x.id)}">${dxi('plus')}${t.addToApp}</button><a class="btn" href="#/developer-console">${dxi('link')}${t.openConsole}</a>`})}<div class="dx-inrow"><small>${t.usedBy}</small>${apps.length?apps.map(a=>`<a class="dx-chip" href="#/developer-console?app=${esc(a.id)}">${esc(a.name)}</a>`).join(''):`<span class="dx-mute">—</span>`}</div>${apiPanel([x],acts)}`;
}

// ---------- tab of an agent (Agent Studio, F-AG12) ----------
export function agentApiTab(ag){
 const o=agentOp(ag);
 return `<h5 class="dx-mute">${t.agentApi.h}</h5><p class="dx-mute">${t.agentApi.sub}</p>${ag.st==='Published'?'':`<div class="dx-banner info">${dxi('warn')}<span>${t.agentApi.notPub}</span></div>`}<div class="dx-route">${verb(o.verb)}<code>${esc(o.path)}</code></div>${langTabs()}${codeBox(t.langs.find(l=>l[0]===C().lang)?.[1]||'',agentCode(C().lang,ag))}<h5 class="dx-mute">${t.agentApi.resp}</h5>${codeBox('JSON',JSON.stringify(o.resp,null,2))}<a class="btn dx-sm" href="#/developer-console">${dxi('link')}${t.agentApi.open}</a>`;
}

// ---------- "Open in..." menu (DAT-10 registry): opens the API reference of an application that uses the type, or of the app itself ----------
registerOpenIn({id:'dev-console',label:t.openConsole,icon:'link',kinds:['type','app'],order:62,
 href:(kind,id)=>{
  if(kind==='type'){const a=appsUsing(id)[0];return a?`#/developer-console?${new URLSearchParams({app:a.id})}`:null;}
  return appById(id)?`#/developer-console?${new URLSearchParams({app:id})}`:null;
 }});
