import {esc} from '../core/utils.js';
import {skeleton} from '../shell/skeletons.js';
import {personLabel} from '../services/people.js';
import {intlLocale,t} from '../core/i18n.js';

const shortCode=value=>String(value||'').replace(/\s+/g,' ').trim().slice(0,96);
const editable=item=>item?.canEdit!==false;
const sortIcon='<span class="qs-sort" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="sort" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M5 6l3-3 3 3M5 10l3 3 3-3" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg></span>';
const plus='<svg class="qs-plus" viewBox="0 0 56 56" aria-hidden="true"><path d="M25 0h6v56h-6zM0 25h56v6H0z" fill="currentColor"/></svg>';
const day=value=>{const d=new Date(value);return Number.isFinite(d.getTime())?d.toLocaleDateString(intlLocale(),{month:'short',day:'numeric',year:'numeric'}):'';};
const trash='<svg xmlns="http://www.w3.org/2000/svg" class="dc-ic" data-dc="trash" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M2.5 4h11M6 4V2h4v2M4 4l.8 10.5h6.4L12 4" stroke="currentColor" fill="none" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" vector-effect="non-scaling-stroke"/></svg>';
function row(item={}){
 const removed=!!item.deletedAt,canManage=item.canDelete===true,name=esc(item.trigger||'');
 return '<div class="qs-tr'+(removed?' query-snippet-deleted':'')+'" role="row"><span class="qs-td" role="cell">'+(removed?name:'<button class="qs-link" data-a="snippetEdit" data-id="'+esc(item.id)+'"'+(editable(item)?'':' disabled')+'>'+name+'</button>')+'</span><span class="qs-td" role="cell">'+esc(item.description||'')+'</span><span class="qs-td" role="cell"><code title="'+esc(item.code||'')+'">'+esc(shortCode(item.code))+'</code></span><span class="qs-td" role="cell">'+esc(personLabel(item.ownerSubjectId))+'</span><span class="qs-td" role="cell">'+day(item.createdAt)+'</span><span class="qs-act" role="cell">'+(removed?'<button class="text-link" data-a="snippetRestore" data-id="'+esc(item.id)+'"'+(canManage?'':' disabled')+'>'+t('snippets.restore')+'</button>':'<button class="text-link qs-share" data-a="snippetShare" data-id="'+esc(item.id)+'">'+t('snippets.share')+'</button><button class="qs-trash" aria-label="'+t('snippets.delete')+'" data-a="snippetDelete" data-id="'+esc(item.id)+'"'+(canManage?'':' disabled')+'>'+trash+'</button>')+'</span></div>';
}
const pager=u=>'<div class="qs-pager"><button type="button" class="qs-page" data-a="snippetPage" data-direction="previous"'+(u.page>0?'':' disabled')+' aria-label="'+t('snippets.previous')+'">‹</button><span class="qs-page on">'+((u.page||0)+1)+'</span><button type="button" class="qs-page" data-a="snippetPage" data-direction="next"'+(u.nextCursor?'':' disabled')+' aria-label="'+t('snippets.next')+'">›</button><span class="qs-psize">'+t('snippets.pageSize')+'</span></div>';

export function pageQuerySnippets(u={}){
 const items=(Array.isArray(u.items)?u.items:[]).filter(item=>u.showDeleted||!item.deletedAt);
 let content='';
 if(u.status==='loading')content=skeleton(t('snippets.loading'));
 else if(u.status==='error')content='<div class="query-snippets-error" role="alert"><p>'+esc(u.error||t('snippets.loadError'))+'</p><button class="btn" data-a="snippetRetry">'+t('snippets.retry')+'</button></div>';
 else content='<div class="qs-table" role="table" aria-label="'+t('snippets.menu')+'"><div class="qs-tr qs-th" role="row"><span role="columnheader" class="qs-h"><span class="qs-ht">'+t('snippets.replace')+'</span>'+sortIcon+'</span><span role="columnheader" class="qs-h"><span class="qs-ht">'+t('snippets.description')+'</span></span><span role="columnheader" class="qs-h"><span class="qs-ht">'+t('snippets.snippet')+'</span></span><span role="columnheader" class="qs-h"><span class="qs-ht">'+t('snippets.createdBy')+'</span></span><span role="columnheader" class="qs-h"><span class="qs-ht">'+t('snippets.createdAt')+'</span></span><span class="qs-act"></span></div>'+(items.length?items.map(row).join('')+pager(u):'<div class="qs-empty">'+plus+'<span>'+t('snippets.empty')+'</span><button class="btn" data-a="snippetCreate">'+t('snippets.add')+'</button></div>')+'</div>';
 return '<section class="query-snippets-page"><h1>'+t('snippets.title')+'</h1><button class="btn primary query-snippet-create" data-a="snippetCreate">'+t('snippets.createQuery')+'</button>'+'<label><input type="checkbox" data-a="snippetToggleDeleted"'+(u.showDeleted?' checked':'')+'> '+t('snippets.showDeleted')+'</label>'+content+'</section>';
}
