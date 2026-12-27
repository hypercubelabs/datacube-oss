import {openResourceMenu} from './resource-lifecycle-menu.js';
import {activeBranch} from '../services/ontology-branches-api.js';
import {INTERFACES as t} from '../core/ontology-interface-strings.js';
import {interfaceApi,interfaceState as state,loadInterfaceList,interfaceError} from '../services/ontology-interfaces-api.js';
import {interfaceValues,interfaceFields,readInterface,compatibleProperty,implementationRequest,interfaceBinding} from '../services/ontology-interface-forms.js';
import {sameRichShape} from '../services/ontology-rich-fields.js';
import {richInputValues,richValueFields,readRichValue,richValueHtml,loadMediaFiles} from '../services/ontology-rich-values.js';
import {toTyped} from '../services/typed-values.js';
import {actionsApi,allActionPages} from '../services/actions-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {realState,setRealTypes} from '../services/dx-real.js';
import {versionRequest,metaOf} from '../services/ontology-bodies.js';
import {openForm,openConfirm,openInfo} from './dx-dialog.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {S} from '../core/store.js';
import {DX} from '../data/dx-lumina.js';
import {esc} from '../core/utils.js';
import {objectLabel} from '../services/object-label.js';
import {objectHref} from '../services/object-links.js';
import {skeleton} from '../shell/skeletons.js';
import {labelInterfaceRows} from '../services/interface-objects.js';

