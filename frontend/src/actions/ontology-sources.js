import {SOURCES as t} from '../core/ontology-source-strings.js';
import {t as tr} from '../core/i18n.js';
import {catalogApi,TABLE_NAME,destinationFields} from '../services/catalog-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {sourcesApi,sourceError,loadWritebackStatus,writebackState} from '../services/ontology-sources-api.js';
import {versionRequest,metaOf} from '../services/ontology-bodies.js';
import {realState,setRealTypes,setRealTables} from '../services/dx-real.js';
import {DX} from '../data/dx-lumina.js';
import {S} from '../core/store.js';
import {openForm,openConfirm} from './dx-dialog.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {watchTypeSummary} from './ontology.js';

const selected=()=>realState.types.find(x=>x.id===S.ui.params?.t);
const refs=x=>(x.raw.projection.sources??[x.raw.projection.source]).map(s=>s.resource);
const update=saved=>{setRealTypes(realState.types.map(x=>x.id===saved.id?{...saved,objectCount:null}:x));writebackState.delete(saved.id);watchTypeSummary(saved.id);render();};
const rememberTable=(dataset,table)=>setRealTables([...new Set([...realState.tables,table])],'ready',{...realState.datasets,[dataset]:table});
async function saveSources(x,sources){
  const body=versionRequest(x.raw,metaOf(x.raw));if(!body)return t.unsupported;
  body.projection={...body.projection,dataset:sources[0],sources};
  try{update(await ontologyApi.createVersion(x.id,body,x.version));toast(t.saved);}
  catch(e){return sourceError(e);}
}
function addSource(x){
  if(refs(x).length>=10){toast(t.limit,true);return;}
  let tables=[],loading=false,ready=false,failed=false,dialog;
  const alive=()=>DX.ui.dlg===dialog;
  async function load(){loading=true;ready=false;failed=false;if(alive())render();
    try{const found=[],used=new Set(refs(x).map(s=>s.id));
      for(const c of await catalogApi.listCatalogs())for(const s of await catalogApi.listSchemas(c.id)){
        if(!alive())return;for(const row of await catalogApi.listTables(c.id,s.name))if(row.datasetRef&&!used.has(row.datasetId)&&row.datasetId!==x.projection.writeback?.id)found.push(row);
      }if(!alive())return;tables=found;ready=true;
    }catch{if(alive())failed=true;}finally{loading=false;if(alive())render();}
  }
  openForm({title:t.add,label:t.add,note:t.note,vals:{table:''},fields:()=>[
    ...(loading?[{type:'loading',label:t.loading}]:[]),
    {key:'refresh',type:'button',text:t.refresh,label:'',onClick:load,disabled:loading},
    {key:'table',label:t.table,type:'select',req:true,options:[['',t.choose],...tables.map(row=>[row.id,row.id])],hint:failed?t.unavailable:ready&&!tables.length?t.empty:''},
  ],async run(v){if(loading)return t.loading;const row=ready&&tables.find(y=>y.id===v.table);if(!row)return t.missing;const error=await saveSources(x,[...refs(x),row.datasetRef]);if(!error)rememberTable(row.datasetId,row.id);return error;}});
  dialog=DX.ui.dlg;void load();
}
function configure(x){
  let catalogs=[],schemas=[],loading=false,ready=false,failed=false,seq=0,dialog;
  const alive=()=>DX.ui.dlg===dialog;
  async function load(v,catalogOnly=false){const gen=++seq;loading=true;ready=false;failed=false;if(alive())render();
    try{if(!catalogOnly){catalogs=await catalogApi.listCatalogs();if(!alive()||gen!==seq)return;v.catalog=catalogs.some(c=>c.id===v.catalog)?v.catalog:catalogs[0]?.id||'';}
      const next=v.catalog?await catalogApi.listSchemas(v.catalog):[];if(!alive()||gen!==seq)return;schemas=next;v.schema=next.some(s=>s.name===v.schema)?v.schema:next[0]?.name||'';ready=true;
    }catch{if(alive()&&gen===seq)failed=true;}finally{if(alive()&&gen===seq){loading=false;render();}}
  }
  openForm({title:t.configure,label:t.configure,note:t.configureNote,vals:{catalog:'',schema:'',table:''},
    fields:()=>[...(loading?[{type:'loading',label:t.loading}]:[]),
      {key:'refresh',type:'button',text:t.refresh,label:'',onClick:v=>load(v),disabled:loading},
      {key:'catalog',label:t.catalog,type:'select',req:true,options:[['',t.choose],...catalogs.map(c=>[c.id,c.name])]},
      {key:'schema',label:t.schema,type:'select',req:true,options:[['',t.choose],...schemas.map(s=>[s.name,s.name])],hint:failed?t.unavailable:''},
      {key:'table',label:t.name,req:true},
    ],onChange(v,key){if(key==='catalog'){v.schema='';schemas=[];void load(v,true);}},
    async run(v){if(loading)return t.loading;if(!ready||!catalogs.some(c=>c.id===v.catalog)||!schemas.some(s=>s.name===v.schema))return t.missing;if(!TABLE_NAME.test(v.table.trim()))return t.invalidName;
      try{const saved=await sourcesApi.createWriteback(x.id,destinationFields({...v,table:v.table.trim()}),x.version);if(saved.projection.writeback)rememberTable(saved.projection.writeback.id,`${v.catalog}.${v.schema}.${v.table.trim()}`);update(saved);toast(t.configured);await loadWritebackStatus(x.id);render();}catch(e){return sourceError(e);}
    },
  });dialog=DX.ui.dlg;void load(dialog.vals);
}
function syncSources(x){
  const current=x.raw.sourceSync==='manual'?'manual':'automatic';
  openForm({title:tr('ontology.syncTitle'),label:tr('ontology.syncSave'),vals:{mode:current,now:current==='manual'},
    fields:[{key:'mode',label:tr('ontology.syncMode'),type:'select',options:[['automatic',tr('ontology.syncAutomatic')],['manual',tr('ontology.syncManualOption')]],hint:tr('ontology.syncModeHint')},{key:'now',type:'check',text:tr('ontology.syncNow')}],
    async run(v){
      try{
        let latest=x;
        if(v.mode!==current){const body=versionRequest(x.raw,{...metaOf(x.raw),sourceSync:v.mode});if(!body)return tr('ontology.capDerived');const saved=await ontologyApi.createVersion(x.id,body,x.version);update(saved);latest=saved;}
        if(v.now){const synced=await ontologyApi.syncType(x.id,latest.version);update(synced);}
        toast(v.now?tr('ontology.syncRequested'):tr('ontology.syncSaved'));
      }catch(error){return sourceError(error);}
    },
  });
}
export const OSA={
  dxDsAdd(){const x=selected();if(x)addSource(x);},
  dxDsDel(el){const x=selected();if(!x)return;const sources=refs(x),id=el.dataset.id;if(sources.length<=1){toast(t.last,true);return;}const source=sources.find(s=>s.id===id);if(!source)return;
    openConfirm({title:t.remove,text:t.removeText(realState.datasets[id]||id),label:t.remove,run:()=>saveSources(x,sources.filter(s=>s.id!==id))});},
  // DAT-248 (ONT-11): Source synchronization (automatic with each new or manual snapshot) and "Sync now", which asks the server for current snapshot.
  dxDsSync(){const x=selected();if(x)syncSources(x);},
  dxWritebackCreate(){const x=selected();if(x)configure(x);},
  async dxWritebackRefresh(){const x=selected();if(!x)return;const promise=loadWritebackStatus(x.id);render();await promise;render();},
};
