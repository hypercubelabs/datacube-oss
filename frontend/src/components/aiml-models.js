// Insulated presentation model: fixed metadata, no identity, adapter or storage.
import {phrase} from '../core/i18n.js';
import {esc,mi,dialogShell} from './ml-kit.js';
import {listPage} from '../pages/models-list.js';
import builtin from '../core/models-builtin.json';
import '../styles/pages/aiml-models.css';

const rows=builtin.rows.slice(0,25).map(([name,,creator],i)=>({id:'example-model-'+i,name,location:'system.ai',owner:'System user',updatedAt:'2026-10-28T12:00:00Z',createdAt:'2026-10-01T12:00:00Z',tags:[{key:'model_creator',value:creator||'meta'},{key:'model_family',value:'llama'}],description:'',canEdit:false}));
const ids=new Set(rows.map(r=>r.id));
export const newModelDemoState=()=>({id:'',version:'',panel:'overview',signature:'inputs',query:'',filterPanel:false,mine:false,certified:false,deprecated:false,location:'',sort:'modified',view:'list',hideCols:[],favs:{},peek:'',menu:'',menuQuery:'',dialog:false,name:''});
export function enterModelDemo(s,p){s.id=ids.has(p.id)?p.id:'';s.version=s.id&&['1','2'].includes(p.version)?p.version:'';s.panel=['overview','details','permissions','lineage','artifacts','traces'].includes(p.panel)?p.panel:'overview';s.menu='';s.dialog=false;}
const href=(s,extra={})=>'#/models?'+new URLSearchParams({...(s.id?{id:s.id}:{}),...extra});
const btn=(text,extra='')=>`<button type="button" class="btn" disabled ${extra}>${text}</button>`;
const table=(heads,body)=>`<div class="amd-table" tabindex="0"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
function detail(s,empty){
 const r=rows.find(r=>r.id===s.id),version=Boolean(s.version),tabs=version?['overview','lineage','artifacts','traces']:['overview','details','permissions','policies','lineage'];
 const title=esc(r.name)+(version?' version '+s.version:'');
 const description=`<section class="amd-description"><h4>${phrase`Description`} ${btn('✎',`aria-label="${phrase`Edit description`}"`)}</h4>${version?`<p>${phrase`No description`}</p>`:`<h2>${esc(r.name)}</h2><p>${phrase`No description`}</p>${btn('Show more')}`}</section>`;
 const activity=`<section class="amd-card"><h4>${phrase`Activity log`}</h4><p>Activity logs capture updates from deployment jobs.</p>${table(version?['Time','Log']:['Time','Version','Log'],'<tr><td colspan="3" class="amd-empty">No log entries</td></tr>')}</section>`;
 const versions=`<section class="amd-card"><h4>${phrase`Versions`}</h4>${table(['Status','Version','Tags','Aliases','Deployment job status','Active endpoints','Comment'],empty?`<tr><td colspan="7" class="amd-empty">${phrase`No versions`}</td></tr>`:[2,1].map(n=>`<tr><td class="amd-ready">✓</td><td><a href="${href(s,{version:String(n)})}">${phrase`Version`} ${n}</a></td><td>${btn('Add tags')}</td><td>${n===2?'<span class="amd-tag">Champion</span>':btn('Add alias')}</td><td></td><td></td><td></td></tr>`).join(''))}</section>`;
 const signature=`<section class="amd-card"><h4>${phrase`Model Version Signature`}</h4><nav class="amd-tabs" role="tablist" aria-label="Signature">${['inputs','outputs'].map(k=>`<button role="tab" aria-selected="${s.signature===k}" data-a="mdSignature" data-value="${k}">${k==='inputs'?'Inputs':'Outputs'}</button>`).join('')}</nav>${table(['Name','Type'],(s.signature==='inputs'?[['messages','array'],['temperature','double'],['max_tokens','long'],['stop','array'],['n','long'],['stream','boolean'],['top_p','double']]:[['choices','array'],['usage','object']]).map(([name,type])=>`<tr><td>${name}</td><td>${type}</td></tr>`).join(''))}</section>`;
 const about=version?`<h4>${phrase`About this model version`}</h4><dl><dt>${phrase`Created by`}</dt><dd>${phrase`System user`}</dd><dt>${phrase`Created at`}</dt><dd>Oct 28, 2026, 09:00 AM</dd><dt>${phrase`Last modified`}</dt><dd>Oct 28, 2026, 09:00 AM</dd><dt>Status</dt><dd>${phrase`Ready`}</dd><dt>${phrase`Source run`}</dt><dd>${phrase`None`}</dd></dl><h4>${phrase`Active serving endpoints`}</h4><p>Model version not currently served</p><h4>${phrase`Aliases`}</h4>${s.version==='2'?'<span class="amd-tag">Champion</span>':''} ${btn('Add alias')}`:`<h4>${phrase`About this model`}</h4><p>Owner　System user</p>`;
 let body=description+(version?activity+signature:versions+activity);
 if(s.panel==='details')body=`<h4>${phrase`Details`}</h4><dl><dt>${phrase`Model name`}</dt><dd>${esc(r.name)}</dd><dt>${phrase`Full name`}</dt><dd>system.ai.${esc(r.name)}</dd><dt>${phrase`Owner`}</dt><dd>${phrase`System user`}</dd></dl>`;
 if(s.panel==='permissions')body=table(['Principal','Privileges'],`<tr><td>${phrase`account users`}</td><td>EXECUTE</td></tr>`);
 if(['lineage','artifacts','traces'].includes(s.panel))body=`<div class="amd-empty">${phrase`No`} ${s.panel} to display</div>`;
 return `<section class="amd"><aside class="amd-catalog"><h3>Catalog</h3><div class="amd-cat-controls">${btn('Focus: ON')} ${btn('Refresh catalog')}</div><input placeholder="${phrase`Type to search`}" disabled aria-label="Search catalog"><p>⌄ My organization</p><p>　⌄ system</p><p>　　⌄ ai</p><p>　　　⌄ Models (${rows.length})</p><nav aria-label="${phrase`Catalog models`}">${rows.map(x=>`<a href="${href(s,{id:x.id})}" aria-current="${x.id===s.id?'page':'false'}">${mi('dModel')}${esc(x.name)}</a>`).join('')}</nav></aside><div class="amd-main"><nav class="amd-crumb"><a href="#/models">Catalog Explorer</a> › system › ai ${version?`› <a href="${href(s)}">${esc(r.name)}</a>`:''}</nav><header class="amd-head"><h2>${mi('dModel')}${title}</h2><span class="spacer"></span>${btn('Actions')}${btn(version?'Copy this version':'Share')}${version?'':btn('Serve this model')}</header><nav class="amd-tabs" role="tablist" aria-label="${phrase`Model details`}">${tabs.map(k=>k==='policies'?`<button role="tab" disabled>${phrase`Policies`}</button>`:`<a role="tab" aria-selected="${s.panel===k}" href="${href(s,{...(s.version?{version:s.version}:{}),panel:k})}">${k[0].toUpperCase()+k.slice(1)}</a>`).join('')}</nav><div class="amd-layout"><div>${body}</div><aside class="amd-about">${about}<h4>Tags</h4>${r.tags.map(t=>`<p><span class="amd-tag">${esc(t.key)}: ${esc(t.value)}</span></p>`).join('')}${btn('Add/Edit tags')}<h4>${phrase`Deployment job`}</h4><p>To manage the model lifecycle, link a deployment job.</p>${btn('Connect deployment job')}</aside></div></div></section>`;
}
const controls={buttons:new Set(['mrFilters','mrMenu','mrMenuClose','mrPickSort','mrPickView','mrColMenu','mrColToggle','mrToggle','mrClear','mrPeek','mrPeekClose','mrNew','mrDialogClose','mrFav','mdSignature']),inputs:new Set(['mrQuery','mrFilter','mdName']),href:h=>/^#\/models(?:\?|$)/.test(h)};
export function renderModelDemo(s,empty,seal){
 s=s||newModelDemoState();if(s.id)return seal(detail(s,empty),controls);
 let items=empty||s.mine||s.certified||s.deprecated?[]:rows.filter(r=>r.name.toLowerCase().includes(s.query.toLowerCase()));
 if(s.sort==='name')items=items.toSorted((a,b)=>a.name.localeCompare(b.name));
 let html=listPage({...s,status:'ready',demoWorkspace:true,canCreate:true,items,visibleItems:items,locations:['system.ai'],domains:[],page:1,pages:1,listHref:'#/models'});
 if(s.peek)html=html.replace('<div class="mdl-peek-title"><a>',`<div class="mdl-peek-title"><a href="#/models?id=${s.peek}">`);
 if(s.dialog)html+=dialogShell({title:'Create model',cls:'exl-small',close:'mrDialogClose',body:`<label class="mlk-label" for="md-name">${phrase`Model name`}</label><input id="md-name" class="gwk-input" placeholder="Enter model name" aria-label="${phrase`Model name`}" value="${esc(s.name)}" data-in="mdName">`,foot:btn('Create')});
 return seal(html,controls);
}
export function modelDemoAction(s,el){
 const a=el.dataset.demoA,k=el.dataset.key;
 if(['mrMenu','mrColMenu'].includes(a)){s.menu=s.menu===(el.dataset.menu||'cols')?'':el.dataset.menu||'cols';const b=el.getBoundingClientRect();s.menuPos={top:Math.min(b.bottom+4,innerHeight-270),left:Math.max(8,Math.min(b.left,innerWidth-310))};}
 else if(a==='mrFilters')s.filterPanel=!s.filterPanel;
 else if(a==='mrMenuClose')s.menu='';
 else if(a==='mrPickSort'){s.sort=el.dataset.value;s.menu='';}
 else if(a==='mrPickView'){s.view=el.dataset.value;s.menu='';}
 else if(a==='mrColToggle'&&k!=='name')s.hideCols=s.hideCols.includes(k)?s.hideCols.filter(x=>x!==k):[...s.hideCols,k];
 else if(a==='mrToggle'&&['mine','certified'].includes(k))s[k]=!s[k];
 else if(a==='mrClear')s.query='';
 else if(a==='mrPeek')s.peek=ids.has(el.dataset.id)?el.dataset.id:'';
 else if(a==='mrPeekClose')s.peek='';
 else if(a==='mrFav')s.favs={...s.favs,[el.dataset.id]:!s.favs[el.dataset.id]};
 else if(a==='mrNew')s.dialog=true;
 else if(a==='mrDialogClose')s.dialog=false;
 else if(a==='mdSignature')s.signature=el.dataset.value==='outputs'?'outputs':'inputs';
 else return false;return true;
}
export function modelDemoInput(s,el){const k=el.dataset.demoIn;if(k==='mrQuery')s.query=el.value.slice(0,256);else if(k==='mdName')s.name=el.value.slice(0,128);else if(k==='mrFilter'&&['mine','certified','deprecated','location'].includes(el.dataset.key))s[el.dataset.key]=el.type==='checkbox'?el.checked:el.value;else return false;return true;}