let selectedGeneration=0,queryGeneration=0,lifecycleIntent=0,linkView;
const propertyMappingHint=p=>[p.required?t.requiredMappingHint:t.optionalMappingHint,...(p.column.nullable?[]:[t.nonNullMappingHint])].join(' ');
export async function loadInterfacesPage(params,signal){
  lifecycleIntent++;await loadInterfaceList(signal,params.archived==='true'&&!activeBranch());if(signal?.aborted)return;
  if(params.view==='interface'&&params.id){
    const active=()=>S.ui.route==='ontology'&&S.ui.params?.view==='interface'&&S.ui.params.id===params.id&&S.ui.params.version===params.version;
    if(!active())return;
    // The search for text is from Object Explorer; this tab does not have the box, so it does not inherit the text.
    state.objects.q='';
    await selectInterface(params.id,params.version,active,state.tab==='objects',signal);
  }if(!signal?.aborted)render();
}
async function selectInterface(id,version,active,withObjects,signal){
  const previous=state.selected?.ref;
  const gen=++selectedGeneration;state.selectedStatus='loading';state.selected=null;state.objects={...state.objects,status:'idle',items:[],nextCursor:null};render();
  try{const item=await interfaceApi.get(id,version,signal);if(signal?.aborted||gen!==selectedGeneration||!active())return;if(previous?.id!==item.ref.id||previous?.version!==item.ref.version)Object.assign(state.objects,{filterProperty:'',operator:'eq',value:'',order:'',direction:'asc'});state.selected=item;state.selectedStatus='ready';if(withObjects)await loadInterfaceObjects(false,signal);}
  catch(error){if(!signal?.aborted&&gen===selectedGeneration){state.selectedStatus='error';state.errorStatus=error?.status||0;state.error=interfaceError(error);}}
}
// Object Explorer: the open interface as exploration (#/explorer?i=<id>&version=<v>) lists and searches for objects of all types that implement it.
export async function loadExplorerInterface(params,signal){
  const active=()=>S.ui.route==='explorer'&&S.ui.params?.i===params.i&&(S.ui.params.version||'')===(params.version||'');
  if(!active())return;
  if(state.selected?.ref.id!==params.i)state.objects.q='';
  await selectInterface(params.i,params.version||undefined,active,true,signal);
  if(!signal?.aborted&&active())render();
}
async function definitionDialog(item){
  if(state.status!=='ready')await loadInterfaceList();
  const targets=[...realState.types,...state.items];
  openForm({title:item?t.edit:t.new,wide:true,label:item?t.save:t.create,vals:interfaceValues(item),note:t.versionHint,fields:v=>interfaceFields(v,targets,item),
    async run(v){
      let body;try{body=readInterface(v);}catch(error){return error.message;}
      try{const saved=item?await interfaceApi.version(item.ref.id,body,item.revision):await interfaceApi.create(body);await loadInterfaceList();state.selected=saved;state.selectedStatus='ready';toast(t.saved);location.hash=`#/ontology?view=interface&id=${encodeURIComponent(saved.ref.id)}&version=${encodeURIComponent(saved.ref.version)}`;}
      catch(error){return interfaceError(error);}
    },
  });
}
async function saveImplementation(type,body){
  try{const saved=await ontologyApi.createVersion(type.id,body,type.version);setRealTypes(realState.types.map(x=>x.id===type.id?{...saved,objectCount:x.objectCount}:x));render();toast(t.implementationSaved);}
  catch(error){return interfaceError(error);}
}
async function implementationDialog(type,old){
  await loadInterfaceList();
  let definitions=[];try{definitions=await allActionPages(options=>actionsApi.definitions(options));}catch{ /* bindings without action access remain unavailable */ }
  let definition=old?await interfaceApi.get(old.interface.id,old.interface.version):state.items[0]||null;
  if(!definition){toast(t.empty,true);return;}
  let loading=false,sequence=0,dialog,readyRef=JSON.stringify(definition.ref);
  const key=ref=>JSON.stringify(ref),byAction=ref=>definitions.find(x=>key(x.ref)===ref);
  const validActions=()=>definitions.filter(x=>x.parameters&&x.parameters.filter(p=>p.kind!=='value').length===1&&x.parameters.some(p=>p.kind==='object'&&p.typeId===type.id));
  const seed=(entry)=>{
    const v={interface:key(definition.ref)};
    for(const [i,p] of definition.properties.entries())v[`p${i}`]=entry?.properties[p.column.name]||'';
    for(const [i,l] of definition.links.entries())v[`l${i}`]=entry?.links[l.name]||'';
    for(const [i,a] of definition.actions.entries()){
      const bound=entry?.actions[a.name];v[`a${i}`]=bound?key(bound.definition):'';v[`a${i}_receiver`]=bound?.receiverParameter||'';
      for(const [j,p] of a.parameters.entries())v[`a${i}_p${j}`]=bound?.parameters[p.column.name]||'';
    }return v;
  };
  const vals=seed(old),refs=state.items.map(x=>[key(x.ref),`${x.displayName} · ${x.ref.version}`]);if(!refs.some(([ref])=>ref===vals.interface))refs.unshift([vals.interface,`${definition.displayName} · ${definition.ref.version}`]);
  openForm({title:old?t.editImplementation:t.implement,wide:true,label:t.save,note:t.mappingHint,vals,
    fields(v){
      if(loading)return [{type:'loading',label:t.loading}];
      if(!readyRef||readyRef!==v.interface)return [{key:'interface',label:t.chooseInterface,type:'select',options:refs},{type:'heading',label:t.noAccess}];
      return [{key:'interface',label:t.chooseInterface,type:'select',options:refs,...(old?{lock:t.mappingHint}:{})},
        ...definition.properties.map((p,i)=>({key:`p${i}`,label:`${p.column.name} · ${t.localProperty}`,req:p.required,type:'select',options:[['',t.noMapping],...type.properties.filter(q=>compatibleProperty(p.column,q.column)).map(q=>[q.name,q.displayName||q.name])],hint:propertyMappingHint(p)})),
        ...definition.links.map((l,i)=>({key:`l${i}`,label:`${l.name} · ${t.localLink}`,req:l.required,type:'select',options:[['',t.noMapping],...type.relations.filter(r=>r.cardinality===l.cardinality&&(l.target.kind==='object-interface'||r.target===l.target.id)).map(r=>[r.name,r.displayName||r.name])]})),
        ...definition.actions.flatMap((a,i)=>{
          const selected=v[`a${i}`],def=byAction(selected),list=validActions().map(x=>[key(x.ref),`${x.id} · ${x.ref.version}`]);
          if(selected&&!list.some(([ref])=>ref===selected)){const ref=JSON.parse(selected);list.unshift([selected,`${ref.id} · ${ref.version}`]);}
          return [{type:'heading',label:a.name},{key:`a${i}`,label:t.concreteAction,req:a.required,type:'select',options:[['',t.noMapping],...list],hint:list.length?'':t.unavailableAction},
            ...(selected?[{key:`a${i}_receiver`,label:t.receiver,req:true,type:'select',options:[['',t.choose],...(def?.parameters||[]).filter(p=>p.kind==='object'&&p.typeId===type.id).map(p=>[p.name,p.name]),...(!def&&v[`a${i}_receiver`]?[[v[`a${i}_receiver`],v[`a${i}_receiver`]]]:[])]},
              ...a.parameters.map((p,j)=>({key:`a${i}_p${j}`,label:`${p.column.name} · ${t.localParameter}`,req:p.required,type:'select',options:[['',t.noMapping],...(def?.parameters||[]).filter(q=>q.kind==='value'&&sameRichShape(p.column,q.column)&&(!p.column.nullable||q.column.nullable)).map(q=>[q.name,q.name]),...(!def&&v[`a${i}_p${j}`]?[[v[`a${i}_p${j}`],v[`a${i}_p${j}`]]]:[])]}))]:[])];
        }),
      ];
    },
    onChange(v,k){
      if(k==='interface'){
        const seq=++sequence;loading=true;readyRef=null;render();const selected=v.interface,ref=JSON.parse(selected);
        interfaceApi.get(ref.id,ref.version).then(next=>{if(DX.ui.dlg!==dialog||seq!==sequence||v.interface!==selected)return;definition=next;Object.assign(v,seed(null));readyRef=JSON.stringify(next.ref);loading=false;dialog.error='';render();},()=>{if(DX.ui.dlg===dialog&&seq===sequence&&v.interface===selected){loading=false;readyRef=null;dialog.error=t.noAccess;render();}});
      }
      if(/^a\d+$/.test(k)){
        const def=byAction(v[k]);v[k+'_receiver']=def?.parameters.find(p=>p.kind==='object'&&p.typeId===type.id)?.name||'';
        const index=Number(k.slice(1));for(const [j,p] of definition.actions[index].parameters.entries())v[`${k}_p${j}`]=(def?.parameters||[]).find(q=>q.kind==='value'&&q.name===p.column.name&&sameRichShape(p.column,q.column))?.name||'';
      }
    },
    async run(v){if(loading)return t.loading;if(!readyRef||readyRef!==v.interface||JSON.stringify(definition.ref)!==v.interface)return t.noAccess;let body;try{body=implementationRequest(type,definition,v);}catch(error){return error.message;}return saveImplementation(type,body);},
  });dialog=DX.ui.dlg;
}
export async function loadInterfaceObjects(more=false,signal){
  const item=state.selected;if(!item)return;
  const data=state.objects,gen=++queryGeneration;let body;
  try{
    const text=String(data.q||'').trim().slice(0,256);
    body=more?{...data.applied,cursor:data.nextCursor}:{interface:item.ref,...(text?{q:text}:{}),filters:data.filterProperty&&data.value!==''?[{property:data.filterProperty,operator:data.operator,value:toTyped(item.properties.find(p=>p.column.name===data.filterProperty).column.type,data.value)}]:[],orderBy:data.order?[{property:data.order,direction:data.direction}]:[],limit:50,cursor:null};
  }catch{data.error=t.incompatible;render();return;}
  data.status='loading';data.error='';render();
  // Title of each object by its type rule (read from object when interface does not bring title property) and total server.
  try{const page=await interfaceApi.query(item.ref.id,body,signal);if(signal?.aborted||gen!==queryGeneration||state.selected?.ref.id!==item.ref.id)return;await labelInterfaceRows(page.items,item,realState.types,(id,s)=>ontologyApi.object(id,s),signal);if(signal?.aborted||gen!==queryGeneration||state.selected?.ref.id!==item.ref.id)return;data.items=more?[...data.items,...page.items]:page.items;data.nextCursor=page.nextCursor;data.matchedCount=Number.isInteger(page.matchedCount)?page.matchedCount:more?data.matchedCount:null;data.applied={...body,cursor:null};data.status='ready';}
  catch(error){if(!signal?.aborted&&gen===queryGeneration){data.items=[];data.nextCursor=null;data.matchedCount=null;data.status='error';data.error=interfaceError(error);}}
  if(!signal?.aborted)render();
}
async function propose(alias,index){
  const item=state.selected,row=state.objects.items[index],action=item?.actions.find(a=>a.name===alias);if(!action||!row)return;
  const bound=interfaceBinding(row,item,realState.types)?.actions[alias];if(!bound){toast(t.noAccess,true);return;}
  const parameters=action.parameters.filter(p=>bound.parameters[p.column.name]);
  const hasMedia=column=>['media','attachment'].includes(column.type)||column.type==='array'&&hasMedia(column.elementType)||column.type==='struct'&&column.fields.some(p=>hasMedia(p.type));
  if(parameters.some(p=>hasMedia(p.column)))await loadMediaFiles();
  const vals={};for(const [i,p] of parameters.entries()){Object.assign(vals,richInputValues(p.column,undefined,`p${i}_`));vals[`p${i}_mode`]=p.required?'value':'default';}
  openForm({title:`${t.propose} · ${alias}`,wide:true,label:t.submit,vals,
    fields:v=>parameters.flatMap((p,i)=>{
      const modes=[...(!p.required?[['default',t.useDefault]]:[]),['value',t.setValue],...(p.column.nullable?[['empty','—']]:[])],mode=v[`p${i}_mode`];
      return [...(modes.length>1?[{key:`p${i}_mode`,label:p.column.name,type:'select',options:modes}]:[]),...(mode==='value'?richValueFields(p.column,v,`p${i}_`,p.column.name,!p.column.nullable):[])];
    }),
    async run(v){
      const input={};try{for(const [i,p] of parameters.entries()){const mode=v[`p${i}_mode`];if(mode==='default')continue;input[p.column.name]=mode==='empty'?{type:'null',value:null}:readRichValue(p.column,v,`p${i}_`);}}catch(error){return error.message;}
      try{const proposal=await interfaceApi.propose({interface:item.ref,action:alias,object:row.object,implementationVersion:row.implementation.version,input});toast(t.proposalCreated);location.hash=`#/actions?p=${encodeURIComponent(proposal.ref.id)}`;}catch(error){return interfaceError(error);}
    },
  });
}
function drawLinks(view){
  const content=view.items.length?`<ul class="dx-ul">${view.items.map(link=>{const other=link.source.objectId===view.row.object.objectId?link.target:link.source,label=view.labels.get(other.objectId);return `<li><a href="${objectHref(other.typeId,other.objectId)}"><strong>${esc(label||other.typeId)}</strong><small>${esc(other.objectId)}</small></a>${Object.entries(link.properties||{}).map(([key,value])=>`<small>${esc(key)}: ${richValueHtml(value)}</small>`).join('')}</li>`;}).join('')}</ul>`:!view.loading&&!view.error?`<p class="dx-mute">${t.noRelated}</p>`:'';
  view.dialog.body=content+(view.loading?skeleton(t.related):view.error?`<p class="dx-mute">${esc(view.error)}</p><button class="btn" data-a="dxInterfaceLinksRefresh">${t.refresh}</button>`:view.cursor?`<button class="btn" data-a="dxInterfaceLinksMore">${t.more}</button>`:'');
  render();
}
async function loadTitles(view,links,request){
  const endpoints=new Map();
  for(const link of links){const other=link.source.objectId===view.row.object.objectId?link.target:link.source;endpoints.set(other.objectId,other);}
  await Promise.all([...endpoints.values()].map(async other=>{
    if(view.labels.has(other.objectId))return;
    try{
      const record=await ontologyApi.object(other.objectId);
      if(linkView!==view||DX.ui.dlg!==view.dialog||view.request!==request)return;
      const type=realState.types.find(entry=>entry.id===record.typeId);
      view.labels.set(other.objectId,objectLabel(type,record.properties,record.id));
    }catch{ /* A title is never inferred from unavailable or private data. */ }
  }));
}
async function loadLinks(view,reset=false){
  if(DX.ui.dlg!==view?.dialog||view.loading)return;
  if(reset){view.items=[];view.cursor=null;view.seen.clear();view.labels.clear();}
  const request=++view.request;
  view.loading=true;view.error='';drawLinks(view);
  try{
    const page=await interfaceApi.links(view.item.ref.id,view.row.object.objectId,view.alias,view.item.ref.version,{cursor:view.cursor});
    if(DX.ui.dlg!==view.dialog||linkView!==view||view.request!==request)return;
    if(page.nextCursor&&view.seen.has(page.nextCursor)||view.items.length+page.items.length>10000)throw Error();
    if(page.nextCursor)view.seen.add(page.nextCursor);
    view.items.push(...page.items);view.cursor=page.nextCursor;await loadTitles(view,page.items,request);
  }catch(error){if(DX.ui.dlg!==view.dialog||linkView!==view||view.request!==request)return;view.items=[];view.cursor=null;view.error=interfaceError(error);}
  if(linkView!==view||DX.ui.dlg!==view.dialog||view.request!==request)return;
  view.loading=false;drawLinks(view);
}
export const OIFA={
  dxInterfaceArchived(){location.hash=state.archived?'#/ontology?view=interfaces':'#/ontology?view=interfaces&archived=true';},
  dxInterfaceMenu(el){const item=state.items.find(x=>x.ref.id===el.dataset.id);if(item&&!activeBranch())openResourceMenu(el,()=>OIFA.dxInterfaceLifecycle(el),item.archived?t.restore:t.delete);},
  async dxInterfaceLifecycle(el){if(activeBranch())return;const id=el.dataset.id||state.selected?.ref.id,view=location.hash,intent=++lifecycleIntent;let item=state.items.find(x=>x.ref.id===id)||(state.selected?.ref.id===id?state.selected:null);if(!item)return;const archive=!item.archived;
    const friendly=e=>e?.status===403?t.permission:interfaceError(e);
    if(archive){try{item=await interfaceApi.get(id);}catch(e){toast(friendly(e),true);return;}}
    if(location.hash!==view||intent!==lifecycleIntent||activeBranch())return;
    openConfirm({title:archive?t.archiveTitle:t.restoreTitle,text:archive?t.archiveText(item.displayName):t.restoreText(item.displayName),label:archive?t.delete:t.restore,danger:archive,async run(){if(location.hash!==view||intent!==lifecycleIntent||activeBranch())return;try{await interfaceApi.lifecycle(item,archive);toast(archive?t.archived:t.restored);if(location.hash===view){if(S.ui.params?.view==='interface')location.hash='#/ontology?view=interfaces';else await loadInterfacesPage(S.ui.params||{});} }catch(e){return friendly(e);}}});
  },
  async dxInterfaceNew(){try{await definitionDialog();}catch(error){toast(interfaceError(error),true);}},
  async dxInterfaceEdit(){if(state.selected)await definitionDialog(state.selected);},
  async dxInterfaceRefresh(){await loadInterfacesPage(S.ui.params||{},new AbortController().signal);},
  async dxInterfaceTab(el){state.tab=el.dataset.value;if(state.tab==='objects'&&state.objects.status==='idle')await loadInterfaceObjects();render();},
  async dxInterfaceImplement(el){const type=realState.types.find(x=>x.id===el.dataset.type);if(!type)return;try{const old=(type.raw.interfaceImplementations||[]).find(x=>x.interface.id===el.dataset.id);await implementationDialog(type,old);}catch(error){toast(interfaceError(error),true);}},
  dxInterfaceRemove(el){const type=realState.types.find(x=>x.id===el.dataset.type);if(!type)return;openConfirm({title:t.removeImplementation,text:t.removeText,label:t.removeImplementation,run(){const body=versionRequest(type.raw,metaOf(type.raw));if(!body)return t.noDerived;body.interfaceImplementations=(body.interfaceImplementations||[]).filter(x=>x.interface.id!==el.dataset.id);return saveImplementation(type,body);}});},
  dxInterfaceApply(){return loadInterfaceObjects();},dxInterfaceMore(){return loadInterfaceObjects(true);},
  dxInterfaceClear(){Object.assign(state.objects,{filterProperty:'',operator:'eq',value:'',order:'',direction:'asc'});return loadInterfaceObjects();},
  dxInterfacePropose(el){return propose(el.dataset.alias,Number(el.dataset.index));},
  async dxInterfaceLinks(el){
    const item=state.selected,row=state.objects.items[Number(el.dataset.index)];if(!item||!row)return;
    openInfo({title:el.dataset.alias,body:skeleton(t.related),wide:true});linkView={item,row,alias:el.dataset.alias,dialog:DX.ui.dlg,items:[],cursor:null,seen:new Set(),labels:new Map(),request:0,loading:false,error:''};return loadLinks(linkView);
  },
  dxInterfaceLinksMore(){if(linkView?.cursor)return loadLinks(linkView);},dxInterfaceLinksRefresh(){return loadLinks(linkView,true);},
};
export const OIFI={
  dxInterfaceSearch(el){state.query=el.value;render();},
  dxInterfaceFilter(el){const key=el.dataset.key;if(['filterProperty','operator','value','order','direction'].includes(key))state.objects[key]=el.value;if(key==='filterProperty'){state.objects.operator='eq';render();}},
};
