import {loadError} from './gw-kit.js';
import {personLabel} from '../services/people.js';
import {listPage} from '../pages/features-list.js';
import {esc,mi,pager} from './ml-kit.js';
import {skeleton} from '../shell/skeletons.js';
import {featureText as t} from './feature-strings.js';
import '../styles/pages/features.css';
import '../styles/pages/aiml-features.css';
import {phrase, intlLocale} from '../core/i18n.js';
const button=(label,a,extra='')=>`<button class="btn" type="button" ${a?`data-feature-a="${a}"`:'disabled'} ${extra}>${esc(label)}</button>`;
const table=(heads,rows)=>`<div class="afd-view-table" tabindex="0"><table><thead><tr>${heads.map(h=>`<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const card=(title,body)=>`<section class="afd-card"><h3>${esc(title)}</h3>${body}</section>`;
const href=id=>'#/features?'+new URLSearchParams({id});
const link=(id,name)=>`<a href="${esc(href(id))}">${esc(name)}</a>`;
const stamp=value=>new Date(value).toLocaleString(intlLocale());
const type=col=>col.type==='decimal'?`decimal(${col.precision},${col.scale})`:col.type;
const columnRows=features=>features.map(col=>[esc(col.name),esc(type(col))]);
function views(s){
 const selector=(label,value,values,key,disabled=false)=>`<label class="ftl-vbox"><span class="ph">${esc(value||label)}</span>${mi('chevCombo')}<select aria-label="${label}" data-feature-in="${key}" ${disabled?'disabled':''}><option value="">${label}</option>${values.map(v=>`<option value="${esc(v)}" ${value===v?'selected':''}>${esc(v)}</option>`).join('')}</select></label>`;
 return `<div class="ftl-views"><div class="ftl-vsel">${selector(t.catalog,s.viewCatalog,s.catalogOptions,'catalog')}${selector(t.schema,s.viewSchema,s.schemaOptions,'schema',!s.viewCatalog)}</div>${s.viewCatalog&&s.viewSchema?table([t.name,t.description,t.owner,t.created],s.items.map(r=>[link(r.ref.id,r.name),esc(r.description),esc(personLabel(r.ownerSubjectId)),esc(stamp(r.createdAt))]))+(!s.items.length?`<p>${t.empty}</p>`:''):`<div class="ftl-vempty"><span class="ftl-empty-ico big" aria-hidden="true">${mi('searchBtn')}</span><h3>${t.choose}</h3><div>${t.chooseHint}</div></div>`}</div>`;
}
function detail(s){
 const d=s.detail,service=d.kind==='service',features=service?d.members.flatMap(m=>m.features.map(f=>[link(m.ref.id,m.name),esc(f.name),esc(type(f))])):columnRows(d.features);
 const source=d.source?`<dl><dt>${t.source}</dt><dd><a href="#/catalog?${new URLSearchParams({table:Object.values(d.source.table).join('.')})}">${esc(Object.values(d.source.table).join('.'))}</a></dd><dt>${t.snapshot}</dt><dd>${esc(d.selectedSnapshot.snapshotId)}</dd><dt>${t.current}</dt><dd>${esc(d.source.snapshot.snapshotId)}</dd></dl>`:'';
 const consumers=table([t.name],s.consumers.map(v=>[link(v.ref.id,v.name)]))+`<p>${t.consumersHint}</p>`+(s.consumerCursor?button(t.more,'consumersMore'):'');
 return `<section class="afd-detail"><a class="afd-back" href="#/features">← ${t.back}</a><header><h1>${esc(service?t.service+': '+d.name:d.name)}</h1>${button(t.refresh,'refresh')}</header><nav role="tablist" class="afd-tabs"><a role="tab" aria-selected="true" href="${esc(href(d.ref.id))}">${t.overview}</a></nav><div class="afd-stats"><div>${service?t.total:t.state}<strong>${service?d.members.reduce((n,m)=>n+m.features.length,0):t.registered}</strong></div>${service?`<span>${phrase`from`}</span><div>${t.views}<strong>${d.members.length}</strong></div>`:''}</div>${d.state==='stale'?`<p role="status">${t.stale}</p>`:''}<p>${esc(d.description)}</p><div class="afd-detail-grid"><div>${card(t.features,table(service?[t.view,t.columns,t.type]:[t.name,t.type],features))}</div><div>${card(t.entities,service?d.members.map(m=>`<p>${esc(m.name)}: ${m.entities.map(esc).join(', ')}</p>`).join(''):d.entities.map(n=>button(n)).join('')+`<p>${t.entityHint}</p>`)}${service?card(t.allViews,table([t.name],d.members.map(m=>[link(m.ref.id,m.name)]))):card(t.services,consumers)}${card(t.tags,d.tags.map(tag=>`<p>${esc(tag.key)}: ${esc(tag.value)}</p>`).join('')||esc(t.none))}${card(t.home,esc(d.location))}</div>${!service?card(t.batch,source)+card(t.intervals,`<p>${t.noIntervals}</p>`):''}</div></section>`;
}
export function renderFeaturesLive(s){
 if(s.status==='loading')return `<div data-features-live>${skeleton(t.loading)}</div>`;
 if(s.status==='error'&&s.id)return `<div data-features-live>${loadError(phrase('Features'),s.error,'data-feature-a="refresh"')}</div>`;
 if(s.detail)return `<div data-features-live>${detail(s)}${s.error?`<p role="alert">${esc(s.error)}</p>`:''}</div>`;
 let html=listPage({...s,emptyFeatureText:t.empty,presentationOnly:true,canCreate:false,visibleItems:s.items.map(d=>({...d,id:d.ref.id,owner:personLabel(d.ownerSubjectId),onlineStores:[],lastWritten:null,updatedAt:null})),page:s.page,pages:s.nextCursor?s.page+1:s.page,size:25,listHref:'#/features',viewHtml:views(s),sort:s.sort});
 html=html.replace(phrase('Use a primary key to identify each row in a feature table.'),t.tableHint);
 // DAT-263 and DAT-248 (MLX-07): The list comes from the Relevance server (person's own settings first, then the latest change) or Popularity
 // (use of the source table in the legible queries of the last 30 days). The Datacube Catalog chip is marked and active, like there; the Hive
 // Metastore came out, as the reference retired him (E6-22). Send feedback goes to /v1/feedback (MLX-05).
 html=html.replace(/<button\b[^>]*data-a="ftSource"[^>]*>/g,tag=>tag.replace(/ data-a="[^"]*"/,''));
 const allowed=new Set(['ftMode','ftDismiss','ftPop','ftPopClose','ftPick','ftMineToggle','ftSearchGo','ftPage','ftFeedback','ftRetry']);
 html=html.replace(/data-a="([^"]+)"/g,(_,a)=>allowed.has(a)?`data-feature-a="${a}"`:'disabled').replace(/data-in="([^"]+)"/g,(_,a)=>['ftQuery','ftPopQuery'].includes(a)?`data-feature-in="${a}"`:'disabled');
 if((s.kind==='view'&&s.viewCatalog&&s.viewSchema)||(!s.items.length&&(s.nextCursor||s.page>1)))html=html.replace(/<\/section>$/,pager({page:s.page,pages:s.nextCursor?s.page+1:s.page,size:25,action:'featurePage',sizeData:'disabled',aria:phrase('Feature result pages')}).replaceAll('data-a="featurePage"','data-feature-a="ftPage"')+'</section>');
 html=html.replace(/<\/section>$/,`<p class="afd-definition-note">${esc(t.definitionHint)}</p>${s.error&&s.status!=='error'?`<p role="alert">${esc(s.error)}</p>`:''}</section>`);
 return `<div data-features-live>${html}</div>`;
}
