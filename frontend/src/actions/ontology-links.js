import {LINKS as t} from '../core/ontology-link-strings.js';
import {DX} from '../data/dx-lumina.js';
import {openForm} from './dx-dialog.js';
import {catalogApi} from '../services/catalog-api.js';
import {addLinkRequest,versionRequest,metaOf,linkName,PROPERTY_NAME} from '../services/ontology-bodies.js';
import {MODELING} from '../core/ontology-modeling-strings.js';
import {render} from '../shell/render.js';

// Uses the existing link dialog and Catalog owner. Table refs and column shapes always come from the API.
export function openOntologyLink({types,fromId,relation,onSave}){
  const first=types.find(x=>x.id===fromId)||types[0];if(!first)return;
  const target=relation?.target||types.find(x=>x.id!==first.id)?.id||first.id;
  const name=id=>types.find(x=>x.id===id)?.displayName||id,plural=id=>types.find(x=>x.id===id)?.pluralName||name(id);
  const identifier=id=>{const type=types.find(x=>x.id===id);return type?.properties.find(p=>p.name===type.identifier);};
  const keys=(from,to)=>{const a=types.find(x=>x.id===from),key=identifier(to);return (a?.properties||[]).filter(p=>p.owner==='source'&&p.type===key?.type&&p.name!==a.identifier).map(p=>[p.name,p.displayName||p.name]);};
  const taken=type=>new Set([...type.properties.map(p=>p.name.toLowerCase()),...(type.relations||[]).map(r=>r.name.toLowerCase())]);
  const byKey=relation&&!relation.backing&&(relation.sourceProperty||first.properties.some(p=>p.name===relation.name));
  let apiTouched=!!relation;
  let tables=[],listStatus='idle',columnStatus='idle',detail=null,sequence=0,dialog;
  const alive=()=>DX.ui.dlg===dialog;
  const keyColumns=(cols,type)=>cols.filter(c=>c.type===identifier(type)?.type);
  // A pair of string keys is common. Never infer an endpoint from its position:
  // retain an allowed choice and choose automatically only when it is unambiguous.
  const preserveOrInfer=(v,key,type,exclude,reset)=>{
    const options=keyColumns(detail?.raw?.columns||[],type).filter(c=>c.name!==exclude);
    if(!reset&&options.some(c=>c.name===v[key]))return;
    v[key]=options.length===1?options[0].name:'';
  };
  async function columns(v,reset=false){
    const seq=++sequence;detail=null;columnStatus='loading';if(alive())render();
    try{const next=v.table?await catalogApi.getTable(v.table):null;if(!alive()||seq!==sequence)return;detail=next;columnStatus='ready';
      const cols=next?.raw?.columns||[];
      if(!relation||reset){
        preserveOrInfer(v,'sourceColumn',v.from,'',reset);
        preserveOrInfer(v,'targetColumn',v.to,v.sourceColumn,reset);
        v.properties=(v.properties||[]).filter(key=>cols.some(c=>c.name===key)&&key!==v.sourceColumn&&key!==v.targetColumn);
      }
    }catch{if(alive()&&seq===sequence)columnStatus='error';}if(alive())render();
  }
  async function load(v){
    listStatus='loading';if(alive())render();
    try{const found=[];for(const catalog of await catalogApi.listCatalogs())for(const schema of await catalogApi.listSchemas(catalog.id)){
      for(const table of await catalogApi.listTables(catalog.id,schema.name))if(table.datasetRef)found.push(table);
      if(!alive())return;
    }if(!alive())return;tables=found;listStatus='ready';if(relation?.backing&&!v.table)v.table=found.find(x=>x.datasetId===relation.backing.dataset.id)?.id||'';await columns(v);
    }catch{if(alive())listStatus='error';}if(alive())render();
  }
  const vals={from:first.id,to:target,how:relation?.backing?'dataset':relation&&!byKey?'hand':'key',key:byKey?relation.sourceProperty||relation.name:keys(first.id,target)[0]?.[0]||'',card:relation?.cardinality||'many',name:relation?.displayName||(relation?.cardinality==='many'?plural(target):name(target)),inverse:relation?.inverseDisplayName||plural(first.id),apiName:relation?.name||linkName(name(target),taken(first)),table:'',sourceColumn:relation?.backing?.sourceColumn||'',targetColumn:relation?.backing?.targetColumn||'',properties:(relation?.backing?.properties||[]).map(c=>c.name)};
  openForm({title:relation?t.edit:t.create,label:relation?t.save:t.createButton,wide:true,vals,note:t.note,
    onChange(v,key){
      if(key==='apiName')apiTouched=true;
      if(key==='name'&&!apiTouched)v.apiName=linkName(v.name,taken(types.find(x=>x.id===v.from)||first));
      if(key==='how'&&v.how==='dataset'&&listStatus==='idle')void load(v);
      if(['from','to'].includes(key)){v.key=keys(v.from,v.to)[0]?.[0]||'';if(!relation){v.name=v.how==='key'?name(v.to):plural(v.to);v.inverse=plural(v.from);if(!apiTouched)v.apiName=linkName(v.name,taken(types.find(x=>x.id===v.from)||first));}if(v.how==='dataset'&&v.table)void columns(v);}
      if(key==='table')void columns(v,true);
      if(['sourceColumn','targetColumn'].includes(key))v.properties=v.properties.filter(c=>c!==v.sourceColumn&&c!==v.targetColumn);
    },
    fields(v){const cols=detail?.raw?.columns||[];return [
      {key:'from',label:t.from,type:'select',options:types.map(x=>[x.id,x.displayName||x.id]),...(relation?{lock:t.edit}:{})},
      {key:'to',label:t.to,type:'select',options:types.map(x=>[x.id,x.displayName||x.id]),...(relation?{lock:t.edit}:{})},
      {key:'how',label:t.method,type:'select',options:[['key',t.key],['dataset',t.dataset],['hand',t.hand]],...(relation?{lock:t.edit}:{})},
      ...(v.how==='dataset'?[
        ...(listStatus==='loading'||columnStatus==='loading'?[{type:'loading',label:t.loading}]:[]),
        {key:'refresh',type:'button',label:'',text:t.retry,onClick:()=>load(v),disabled:listStatus==='loading'},
        {key:'table',label:t.table,type:'select',req:true,options:[['',t.chooseTable],...tables.map(x=>[x.id,x.id])],...(relation?{lock:t.immutable}:{}),hint:listStatus==='error'?t.unavailable:!tables.length&&listStatus==='ready'?t.noTables:''},
        ...[['sourceColumn',v.from],['targetColumn',v.to]].map(([key,type])=>({key,label:key==='sourceColumn'?t.sourceKey(name(type)):t.targetKey(name(type)),type:'select',req:true,...(relation?{lock:t.immutable}:{}),options:[['',keyColumns(cols,type).length?t.chooseColumn:t.noColumns],...(v[key]&&!cols.some(c=>c.name===v[key]&&c.type===identifier(type)?.type)?[[v[key],t.unavailableColumn(v[key])]]:[]),...cols.filter(c=>c.type===identifier(type)?.type).map(c=>[c.name,c.name])]})),
        {key:'properties',label:t.properties,type:'multiselect',...(relation?{lock:t.immutable}:{}),options:[...cols.filter(c=>c.name!==v.sourceColumn&&c.name!==v.targetColumn).map(c=>[c.name,`${c.name} (${c.type})`]),...(v.properties||[]).filter(key=>!cols.some(c=>c.name===key)).map(key=>[key,t.unavailableColumn(key)])],hint:columnStatus==='error'?t.unavailable:relation?t.immutable:t.propertiesHint},
      ]:v.how==='key'?[{key:'key',label:t.keyOn(name(v.from)),type:'select',req:true,options:[['',t.noKey],...keys(v.from,v.to)],hint:MODELING.foreignKeyHint,...(relation?{lock:t.immutable}:{})}]:[{key:'card',label:t.cardinality,type:'select',options:[['one',t.one],['many',t.many]],...(relation?{lock:t.immutable}:{})}]),
      {key:'name',label:t.name(name(v.from)),req:true},{key:'inverse',label:t.name(name(v.to)),req:true},
      {key:'apiName',label:MODELING.apiName,req:true,hint:MODELING.apiHint,...(relation?{lock:MODELING.apiImmutable}:{})},
    ];},
    run(v){
      const a=types.find(x=>x.id===v.from),b=types.find(x=>x.id===v.to);if(!a||!b)return t.chooseTypes;
      let backing;
      if(v.how==='dataset'){
        if(listStatus==='loading'||columnStatus==='loading')return t.wait;
        if(!detail?.raw?.dataset||v.table!==detail.id)return t.chooseSource;
        if(v.sourceColumn===v.targetColumn)return t.differentKeys;
        const cols=detail.raw.columns||[],left=cols.find(c=>c.name===v.sourceColumn),right=cols.find(c=>c.name===v.targetColumn);
        if(left?.type!==identifier(a.id)?.type||right?.type!==identifier(b.id)?.type)return t.chooseKeys;
        if(v.properties.some(key=>!cols.some(c=>c.name===key)||key===v.sourceColumn||key===v.targetColumn))return t.mappingInvalid;
        backing=relation?.backing||{kind:'dataset',dataset:detail.raw.dataset,sourceColumn:v.sourceColumn,targetColumn:v.targetColumn,properties:cols.filter(c=>v.properties.includes(c.name)&&c.name!==v.sourceColumn&&c.name!==v.targetColumn)};
      }
      const key=relation?.name||v.apiName.trim();
      if(!PROPERTY_NAME.test(key))return MODELING.linkApiInvalid;
      if(!relation&&taken(a).has(key.toLowerCase()))return MODELING.linkApiTaken;
      if(v.how==='key'&&!keys(v.from,v.to).some(([id])=>id===v.key))return t.noKey;
      const sourceProperty=v.how==='key'?(relation?relation.sourceProperty:v.key):undefined;
      const next={name:key,targetType:b.ref,cardinality:v.how==='key'?'one':v.how==='dataset'?'many':v.card,onDelete:relation?.onDelete||'unlink',displayName:v.name.trim(),inverseDisplayName:v.inverse.trim(),...(sourceProperty?{sourceProperty}:{}),...(backing?{backing}:{})};
      const body=relation?versionRequest(a.raw,metaOf(a.raw)):addLinkRequest(a.raw,next);if(!body)return t.cannotEdit;
      if(relation)body.relations=body.relations.map(r=>r.name===key?next:r);
      return onSave(a,body,relation?t.saved:t.created(v.name.trim()));
    },
  });dialog=DX.ui.dlg;
  if(relation?.backing)void load(dialog.vals);
}
