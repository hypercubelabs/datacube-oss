import {phrase, t as tr, agoText} from '../core/i18n.js';
// Models (Regiistered Models): Datacube Catalog list, filter panel, menus and detail panel in the reference design (/ml/models).
import {esc,mi,dialogShell,floatMenu} from '../components/ml-kit.js';
import {skeleton} from '../shell/skeletons.js';
import {modelsText as mt} from '../components/models-strings.js';
import {intlLocale} from '../core/i18n.js';

const dis=v=>v?'disabled':'';
export const narrow=()=>typeof innerWidth==='number'&&innerWidth<768;
export const viewOf=u=>u.view==='detail'?'detail':'list';
export const COLS=[['name',phrase('Name')],['location',phrase('Location')],['modified',phrase('Modified')],['owner',phrase('Owner')],['tags',phrase('Tags')]];
const FR={name:'311.5fr',location:'213fr',modified:'163.8fr',owner:'163.8fr',tags:'213fr'};
export const gridOf=cols=>`${cols.map(k=>FR[k]).join(' ')} 56px`;
const SORTS=[['relevance',phrase('Relevance')],['name',phrase('Name')],['modified',phrase('Modified')]];
export function ago(iso){
 const ms=Date.now()-Date.parse(iso);if(!(ms>=0))return '—';
 const m=Math.floor(ms/60000);if(m<1)return phrase('Just now');if(m<60)return agoText(m,'minute');
 const h=Math.floor(m/60);if(h<24)return agoText(h,'hour');
 const d=Math.floor(h/24);return agoText(d,'day');
}
const full=iso=>{const d=new Date(iso);if(!Number.isFinite(d.getTime()))return '—';return d.toLocaleString(intlLocale(),{month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'}).replace(' at ',', ');};

const cbx=on=>`<span class="ftl-cb ${on?'on':''}" aria-hidden="true">${on?mi('checkMark'):''}</span>`;
const chip=t=>`<span class="mdl-chip" title="${esc(t.key)}: ${esc(t.value)}">${mi('mTagKey','k')}<span class="kk">${esc(t.key)}</span><span class="cc">:</span><span class="vv">${esc(t.value)}</span></span>`;

function cell(r,k,u){
 if(k==='name')return `<div class="gwk-td" role="cell"><span class="mdl-name"><span class="mdl-tile">${mi('mTile')}</span>${u.trash||r.builtin?`<a role="link" tabindex="0" data-a="mrPeek" data-id="${esc(r.id)}">${esc(r.name)}</a>`:`<a href="${esc(u.listHref)}${u.listHref.includes('?')?'&':'?'}id=${encodeURIComponent(r.id)}">${esc(r.name)}</a>`}</span></div>`;
 if(k==='location')return `<div class="gwk-td" role="cell"><span class="mdl-loc">${mi('mLoc')}<span>${esc(r.location)}</span></span></div>`;
 if(k==='modified')return `<div class="gwk-td" role="cell"><span>${ago(r.updatedAt)}</span></div>`;
 if(k==='owner')return `<div class="gwk-td" role="cell"><span class="mdl-loc">${mi('mOwner')}<span>${esc(r.owner)}</span></span></div>`;
 const tags=r.tags||[];
 return `<div class="gwk-td" role="cell">${tags.length?`<span class="mdl-tags">${chip(tags[0])}${tags.length>1?`<span class="mdl-more">+${tags.length-1}</span>`:''}</span>`:''}</div>`;
}
function tail(r,u){
 if(u.trash)return `<div class="gwk-td gwk-act" role="cell"><button type="button" class="gwk-linkbtn" data-a="mrRestore" data-id="${esc(r.id)}" ${dis(!r.canEdit)}>${phrase`Restore`}</button></div>`;
 return `<div class="gwk-td gwk-act" role="cell"><button type="button" class="mdl-rb" data-a="mrFav" data-id="${esc(r.id)}" aria-label="${phrase`Favorite`}" aria-pressed="${!!u.favs?.[r.id]}">${mi(u.favs?.[r.id]?'starOn':'starOff')}</button><button type="button" class="mdl-rb" data-a="mrPeek" data-id="${esc(r.id)}" aria-label="${phrase`Preview`}">${mi('mHover2')}</button></div>`;
}

const descOf=r=>{if(r.descText)return `<div class="mdl-card-desc"><h5>${esc(r.descHeading||r.name)}</h5><p>${esc(r.descText).replace(esc(r.name),`<code>${esc(r.name)}</code>`)}</p></div>`;return `<div class="mdl-card-desc one"><p>${esc(r.description||'')}</p></div>`;};
function cards(u){
 const rows=u.visibleItems||[];
 if(!rows.length)return `<div class="mlk-empty"><div>${phrase`No models match these filters.`}</div></div>`;
 return `<div class="mdl-cards" data-keep="mr-results" tabindex="0" aria-label="${phrase`Registered models results`}">${rows.map(r=>`<article class="mdl-card"><button type="button" class="mdl-prevbtn" data-a="mrPeek" data-id="${esc(r.id)}">${phrase`Preview`}</button><div class="mdl-crow t">${mi('dModel')}${u.trash||r.builtin?`<a role="link" tabindex="0" data-a="mrPeek" data-id="${esc(r.id)}">${esc(r.name)}</a>`:`<a href="${esc(u.listHref)}${u.listHref.includes('?')?'&':'?'}id=${encodeURIComponent(r.id)}">${esc(r.name)}</a>`}</div><div class="mdl-crow i">${mi('dLoc')}<a>${esc(r.location)}</a></div><div class="mdl-crow i">${mi('dClock')}<span>${phrase`Modified`}</span><span>${ago(r.updatedAt)}</span></div>${descOf(r)}<div class="mdl-ctags">${(r.tags||[]).map(t=>`<span class="mdl-chip big">${mi('mTagKey','k')}<span class="kk">${esc(t.key)}</span><span class="cc">:</span><span class="vv">${esc(t.value)}</span></span>`).join('')}</div></article>`).join('')}</div>`;
}
function table(u){
 const cols=COLS.map(c=>c[0]).filter(k=>!(u.hideCols||[]).includes(k)),rows=u.visibleItems||[];
 const head=`<div class="gwk-tr" role="row">${cols.map(k=>`<div class="gwk-th rs" role="columnheader"><span>${COLS.find(c=>c[0]===k)[1]}</span></div>`).join('')}<div class="gwk-th mdl-colh" role="columnheader"><button type="button" class="mdl-rb" data-a="mrColMenu" aria-label="${phrase`Select columns`}" aria-expanded="${u.menu==='cols'}">${mi('mCols')}</button></div></div>`;
 if(!rows.length)return `<div class="gwk-table" style="--cols:${gridOf(cols)}" role="table" aria-label="${phrase`Registered models results`}">${head}<div class="mlk-empty"><div>${phrase`No models match these filters.`}</div></div></div>`;
 return `<div class="gwk-table" style="--cols:${gridOf(cols)}" role="table" aria-label="${phrase`Registered models results`}" data-keep="mr-results" tabindex="0">${head}${rows.map(r=>`<div class="gwk-tr ${u.peek===r.id?'sel':''}" role="row">${cols.map(k=>cell(r,k,u)).join('')}${tail(r,u)}</div>`).join('')}</div>`;
}

const section=(title,body)=>`<div class="mdl-sec"><button type="button" class="mdl-sec-h" aria-expanded="true">${title}${mi('pChevUp')}</button>${body}</div>`;
function filterSections(u){
 const locs=u.locations||[],dq=(u.domainQuery||'').toLowerCase(),doms=(u.domains||[]).filter(d=>!dq||d.toLowerCase().includes(dq)),tags=u.tagKeys||[];
 const check=(key,on,value,icon,label)=>`<label class="mdl-chk">${cbx(on)}<input type="checkbox" class="sr-only" data-in="mrFilter" data-key="${key}" ${value===undefined?'':`value="${esc(value)}"`} ${on?'checked':''}>${icon?`<span class="mdl-chk-ico">${mi(icon)}</span>`:''}<span>${esc(label)}</span></label>`;
 const me=u.meEmail?tr('ml.models.meEmail',{email:u.meEmail}):tr('ml.models.me');
 return `${section(phrase('Owner'),`<span class="mdl-inp"><input type="text" placeholder="${phrase`Search users`}" aria-label="${phrase`Search users`}" value="${esc(u.ownerQuery||'')}" data-in="mrOwnerQuery" data-focus="mr-owner-query"></span>${(u.ownerOptions||[]).map(p=>check('owner',u.owner===p.id,p.id,'pPerson',p.label)).join('')}${check('mine',u.mine,undefined,'pPerson',me)}`)}${section(phrase('Location'),`<label class="mdl-sel"><span class="${u.location?'':'ph'}">${esc(u.location||phrase('Select location'))}</span>${mi('pSelChev')}<select aria-label="${phrase`Select location`}" data-in="mrFilter" data-key="location" data-focus="mr-filter-location"><option value="">${phrase`Select location`}</option>${locs.map(l=>`<option value="${esc(l)}" ${u.location===l?'selected':''}>${esc(l)}</option>`).join('')}</select></label>`)}${section(phrase('Status'),`<label class="mdl-chk">${cbx(u.certified)}<input type="checkbox" class="sr-only" data-in="mrFilter" data-key="certified" ${u.certified?'checked':''}><span class="mdl-chk-ico">${mi('pCert2')}</span><span>${phrase`Certified`}</span></label><label class="mdl-chk">${cbx(u.deprecated)}<input type="checkbox" class="sr-only" data-in="mrFilter" data-key="deprecated" ${u.deprecated?'checked':''}><span class="mdl-chk-ico">${mi('pDep')}</span><span>${phrase`Deprecated`}</span></label>`)}${section(phrase('Tags'),`<label class="mdl-sel"><span class="${u.tag?'':'ph'}">${esc(u.tag||phrase('Search tags'))}</span>${mi('pSelChev')}<select aria-label="${phrase`Search tags`}" data-in="mrFilter" data-key="tag" data-focus="mr-filter-tag"><option value="">${phrase`Search tags`}</option>${tags.map(k=>`<option value="${esc(k)}" ${u.tag===k?'selected':''}>${esc(k)}</option>`).join('')}</select></label>`)}${section(phrase('Domains'),`<span class="mdl-inp"><input type="text" placeholder="${phrase`Search ${(u.domains||[]).length} Domains`}" aria-label="${phrase`Search domains`}" value="${esc(u.domainQuery||'')}" data-in="mrDomainQuery" data-focus="mr-domain-query"></span>${doms.map(d=>check('domain',u.domain===d,d,'',d)).join('')}`)}`;
}
const filterPanel=u=>`<aside class="mdl-filters" aria-label="${phrase`Filters`}">${filterSections(u)}</aside>`;

function menus(u){
 if(u.menu==='domain'){const q=(u.menuQuery||'').toLowerCase(),opts=(u.domains||[]).filter(d=>!q||d.toLowerCase().includes(q));return floatMenu({label:phrase('Domain'),close:'mrMenuClose',cls:'mdl-dom',pos:u.menuPos,items:`<div class="ftl-pop-search"><span class="ftl-pop-field mdl-dom-f">${mi('mSearch')}<input type="text" placeholder="${phrase`Search`}" aria-label="${phrase`Search domains`}" value="${esc(u.menuQuery||'')}" data-in="mrMenuQuery" data-focus="mr-menu-query"></span></div>${opts.length?opts.map(d=>`<button type="button" role="option" aria-selected="${u.domain===d}" data-a="mrPickDomain" data-value="${esc(d)}">${esc(d)}</button>`).join(''):`<div class="mdl-none">${phrase`No results found`}</div>`}`});}
 if(u.menu==='sort')return floatMenu({label:phrase('Sort'),close:'mrMenuClose',cls:'mdl-sortm',pos:u.menuPos,items:SORTS.map(([k,l])=>`<button type="button" role="menuitemradio" aria-checked="${u.sort===k}" data-a="mrPickSort" data-value="${k}"><span class="chk">${u.sort===k?mi('sortMod'):''}</span>${l}</button>`).join('')});
 if(u.menu==='view')return floatMenu({label:phrase('View##verb'),close:'mrMenuClose',cls:'mdl-viewm',pos:u.menuPos,items:[['list',phrase('List'),'lList'],['detail',phrase('Detail'),'lDetail']].map(([k,l,ic])=>`<button type="button" role="menuitemradio" aria-checked="${viewOf(u)===k}" data-a="mrPickView" data-value="${k}"><span class="chk">${viewOf(u)===k?mi('lCheck'):''}</span>${mi(ic)}${l}</button>`).join('')});
 if(u.menu==='cols')return floatMenu({label:phrase('Select columns'),close:'mrMenuClose',cls:'exl-cols-menu',pos:u.menuPos,items:COLS.map(([k,l])=>{const on=!(u.hideCols||[]).includes(k);return `<button type="button" role="menuitemcheckbox" aria-checked="${on}" data-a="mrColToggle" data-key="${k}" ${k==='name'?'disabled':''}><span class="chk">${on?mi('checkMark'):''}</span>${l}</button>`;}).join('')});
 return '';
}

function panel(u){
 const r=(u.items||[]).find(x=>x.id===u.peek)||(u.visibleItems||[]).find(x=>x.id===u.peek);if(!r)return '';
 const tags=r.tags||[],href=u.trash||r.builtin?'':` href="${esc(u.listHref)}${u.listHref.includes('?')?'&':'?'}id=${encodeURIComponent(r.id)}"`;
 // Permissions: a model follows the grants of its Catalog schema (DAT-248, E6-23); the panel lists them as the server gives them.
 const grants=u.peekGrants||[],perms=u.peekPerms==='loading'?`<div class="mdl-none">${esc(tr('ml.models.permissionsLoading'))}</div>`:u.peekPerms==='error'?`<div class="mdl-none">${esc(tr('ml.models.permissionsHidden'))}</div>`:grants.length?grants.map(g=>`<div class="mdl-perm"><span>${esc(g.principal)}</span><span class="mdl-tag-ex">${esc(g.level)}</span></div>`).join(''):u.peekPerms==='ready'?`<div class="mdl-none">${esc(tr('ml.models.permissionsNone'))}</div>`:'';
 return `<aside class="mdl-peek" aria-label="${phrase`Model details`}"><header><h4>${phrase`Model details`}</h4><button type="button" class="mdl-rb" data-a="mrPeekClose" aria-label="${phrase`Close`}">${mi('modalClose')}</button></header><div class="mdl-peek-title"><a${href}>${esc(r.name)}</a><button type="button" class="mdl-rb" data-a="mrFav" data-id="${esc(r.id)}" aria-label="${phrase`Favorite`}" aria-pressed="${!!u.favs?.[r.id]}">${mi(u.favs?.[r.id]?'starOn':'starOff')}</button></div><div class="mdl-peek-sub">${esc(r.location)}.${esc(r.name)}</div><div class="mdl-peek-sec first"><h4>${phrase`About`}</h4><dl><dt>${phrase`Type`}</dt><dd>${phrase`model`}</dd><dt>${phrase`Owner`}</dt><dd>${esc(r.owner)}</dd><dt>${phrase`Created`}</dt><dd>${full(r.createdAt||r.updatedAt)}</dd><dt>${phrase`Updated`}</dt><dd>${ago(r.updatedAt)}</dd></dl></div><div class="mdl-peek-sec"><h4>${phrase`Description`}</h4><p>${esc(r.description||phrase('No description.'))}</p></div><div class="mdl-peek-sec"><h4>${phrase`Tags`}</h4>${tags.length?tags.map(t=>`<div class="mdl-ptag"><span class="mdl-chip big">${mi('mTagKey','k')}<b>${esc(t.key)}</b><span class="cc">:</span>${esc(t.value)}</span></div>`).join(''):`<div class="mdl-none">${phrase`No tags`}</div>`}</div><div class="mdl-peek-sec"><h4>${phrase`Permissions`}</h4>${perms}<a class="mdl-manage" role="link" tabindex="0" data-a="mrManage" data-id="${esc(r.id)}">${phrase`Manage`}</a></div></aside>`;
}

function unity(u){
 const pills=`<div class="mdl-pills"><button type="button" class="mdl-pill fil ${u.filterPanel?'on':''}" data-a="mrFilters" aria-label="${phrase`Show all filters`}" aria-expanded="${u.filterPanel}">${mi('mFilter')}</button><button type="button" class="mdl-pill combo ${u.domain?'on':''}" data-a="mrMenu" data-menu="domain" aria-haspopup="listbox" aria-expanded="${u.menu==='domain'}" aria-label="${phrase`Domain filter`}"><span>${esc(u.domain||phrase('Domain'))}</span>${mi('mChev')}</button><button type="button" class="mdl-pill tog ${u.mine?'on':''}" role="checkbox" aria-checked="${u.mine}" data-a="mrToggle" data-key="mine"><span class="t">${phrase`Owned by me`}</span></button><button type="button" class="mdl-pill tog ${u.certified?'on':''}" role="checkbox" aria-checked="${u.certified}" data-a="mrToggle" data-key="certified">${mi('mCert')}<span class="t">${phrase`Certified`}</span></button><span class="mdl-pn"><button type="button" class="mdl-pnb" data-a="mrPillsNext" aria-label="${phrase`More filters`}">${mi('next')}</button></span></div>`;
 let body;
 if(u.status==='loading')body=skeleton(phrase('Loading registered models'));
 else if(u.status==='error')body=`<div class="mlk-empty"><p role="alert">${esc(u.error)}</p><button type="button" class="btn" data-a="mrRetry">${phrase`Try again`}</button></div>`;
 else body=viewOf(u)==='detail'?cards(u):table(u);
 const sortLabel=(SORTS.find(s=>s[0]===u.sort)||SORTS[2])[1];
 const heading=`<div class="mdl-lh"><h3>${phrase`All Datacube Catalog models`}</h3><span class="mdl-lh-r"><button type="button" class="mdl-fb" data-a="mrFeedback">${mi('mFb')}${phrase`Send feedback`}</button><button type="button" class="mdl-sel2" data-a="mrMenu" data-menu="sort" aria-haspopup="menu" aria-expanded="${u.menu==='sort'}" ><span>${sortLabel}</span>${mi('mChev')}</button><button type="button" class="mdl-sel2 view" data-a="mrMenu" data-menu="view" aria-haspopup="menu" aria-expanded="${u.menu==='view'}">${mi(viewOf(u)==='detail'?'lDetail':'lList')}<span>${viewOf(u)==='detail'?phrase('Detail'):phrase('List')}</span>${mi('mChev')}</button></span></div>`;
 return `${pills}<div class="mdl-div"></div><div class="mdl-list ${u.filterPanel&&!narrow()?'withf':''}">${u.filterPanel&&!narrow()?filterPanel(u):''}<div class="mdl-pane"><div class="mdl-scroll">${heading}${body}</div></div></div>`;
}

export function listPage(u){
 const head=`<div class="mdl-head"><h2>${phrase`Registered Models`}</h2>${u.liveModels?`<span class="spacer"></span><button class="btn" data-models-a="showTrash" aria-pressed="${!!u.trash}">${u.trash?tr('ml.trashExit'):mt.showTrash}</button><button class="btn primary mdl-create" data-a="mrNew" ${dis(!u.canCreate||u.trash)}>${mt.create}</button>`:''}<span class="mdl-sub">${phrase`Share and serve machine learning models.`} <a href="https://datacube.hypercubelabs.xyz/docs/features/models-and-ai-gateway/" target="_blank" rel="noreferrer noopener">${phrase`Learn more`}${mi('mExt','sm')}</a></span></div>`;
 // DAT-248 (E6-23): only the Datacube Catalog registry stays, as in the reference product; the Workspace Model Registry tab is gone.
 const tabs=`<div class="mdl-tabs"><nav class="gwk-tabs" aria-label="${phrase`Registry`}"><ul role="tablist"><li class="on"><a role="tab" href="#/models" aria-selected="true" data-focus="mr-tab-unity">Datacube Catalog</a></li></ul></nav></div>`;
 const search=`<div class="mdl-search"><span class="mdl-search-in">${mi('mSearch')}<input type="text" aria-label="${phrase`Search Datacube Catalog models...`}" placeholder="${phrase`Search Datacube Catalog models...`}" value="${esc(u.query)}" data-in="mrQuery" data-focus="mr-query">${u.query?`<button type="button" class="mdl-x" data-a="mrClear" aria-label="${phrase`Clear search`}">${mi('xBlue')}</button>`:'<span class="mdl-xph"></span>'}</span></div>`;
 const pg=u.status==='ready'?`<nav class="mdl-pager" aria-label="${phrase`Model result pages`}"><button type="button" class="btn mlk-pbtn off" data-a="mrPage" data-value="${u.page-1}" ${dis(u.page<=1)}>${mi('prev','pi')}${phrase`Previous`}</button><button type="button" class="btn mlk-pbtn nx" data-a="mrPage" data-value="${u.page+1}" ${dis(u.page>=u.pages)}>${phrase`Next`}${mi('next','ni')}</button></nav>`:'';
 const fdlg=narrow()&&u.filterPanel?dialogShell({title:phrase('Filters'),cls:'mdl-fdlg',close:'mrFilters',body:filterSections(u),foot:`<button type="button" class="btn primary" data-a="mrFilters">${phrase`See results`}</button>`}):'';
 return `<section class="mdl ${u.peek?'peeking':''}" aria-label="${phrase`Registered Models`}"><div class="mdl-col">${head}${u.liveModels&&u.trash?`<p class="mdl-sub" role="status">${esc(tr('ml.trashShowing'))}</p>`:''}${tabs}${u.notice?`<p class="exl-notice mdl-notice" role="status">${esc(u.notice)}</p>`:''}${search}${unity(u)}${pg}</div>${u.peek&&viewOf(u)!=='detail'?panel(u):''}${menus(u)}${fdlg}</section>`;
}

export function listDialog(u){
 const d=u.dialog;if(!d)return '';
 const cancel=(t=phrase('Cancel'))=>`<button type="button" class="btn" data-a="mrDialogClose">${t}</button>`;
 const err=d.error?`<p class="mlk-error" role="alert">${esc(d.error)}</p>`:'';
 if(d.kind==='new')return dialogShell({title:phrase('Create model'),cls:'exl-small',close:'mrDialogClose',body:`<div class="mlk-field g8"><label class="mlk-label" for="mr-dlg-name">${phrase`Model name`}</label><input id="mr-dlg-name" class="gwk-input" maxlength="128" value="${esc(d.name)}" data-in="mrDialogField" data-key="name" data-focus="mr-dialog-name"></div><p class="mlk-help ftl-help">Use letters, digits and underscores; start with a letter or underscore.</p><div class="mlk-field g8 mdl-two"><div><label class="mlk-label" for="mr-dlg-cat">${phrase`Catalog`}</label><input id="mr-dlg-cat" class="gwk-input" maxlength="128" value="${esc(d.catalog)}" data-in="mrDialogField" data-key="catalog" data-focus="mr-catalog"></div><div><label class="mlk-label" for="mr-dlg-sch">${phrase`Schema`}</label><input id="mr-dlg-sch" class="gwk-input" maxlength="128" value="${esc(d.schema)}" data-in="mrDialogField" data-key="schema" data-focus="mr-schema"></div></div><p class="mlk-help ftl-help">Location labels do not create or bind Catalog objects.</p>${err}`,foot:`${cancel()}<button type="button" class="btn primary" data-a="mrDialogSave" ${dis(!d.name.trim())}>${phrase`Create`}</button>`});
 if(d.kind==='rename')return dialogShell({title:phrase('Rename'),cls:'exl-small',close:'mrDialogClose',body:`<input class="gwk-input" maxlength="128" aria-label="${phrase`Model name`}" value="${esc(d.name)}" data-in="mrDialogField" data-key="name" data-focus="mr-dialog-name">${err}`,foot:`${cancel(phrase('Close'))}<button type="button" class="btn primary" data-a="mrDialogSave" ${dis(!d.name.trim())}>${phrase`Save`}</button>`});
 if(d.kind==='trash')return dialogShell({title:phrase('Delete model'),cls:'exl-small',close:'mrDialogClose',icon:`<span class="exl-warn">${mi('warn')}</span>`,body:`<div>${phrase`Are you sure you want to delete`} <strong>${esc(d.name)}</strong>? Versions, aliases and stage history move to recoverable Trash.</div>${err}`,foot:`${cancel()}<button type="button" class="btn danger" data-a="mrDialogSave">${phrase`Delete`}</button>`});
 if(d.kind==='info')return dialogShell({title:d.title,cls:'exl-small',close:'mrDialogClose',body:`<div>${esc(d.text||'')}</div>`,foot:cancel(phrase('Close'))});
 return '';
}
