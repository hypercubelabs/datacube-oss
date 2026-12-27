// Features: List (Feature tables and Feature Views), menus and windows in the reference drawing (/feature-store). Detail is in features.js.
import {phrase} from '../core/i18n.js';
import {esc,mi,mraw,ago,dialogShell,floatMenu,gi,pager} from '../components/ml-kit.js';
import {skeleton} from '../shell/skeletons.js';

const dis=v=>v?'disabled':'';
const SORTS=[['relevance',phrase('Relevance')],['popularity',phrase('Popularity')]];
const MODES=[['table',phrase('Feature tables')],['view','Feature Views']];
export const gridOf=trash=>`minmax(50px,1.9fr) minmax(50px,1.3fr) repeat(4,minmax(50px,1fr))${trash?' 96px':''}`;

const cb=on=>`<span class="ftl-cb ${on?'on':''}" aria-hidden="true">${on?mi('checkMark'):''}</span>`;
const combo=({label,action,pop,open,cls='',aria,value=''})=>`<button type="button" class="ftl-combo ${cls}" data-a="${action}" data-pop="${pop}" aria-haspopup="listbox" aria-expanded="${open}" aria-label="${esc(aria||label)}"><span>${esc(label)}${value?` <span class="v">${esc(value)}</span>`:''}</span>${mi('chevCombo')}</button>`;

function table(u){
 const rows=u.visibleItems||[],trash=u.trash;
 const heads=[phrase('Table name'),phrase('Owner'),phrase('Online stores'),phrase('Last written'),phrase('Tags'),phrase('Comment')];
 if(u.kind==='view')heads[0]='Feature View';
 const head=`<div class="gwk-tr" role="row">${heads.map(h=>`<div class="gwk-th rs" role="columnheader"><span>${h}</span></div>`).join('')}${trash?`<div class="gwk-th" role="columnheader"><span class="sr-only">${phrase`Actions`}</span></div>`:''}</div>`;
 if(!rows.length){
  const text=u.emptyFeatureText?esc(u.emptyFeatureText):u.kind==='table'?`${phrase`No feature tables to show. Check the primary key on the source table.`} <a class="ftl-link" href="https://datacube.hypercubelabs.xyz/docs/features/permissions-and-policies/" target="_blank" rel="noopener noreferrer">${phrase`Learn more`}${mi('extSm','sm')}</a> ${phrase`about selecting a source and its key columns.`}`:phrase('No feature views to display.');
  return `<div class="gwk-table" style="--cols:${gridOf(trash)}" role="table" aria-label="${phrase`Feature tables results`}">${head}<div class="ftl-empty"><span class="ftl-empty-ico" aria-hidden="true">${mraw('emptyFeat')}</span><div class="ftl-empty-text">${text}</div></div></div>`;
 }
 const cell=(v,cls='')=>`<div class="gwk-td ${cls}" role="cell"><span>${v}</span></div>`;
 return `<div class="gwk-table" style="--cols:${gridOf(trash)}" role="table" aria-label="${phrase`Feature tables results`}" data-keep="ft-list" tabindex="0">${head}${rows.map(r=>`<div class="gwk-tr" role="row">${cell(trash?esc(r.name):`<a href="${esc(u.listHref)}${u.listHref.includes('?')?'&':'?'}id=${encodeURIComponent(r.id)}">${esc(r.name)}</a>`)}${cell(`<span class="ftl-owner">${mi('person')}<span>${esc(r.owner)}</span></span>`)}${cell(esc(r.onlineStores.length?r.onlineStores.join(', '):''))}${cell(ago(r.lastWritten||r.updatedAt))}${cell(esc(r.tags.map(t=>t.key+(t.value?': '+t.value:'')).join(', ')))}${cell(esc(r.description||''))}${trash?`<div class="gwk-td" role="cell"><button type="button" class="gwk-linkbtn" data-a="ftRestore" data-id="${esc(r.id)}" ${dis(!r.canEdit)}>${phrase`Restore`}</button></div>`:''}</div>`).join('')}</div>`;
}

