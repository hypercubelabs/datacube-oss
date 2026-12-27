import {SERIES as t} from '../core/time-series-strings.js';
import {S} from '../core/store.js';
import {DX} from '../data/dx-lumina.js';
import {catalogApi} from '../services/catalog-api.js';
import {ontologyApi} from '../services/ontology-api.js';
import {versionRequest,metaOf,PROPERTY_NAME} from '../services/ontology-bodies.js';
import {realState,setRealTypes} from '../services/dx-real.js';
import {querySeriesView,seriesError} from '../services/time-series-api.js';
import {openForm,openConfirm} from './dx-dialog.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';

const selected=()=>realState.types.find(x=>x.id===S.ui.params?.t);
async function save(x,definitions,message){
  const body=versionRequest(x.raw,metaOf(x.raw));if(!body)return t.unsupported;
  body.timeSeries=definitions;
  try{const saved=await ontologyApi.createVersion(x.id,body,x.version);setRealTypes(realState.types.map(row=>row.id===x.id?{...saved,objectCount:row.objectCount}:row));render();toast(message);}
  catch(e){return seriesError(e);}
}
function configure(x,previous){
  let tables=[],columns=[],dataset=null,loading=false,ready=false,failed=false,seq=0,dialog;
  const alive=()=>DX.ui.dlg===dialog;
  const keys=x.properties.filter(p=>['string','integer'].includes(p.type));
  async function loadColumns(v){
    const generation=++seq;columns=[];dataset=null;ready=false;failed=false;
    if(!v.table){loading=false;render();return;}
    loading=true;render();
    try{const detail=await catalogApi.getTable(v.table);if(!alive()||generation!==seq)return;
      columns=detail.raw?.columns||[];dataset=detail.raw?.dataset;ready=dataset?.kind==='dataset';
    }catch{if(alive()&&generation===seq)failed=true;}
    finally{if(alive()&&generation===seq){loading=false;render();}}
  }
  async function loadTables(v){
    ++seq;loading=true;ready=false;failed=false;render();
    try{const found=[];
      for(const catalog of await catalogApi.listCatalogs())for(const schema of await catalogApi.listSchemas(catalog.id)){
        if(!alive())return;for(const row of await catalogApi.listTables(catalog.id,schema.name))if(row.datasetRef)found.push(row);
      }if(!alive())return;tables=found;await loadColumns(v);
    }catch{if(alive())failed=true;}
    finally{if(alive()){loading=false;render();}}
  }
  const opts=items=>[['',t.choose],...items.map(c=>[c.name,c.name])];
  openForm({title:previous?t.edit:t.create,label:t.save,wide:true,note:previous?t.immutable:t.mappingHint,
    vals:{name:previous?.name||'',displayName:previous?.displayName||'',description:previous?.description||'',unit:previous?.unit||'',seriesIdProperty:previous?.seriesIdProperty||keys[0]?.name||'',table:'',seriesIdColumn:'',timestampColumn:'',valueColumn:''},
    fields:v=>[
      {key:'name',label:t.apiName,req:true,disabled:!!previous},{key:'displayName',label:t.displayName},
      {key:'description',label:t.description,type:'textarea'},{key:'unit',label:t.unit,hint:t.unitHint},
      ...(!previous?[
        ...(loading?[{type:'loading',label:t.loading}]:[]),
        {key:'refresh',type:'button',text:t.refreshTables,label:'',onClick:loadTables,disabled:loading},
        {key:'seriesIdProperty',label:t.objectKey,type:'select',options:opts(keys),req:true},
        {key:'table',label:t.table,type:'select',options:[['',t.chooseTable],...tables.map(row=>[row.id,row.id])],req:true,hint:failed?t.tableError:!loading&&!tables.length?t.noTables:''},
        {key:'seriesIdColumn',label:t.key,type:'select',options:opts(columns.filter(c=>c.type===keys.find(p=>p.name===v.seriesIdProperty)?.type)),req:true},
        {key:'timestampColumn',label:t.time,type:'select',options:opts(columns.filter(c=>c.type==='timestamp')),req:true},
        {key:'valueColumn',label:t.value,type:'select',options:opts(columns.filter(c=>['integer','double','decimal'].includes(c.type))),req:true},
      ]:[]),
    ],
    onChange(v,key){if(key==='table'){v.seriesIdColumn='';v.timestampColumn='';v.valueColumn='';void loadColumns(v);}if(key==='seriesIdProperty')v.seriesIdColumn='';},
    async run(v){
      const name=v.name.trim();if(!PROPERTY_NAME.test(name))return t.invalidName;
      if(!previous&&[...x.properties.map(p=>p.name),...(x.timeSeries||[]).map(p=>p.name)].some(n=>n.toLowerCase()===name.toLowerCase()))return t.scalarNamespace;
      const metadata={displayName:v.displayName.trim(),description:v.description.trim(),unit:v.unit.trim()};
      let definition;
      if(previous)definition={...previous,...metadata};
      else{
        if(loading)return t.loading;
        if(!ready||!tables.some(row=>row.id===v.table)||new Set([v.seriesIdColumn,v.timestampColumn,v.valueColumn].filter(Boolean)).size!==3)return t.missing;
        const key=keys.find(p=>p.name===v.seriesIdProperty),source=columns.find(c=>c.name===v.seriesIdColumn),timestamp=columns.find(c=>c.name===v.timestampColumn),value=columns.find(c=>c.name===v.valueColumn);
        if(!key||source?.type!==key.type||timestamp?.type!=='timestamp'||!['integer','double','decimal'].includes(value?.type))return t.shape;
        const valueType=value.type==='decimal'?{type:'decimal',precision:value.precision,scale:value.scale}:{type:value.type};
        definition={name,...metadata,seriesIdProperty:v.seriesIdProperty,dataset,seriesIdColumn:v.seriesIdColumn,timestampColumn:v.timestampColumn,valueColumn:v.valueColumn,valueType};
      }
      return save(x,[...(x.timeSeries||[]).filter(p=>p.name!==name),definition],previous?t.saved:t.created);
    },
  });dialog=DX.ui.dlg;if(!previous)void loadTables(dialog.vals);
}
async function query(options){const pending=querySeriesView(options);render();await pending;if(S.ui.route==='object')render();}
export const TSPA={
  tsCreate(){const x=selected();if(x)configure(x);},
  tsEdit(el){const x=selected(),p=x?.timeSeries?.find(row=>row.name===el.dataset.property);if(p)configure(x,p);},
  tsRemove(el){const x=selected(),p=x?.timeSeries?.find(row=>row.name===el.dataset.property);if(!p)return;openConfirm({title:t.remove,text:t.removeText(p.displayName||p.name),label:t.remove,run:()=>save(x,x.timeSeries.filter(row=>row.name!==p.name),t.saved)});},
  tsRefresh:()=>query(),
};
export const TSPS={tsQuery(form){const f=new FormData(form);return query({values:{property:String(f.get('property')||''),from:String(f.get('from')||''),to:String(f.get('to')||'')}});}};
