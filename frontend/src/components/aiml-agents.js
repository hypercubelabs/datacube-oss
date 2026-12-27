// Captured Agents presentation. No product identity, adapter, uploads or execution.
import {phrase} from '../core/i18n.js';
import {header,list,createDialog} from '../pages/agents-list.js';
import {CREATE_CARDS,GENIE_CHIPS} from '../core/agents-builtin.js';
import {esc,dialogShell} from './ml-kit.js';
import {glyph} from '../core/dc-icons.js';
import '../styles/pages/aiml-agents.css';
const types=['External','Classification','Information Extraction','Information Extraction (Legacy)','Custom LLM (Legacy)','Knowledge Assistant','Supervisor Agent','Document Parsing','Custom Agent Endpoint','Custom Agent'];
const kinds=['ie','dp','tc'];
export const newAgentsDemoState=()=>({query:'',type:'',owner:'',sort:'modified',dialog:null,filter:'All',create:'',sourceQuery:'',sourceScope:'For you'});
export function enterAgentsDemo(s,p){s.create=kinds.includes(p.create)?p.create:'';s.dialog=null;s.sourceQuery='';s.sourceScope='For you';}
const controls={buttons:new Set(['aaCreateOpen','aaDialogClose','aaChip','aaClearSearch','aaSortBy','adSource','adScope','adClearSource']),inputs:new Set(['aaQuery','aaType','aaOwner','adSourceQuery']),href:h=>/^#\/agents(?:\?|$)/.test(h)};
const btn=(label,action='',extra='')=>`<button class="btn" ${action?`data-a="${action}"`:'disabled'} ${extra}>${label}</button>`;
function sourceDialog(s){const volume=s.dialog==='volume',title=volume?'Select Volume':'Select Table';
 return dialogShell({title,cls:'aad-source',close:'aaDialogClose',body:`${volume?'':`<p>Select a table with text content (STRING), parsed data (VARIANT), or binary file data (BINARY).</p>`}<div class="aad-source-controls"><input aria-label="${volume?'Search by volume, catalog, or schema name':'Search'}" placeholder="${volume?'Search by volume, catalog, or schema name':'Search'}" data-in="adSourceQuery" value="${esc(s.sourceQuery)}">${btn(volume?'New volume':'Add filter')}</div><div class="aad-scope" role="radiogroup" aria-label="${phrase`Source scope`}">${['For you',volume?'All volumes':'All'].map(v=>`<button role="radio" aria-checked="${s.sourceScope===v}" data-a="adScope" data-value="${v}">${v}</button>`).join('')}</div><div class="aad-source-empty">${s.sourceScope==='For you'?`<strong>${phrase`Favorites`}</strong><p>No favorites</p><strong>${phrase`Recent`}</strong><p>No recent items</p>`:phrase`No ${volume?'volumes':phrase('tables')} found`}</div>${volume?'<div class="aad-source-path">Volumes/Catalog/Schema/<p>No volume selected</p></div>':''}`,foot:`${btn('Cancel','aaDialogClose')}${btn(volume?'Select':'Use Table')}`});
}
function create(s){
 const c=CREATE_CARDS.find(c=>c.id===s.create),parsing=s.create==='dp',name=s.create==='tc'?'Classification':c.title;
 const title=parsing?'Document Parsing':'[New '+name+']';
 return `<section class="aad-create"><header class="aad-create-head"><a class="aad-back" href="#/agents" aria-label="${phrase`Back to Agents`}">${glyph('chev-left')}</a>${parsing?'':`<span class="aad-agent-icon" role="img" aria-label="${esc(name)}">${glyph('detail')}</span>`}<h1>${esc(title)}</h1></header><div class="aad-create-body"><div class="aad-data"><h2>${glyph(parsing?'file':'feature')}<span>${parsing?'Select your files':'Start with your data'}</span></h2><p>${parsing?'Preview how <code>ai_parse_document</code> parses text, tables, and figures from your files. Supported formats include PDF, images, DOC/DOCX, and PPT/PPTX.':"Drop one or more files or select a Volume or Delta table from Datacube Catalog. We'll sample data from your selection to help you build and iterate on your agent."}</p><button class="aad-drop" disabled><span class="aad-upload-icon" aria-hidden="true"><span>${glyph('file',20)}${glyph('plus',12)}</span></span><span class="aad-drop-label">Drop one or more files here, or <span>${phrase`browse`}</span></span><small>Upload up to ${parsing?'5':'100'} files (max size 5GB per file)</small></button><div class="aad-or">${phrase`or`}</div><div class="aad-source-buttons">${btn(glyph('table')+'Select table','adSource','data-value="table"')}${btn(glyph('folder')+'Select volume','adSource','data-value="volume"')}</div></div></div>${s.dialog==='table'||s.dialog==='volume'?sourceDialog(s):''}</section>`;
}
export function renderAgentsDemo(s,seal){s=s||newAgentsDemoState();if(s.create)return seal(create(s),controls);
 const u={...s,tab:'agents',nativeAgents:true,presentationOnly:true,status:'ready',canCreate:true,visibleItems:[],page:1,pages:1,reference:{agentTypes:types,serverTypes:[]}};
 return seal(`<section class="gwk aad-list">${header(u)}${list(u)}${s.dialog==='create-agent'?createDialog({kind:s.dialog,filter:s.filter},u):''}</section>`,controls);
}
export function agentsDemoAction(s,el){switch(el.dataset.demoA){
 case 'aaCreateOpen':s.dialog='create-agent';s.filter='All';break;
 case 'aaDialogClose':s.dialog=null;s.sourceQuery='';s.sourceScope='For you';break;
 case 'aaChip':if(el.dataset.value!=='All'&&!Object.hasOwn(GENIE_CHIPS,el.dataset.value))return false;s.filter=el.dataset.value;break;
 case 'aaClearSearch':s.query='';break;
 case 'aaSortBy':if(!['name','modified'].includes(el.dataset.value))return false;s.sort=el.dataset.value;break;
 case 'adSource':if(!['table','volume'].includes(el.dataset.value))return false;s.dialog=el.dataset.value;s.sourceQuery='';s.sourceScope='For you';break;
 case 'adScope':if(!['For you','All','All volumes'].includes(el.dataset.value))return false;s.sourceScope=el.dataset.value;break;
 default:return false;
 }return true;}
export function agentsDemoInput(s,el){switch(el.dataset.demoIn){case 'aaQuery':s.query=el.value.slice(0,256);break;case 'aaType':if(el.value&&!types.includes(el.value))return false;s.type=el.value;break;case 'aaOwner':if(!['','mine'].includes(el.value))return false;s.owner=el.value;break;case 'adSourceQuery':s.sourceQuery=el.value.slice(0,256);break;default:return false;}return true;}