function pop(u){
 const p=u.pop;if(!p)return '';
 if(p==='perm')return `<div class="mlk-menu ftl-perm" role="dialog" aria-label="${phrase`Permissions`}" style="top:${u.popPos.top}px;right:${u.popPos.right}px">${phrase`Permissions are governed in the Catalog.`} <a href="https://datacube.hypercubelabs.xyz/docs/features/permissions-and-policies/" target="_blank" rel="noreferrer noopener">${phrase`Learn More`}${mi('extSm','sm')}</a></div><button type="button" class="gwk-menu-scrim" data-a="ftPopClose" tabindex="-1" aria-label="${phrase`Close`}"></button>`;
 const pos=`top:${u.popPos.top}px;left:${u.popPos.left}px`;
 if(p==='sort')return `<div class="mlk-menu ftl-pop ftl-sort" role="listbox" aria-label="${phrase`Sort by`}" style="${pos};width:${u.popPos.width}px">${SORTS.map(([k,l])=>`<button type="button" role="option" aria-selected="${(u.sort==='relevance'?'relevance':'popularity')===k}" data-a="ftPick" data-key="sort" data-value="${k}"><span class="chk">${(u.sort==='relevance'?'relevance':'popularity')===k?mi('checkMark'):''}</span>${l}</button>`).join('')}</div><button type="button" class="gwk-menu-scrim" data-a="ftPopClose" tabindex="-1" aria-label="${phrase`Close`}"></button>`;
 const key=p,opts=(key==='catalog'?u.catalogOptions:u.tagOptions)||[],q=(u.popQuery||'').toLowerCase(),shown=opts.filter(o=>!q||o.toLowerCase().includes(q)),cur=u[key];
 return `<div class="mlk-menu ftl-pop ${key==='catalog'?'ftl-cat':'ftl-tag'}" role="listbox" aria-label="${key==='catalog'?'Catalogs':phrase('Tag')}" style="${pos}"><div class="ftl-pop-search"><span class="ftl-pop-field">${mi('popSearch')}<input type="text" placeholder="${phrase`Search`}" aria-label="${phrase`Search`}" value="${esc(u.popQuery||'')}" data-in="ftPopQuery" data-focus="ft-pop-query"></span></div><div class="ftl-pop-list">${shown.map(o=>`<button type="button" role="option" aria-selected="${cur===o}" data-a="ftPick" data-key="${key}" data-value="${esc(o)}">${key==='catalog'?`${cb(cur===o)}<span class="ftl-pop-ico">${mi('catIcon2')}</span>`:''}<span>${esc(o)}</span></button>`).join('')||`<div class="ftl-pop-none">${phrase`No ${key==='catalog'?phrase('catalogs'):'tags'} found`}</div>`}</div></div><button type="button" class="gwk-menu-scrim" data-a="ftPopClose" tabindex="-1" aria-label="${phrase`Close`}"></button>`;
}

function viewsBody(u){
 if(u.presentationOnly&&u.viewHtml)return u.viewHtml;
 return `<div class="ftl-views"><div class="ftl-vsel"><label class="ftl-vbox"><span class="ftl-vico">${mi('catIcon2')}</span><span class="ph">${phrase`Select a catalog`}</span>${mi('chevCombo')}<select aria-label="${phrase`Select a catalog`}" data-in="ftViewCatalog" data-focus="ft-view-catalog"><option value="">${phrase`Select a catalog`}</option>${(u.catalogOptions||[]).map(c=>`<option value="${esc(c)}" ${u.viewCatalog===c?'selected':''}>${esc(c)}</option>`).join('')}</select></label><label class="ftl-vbox off"><span class="ftl-vico">${mi('schemaIcon')}</span><span class="ph">${phrase`Select a schema`}</span>${mi('chevCombo')}</label></div><div class="ftl-vempty"><span class="ftl-empty-ico big" aria-hidden="true">${mraw('emptySearch')}</span><h3>${phrase`Select a catalog and schema`}</h3><div>${phrase`Choose a catalog and schema above to view the features defined in it.`}</div></div></div>`;
}

