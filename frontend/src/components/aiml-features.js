import {phrase} from '../core/i18n.js';
import {listPage} from '../pages/features-list.js';
import {esc,mi} from './ml-kit.js';
import '../styles/pages/aiml-features.css';
// Fixed example data; no link to tables, permissions or product storage.
const tables=[{id:'example-feature-0',name:'workspace.archive.driver_hourly_stats',owner:'—',onlineStores:[],tags:[{key:'domain',value:'archive'}],description:'Driver features',updatedAt:'2026-10-31T12:00:00Z'},{id:'example-feature-1',name:'workspace.archive.driver_hourly_stats_fresh',owner:'—',onlineStores:['online_store'],tags:[{key:'domain',value:'archive'}],description:'Fresh driver features',updatedAt:'2026-10-31T12:00:00Z'}];
export const newFeatureDemoState=()=>({kind:'table',query:'',catalog:'',tag:'',mine:false,sort:'relevance',pop:'',popQuery:'',popPos:{top:0,left:0,right:0,width:220},viewCatalog:'',viewSchema:'',banner:true,id:''});
export function enterFeatureDemo(s,p){s.kind=p.mode==='views'?'view':'table';s.id=tables.some(t=>t.id===p.id)?p.id:'';s.service=p.service==='example-feature-service';s.pop='';}
const featureColumns=[['conv_rate','FLOAT'],['acc_rate','FLOAT'],['avg_daily_trips','INT64']];
const featureTable=(heads,rows)=>`<div class="afd-view-table" tabindex="0"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const card=(title,body)=>`<section class="afd-card"><h3>${title}</h3>${body}</section>`;
function featureDetail(s){
 const fresh=s.id==='example-feature-1',name='driver_hourly_stats'+(fresh?'_fresh':'');
 const serviceLink='<a href="#/features?service=example-feature-service">driver_activity_v1</a>';
 const features=featureTable(['Name','Value Type'],featureColumns.map(([n,t])=>[`<a aria-disabled="true">${n}</a>`,t]));
 const featureViewLink='<a href="#/features?id=example-feature-0">driver_hourly_stats</a>';
 const serviceFeatures=featureTable(['Feature View','Feature Column','Value Type'],[[featureViewLink,'conv_rate','FLOAT'],['<a aria-disabled="true">transformed_conv_rate</a>','conv_rate_plus_val1','DOUBLE'],['<a aria-disabled="true">transformed_conv_rate</a>','conv_rate_plus_val2','DOUBLE']]);
 const entity=card('Entities','<button class="btn" disabled>driver</button>');
 return `<section class="afd-detail"><a class="afd-back" href="#/features">← Features</a><header><h1>${s.service?'Feature Service: driver_activity_v1':name}</h1></header><nav role="tablist" class="afd-tabs"><a role="tab" aria-selected="true" href="#/features${s.service?'?service=example-feature-service':'?id='+s.id}">${phrase`Overview`}</a></nav><div class="afd-stats">${s.service?`<div>${phrase`Total Features`}<strong>3</strong></div><span>${phrase`from`}</span><div>Feature Views<strong>2</strong></div><div>${phrase`Last updated`}<strong>2026-10-31</strong></div>`:'<div>Consuming Services<strong>2</strong></div>'}</div><div class="afd-detail-grid"><div>${card(s.service?'Features':'Features (3)',s.service?serviceFeatures:features)}</div><div>${entity}${s.service?card('Tags','<p></p>')+card('All Feature Views',featureTable(['Name','FS Consumers'],[[featureViewLink,'2'],['<a aria-disabled="true">transformed_conv_rate</a>','2']])):card('Consuming Feature Services',featureTable(['Name'],[[serviceLink],['<a aria-disabled="true">driver_activity_v2</a>']]))+card('Tags','<dl><dt>team</dt><dd>driver_performance</dd></dl>')}</div>${s.service?'':card('Batch Source','<dl><dt>Source Type</dt><dd>FileSource</dd><dt>File URL</dt><dd>data/driver_stats.parquet</dd></dl>')+card('Materialization Intervals','<p>No materialization intervals</p>')}</div></section>`;
}
const controls={buttons:new Set(['ftMode','ftDismiss','ftPop','ftPopClose','ftPick','ftMineToggle','ftSearchGo']),inputs:new Set(['ftQuery','ftPopQuery','ftViewCatalog','fdSchema']),href:h=>/^#\/features(?:\?|$)/.test(h)};
export function renderFeatureDemo(s,empty,seal){
 s=s||newFeatureDemoState();
 if(s.id||s.service)return seal(featureDetail(s),controls);
 const items=empty?[]:tables.filter(r=>(!s.query||(r.name+' '+r.description+' '+featureColumns.map(c=>c[0]).join(' ')).toLowerCase().includes(s.query.toLowerCase()))&&(!s.catalog||s.catalog==='workspace')&&(!s.tag||s.tag==='domain: archive'));
 if(s.sort==='popularity')items.reverse(); // Popularity is a fixed example ranking, fresh before hourly.
 let viewHtml;
 if(s.kind==='view'){
  const selector=(name,value,values,hook,disabled=false)=>`<label class="ftl-vbox"><span class="ph">${esc(value||name)}</span>${mi('chevCombo')}<select aria-label="${name}" data-in="${hook}" ${disabled?'disabled':''}><option value="">${name}</option>${values.map(v=>`<option value="${v}" ${value===v?'selected':''}>${v}</option>`).join('')}</select></label>`;
  const selected=s.viewCatalog&&s.viewSchema;
  const views=`<div class="ftl-views"><div class="ftl-vsel">${selector('Select a catalog',s.viewCatalog,['workspace'],'ftViewCatalog')}${selector('Select a schema',s.viewSchema,['archive'],'fdSchema',!s.viewCatalog)}</div>${selected?`<div class="afd-view-table" tabindex="0"><table><thead><tr>${['Full name','Description','Owner','Created'].map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${empty?'<tr><td colspan="4" class="afd-empty">No features found in this schema.</td></tr>':`<tr><td><a href="#/features?mode=views&id=example-feature-0">workspace.archive.driver_hourly_stats</a></td><td>Driver features</td><td>—</td><td>Oct 31, 2026</td></tr>`}</tbody></table></div>`:`<div class="ftl-vempty"><span class="ftl-empty-ico big" aria-hidden="true">${mi('searchBtn')}</span><h3>${phrase`Select a catalog and schema`}</h3><div>${phrase`Choose a catalog and schema above to view the features defined in it.`}</div></div>`}</div>`;
  viewHtml=views;
 }
 const html=listPage({...s,status:'ready',canCreate:false,presentationOnly:true,viewHtml,visibleItems:items,page:1,pages:1,size:25,listHref:'#/features',catalogOptions:['workspace'],tagOptions:['domain: archive']});
 return seal(html,controls);
}
export function featureDemoAction(s,el){const a=el.dataset.demoA;
 if(a==='ftMode'){s.kind=el.dataset.value==='view'?'view':'table';s.pop='';}
 else if(a==='ftDismiss')s.banner=false;
 else if(a==='ftPop'){s.pop=s.pop===el.dataset.pop?'':el.dataset.pop;s.popQuery='';const b=el.getBoundingClientRect();s.popPos={top:Math.min(b.bottom+4,innerHeight-240),left:Math.max(8,Math.min(b.left,innerWidth-280)),right:16,width:Math.max(160,b.width)};}
 else if(a==='ftPopClose')s.pop='';
 else if(a==='ftPick'&&['sort','catalog','tag'].includes(el.dataset.key)){const key=el.dataset.key;s[key]=s[key]===el.dataset.value&&key!=='sort'?'':el.dataset.value;s.pop='';}
 else if(a==='ftMineToggle')s.mine=!s.mine;
 else if(a!=='ftSearchGo')return false;return true;
}
export function featureDemoInput(s,el){const k=el.dataset.demoIn;
 if(k==='ftQuery')s.query=el.value.slice(0,256);
 else if(k==='ftPopQuery')s.popQuery=el.value.slice(0,256);
 else if(k==='ftViewCatalog'){s.viewCatalog=el.value==='workspace'?'workspace':'';s.viewSchema='';}
 else if(k==='fdSchema')s.viewSchema=s.viewCatalog&&el.value==='archive'?'archive':'';
 else return false;return true;
}