export function listPage(u){
 const sortLabel=u.sort==='relevance'?phrase('Relevance'):phrase('Popularity');
 const head=`<header class="ftl-head"><h1 class="ftl-title">${phrase`Features`}<button type="button" class="ftl-feedback" data-a="ftFeedback">${mi('feedback')}${phrase`Send feedback`}</button></h1><span class="gwk-sp"></span><button type="button" class="btn ftl-perm-btn" disabled>${phrase`Permissions`}</button><button type="button" class="ftl-info" data-a="ftPop" data-pop="perm" aria-label="${phrase`Permissions help`}" aria-expanded="${u.pop==='perm'}">${mi('infoPerm')}</button></header>`;
 const modes=`<div class="mlk-seg ftl-modes" role="radiogroup" aria-label="${phrase`Feature mode`}">${MODES.map(([k,l])=>`<button type="button" role="radio" aria-checked="${u.kind===k}" class="${u.kind===k?'on':''}" data-a="ftMode" data-value="${k}">${l}</button>`).join('')}</div>`;
 const alert=u.banner&&u.kind==='table'?`<div class="ftl-alert" role="alert"><span class="ftl-alert-ico">${mi('alertInfo')}</span><div class="ftl-alert-msg">${phrase`Use a primary key to identify each row in a feature table.`} <a class="ftl-link" href="https://datacube.hypercubelabs.xyz/docs/features/permissions-and-policies/" target="_blank" rel="noopener noreferrer">${phrase`Learn more`}${mi('extSm','sm')}</a></div><button type="button" class="ftl-alert-x" data-a="ftDismiss" aria-label="${phrase`Close alert`}">${mi('alertClose')}</button></div>`:'';
 const controls=u.kind==='view'?'':`<div class="ftl-controls"><div class="ftl-search"><span class="ftl-sfield"><input type="text" aria-label="${phrase`Filter by feature table, feature or description`}" placeholder="${phrase`Filter by feature table, feature or description...`}" value="${esc(u.query)}" data-in="ftQuery" data-focus="ft-query"></span><button type="button" class="ftl-sbtn" data-a="ftSearchGo" aria-label="${phrase`Search`}">${mi('searchBtn')}</button></div><div class="mlk-seg ftl-src" role="radiogroup" aria-label="${phrase`Feature catalog source`}"><button type="button" role="radio" aria-checked="true" class="on" data-a="ftSource">Datacube Catalog</button></div>${combo({label:'Catalogs',value:u.catalog,action:'ftPop',pop:'catalog',open:u.pop==='catalog',aria:'Catalogs'})}${combo({label:phrase('Tag'),value:u.tag,action:'ftPop',pop:'tag',open:u.pop==='tag',aria:'Tag'})}<button type="button" class="btn ftl-mine" role="checkbox" aria-checked="${u.mine}" data-a="ftMineToggle">${cb(u.mine)}${phrase`Owned by me`}</button><span class="gwk-sp"></span>${combo({label:phrase('Sort by: ')+sortLabel,action:'ftPop',pop:'sort',open:u.pop==='sort',cls:'ftl-sortbtn',aria:phrase('Sort by')})}</div>`;
 let body;
 if(u.status==='loading')body=skeleton(phrase('Loading feature definitions'));
 else if(u.status==='error')body=`<div class="mlk-empty"><p role="alert">${esc(u.error)}</p><button type="button" class="btn" data-a="ftRetry">${phrase`Try again`}</button></div>`;
 else body=u.kind==='view'?viewsBody(u):table(u);
 const mk=`<div class="ftl-mk"><button type="button" class="gwk-linkbtn" data-a="ftNew" ${dis(!u.canCreate)}>${gi('plus')}${phrase`Create local ${u.kind==='view'?'Feature View':phrase('feature table')}`}</button></div>`;
 const pg=u.kind==='table'&&u.status==='ready'&&(u.visibleItems||[]).length?pager({page:u.page,pages:u.pages,size:u.size||25,action:'ftPage',sizeData:'data-in="ftSize" data-focus="ft-size"',aria:phrase('Feature result pages')}):'';
 return `<section class="gwk ftl" aria-label="${phrase`Features`}">${head}${modes}${u.notice?`<p class="exl-notice" role="status">${esc(u.notice)}</p>`:''}${alert}${controls}${body}${pg}${u.status==='ready'&&!u.presentationOnly?mk:''}${pop(u)}</section>`;
}

export function listDialog(u){
 const d=u.dialog;if(!d)return '';
 const cancel=(t=phrase('Cancel'))=>`<button type="button" class="btn" data-a="ftDialogClose">${t}</button>`;
 const err=d.error?`<p class="mlk-error" role="alert">${esc(d.error)}</p>`:'';
 if(d.kind==='new')return dialogShell({title:'Create feature '+(u.kind==='view'?'view':'table'),cls:'exl-small',close:'ftDialogClose',body:`<div class="mlk-field g8"><label class="mlk-label" for="ft-dlg-name">${phrase`Name`}</label><input id="ft-dlg-name" class="gwk-input" maxlength="128" value="${esc(d.name)}" data-in="ftDialogName" data-focus="ft-dialog-name"></div><p class="mlk-help ftl-help">Starts with a fixed synthetic fixture. Configure a guarded source reference separately; no Catalog table is created.</p>${err}`,foot:`${cancel()}<button type="button" class="btn primary" data-a="ftDialogSave" ${dis(!d.name.trim())}>${phrase`Create`}</button>`});
 if(d.kind==='rename')return dialogShell({title:phrase('Rename'),cls:'exl-small',close:'ftDialogClose',body:`<input class="gwk-input" maxlength="128" aria-label="${phrase`Name`}" value="${esc(d.name)}" data-in="ftDialogName" data-focus="ft-dialog-name">${err}`,foot:`${cancel(phrase('Close'))}<button type="button" class="btn primary" data-a="ftDialogSave" ${dis(!d.name.trim())}>${phrase`Save`}</button>`});
 if(d.kind==='trash')return dialogShell({title:phrase('Delete ')+(u.kind==='view'?'Feature View':'feature table'),cls:'exl-small',close:'ftDialogClose',icon:`<span class="exl-warn">${mi('warn')}</span>`,body:`<div>${phrase`Are you sure you want to delete`} <strong>${esc(d.name)}</strong>? Local receipts move to recoverable Trash; source tables are not affected.</div>${err}`,foot:`${cancel()}<button type="button" class="btn danger" data-a="ftDialogSave">${phrase`Delete`}</button>`});
 if(d.kind==='info')return dialogShell({title:d.title,cls:'exl-small',close:'ftDialogClose',body:`<div>${esc(d.text||'')}</div>`,foot:cancel(phrase('Close'))});
 return '';
}
