import {S,uid} from '../core/store.js';
import {EU} from '../core/editor-state.js';
import {authoring} from '../services/authoring.js';
import {editorRemote} from '../services/editor-remote.js';
import {sessionInfo} from '../core/session-info.js';
import {queryResult} from '../components/query-visualizations.js';
import {visualizationError} from '../components/result-chart.js';
import {isNumericType} from '../core/numeric-type.js';
import {QUERY_VISUALIZATION as t} from '../core/query-visualization-strings.js';
import {openForm,openConfirm} from './dx-dialog.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {render,renderOverlay} from '../shell/render.js';
import {esc} from '../core/utils.js';
import {toast} from '../ui/toast.js';
const scope=()=>JSON.stringify(sessionInfo.get());
function selected(el){const id=el.dataset.query??EU.focusedId??EU.activeId;return S.ui.route==='editor'&&[EU.activeId,EU.splitId].includes(id)?authoring.get(id):null;}
const signature=s=>JSON.stringify([s.resource.content,s.resource.parameters,s.resource.visualizations,s.sourceSignature]);
const valid=(s,view,identity)=>S.ui.route==='editor'&&location.hash===view&&scope()===identity&&authoring.get(s.id)===s&&[EU.activeId,EU.splitId].includes(s.id);
async function fresh(s){const output=s.outputs[s.resource.primaryCellId],data=queryResult(s);if(!data)throw Error(t.unavailable);const identity=scope(),view=location.hash;s.visualizationValidating=true;render();try{const next=await editorRemote.refreshResult(data);if(!valid(s,view,identity)||s.outputs[s.resource.primaryCellId]!==output)throw Error(t.changed);output.result={...next,kind:'table'};return next;}catch(e){if(authoring.get(s.id)===s&&s.outputs[s.resource.primaryCellId]===output){s.outputs[s.resource.primaryCellId]={id:output.id,status:'error',message:e.message};}throw e;}finally{s.visualizationValidating=false;render();}}
const choose=(key,label,options,extra={})=>({key,label,type:'select',options,req:true,...extra});
function patch(s,list){authoring.assertEdit(s.id);authoring.patch(s.id,{visualizations:list});authoring.persistDraft(s.id);toast(t.draft);render();}
async function edit(el,rename=false){const s=selected(el);if(!s)return;authoring.assertEdit(s.id);let data;try{data=await fresh(s);}catch(e){toast(e.message,true);return;}
 const old=s.resource.visualizations?.find(v=>v.id===el.dataset.id);if(el.dataset.id&&!old)return;if(!old&&(s.resource.visualizations??[]).length>=20)return toast(t.limit,true);
 const view=location.hash,identity=scope(),before=signature(s),run=data.runId,cols=data.columns.map(c=>[c.name,c.name]),numbers=data.columns.filter(c=>isNumericType(c.type)).map(c=>[c.name,c.name]),vals={title:old?.title??t.add,kind:old?.kind??'bar',x:old?.mapping?.x??cols[0]?.[0]??'',y:old?.mapping?.y??(numbers[0]?[numbers[0][0]]:[]),value:old?.mapping?.value??numbers[0]?.[0]??'',columns:old?.mapping?.columns??cols.slice(0,100).map(([n])=>n)};
 openForm({title:rename?t.rename:old?t.edit:t.create,wide:true,vals,label:t.save,note:t.draft,fields:v=>[{key:'title',label:t.title,req:true},...(rename?[]:[choose('kind',t.type,t.kinds),...(v.kind==='table'?[choose('columns',t.columns,cols,{type:'multiselect'})]:v.kind==='counter'?[choose('value',t.value,numbers)]:[choose('x',t.x,cols),choose('y',t.y,numbers,{type:'multiselect'})])])],run(v){if(!valid(s,view,identity)||signature(s)!==before||queryResult(s)?.runId!==run)return t.changed;const title=String(v.title??'').trim();if(!title||title.length>120)return t.changed;const made=rename?{...old,title}:{id:old?.id??uid(),title,kind:v.kind,mapping:v.kind==='table'?{columns:v.columns}:v.kind==='counter'?{value:v.value}:{x:v.x,y:v.y}};const error=visualizationError(made,data);if(error)return error;const list=[...(s.resource.visualizations??[])];if(old)list[list.findIndex(x=>x.id===old.id)]=made;else list.push(made);patch(s,list);s.activeVisualization=made.id;}});
}
export const QV={
 async queryVisualizationSelect(el){const s=selected(el);if(!s||s.visualizationValidating)return;if(!el.dataset.id){s.activeVisualization=null;render();return;}if(!s.resource.visualizations?.some(v=>v.id===el.dataset.id))return;try{await fresh(s);s.activeVisualization=el.dataset.id;render();}catch(e){toast(e.message,true);}},
 queryVisualizationAdd:el=>edit(el),queryVisualizationEdit:el=>edit(el),queryVisualizationRename:el=>edit(el,true),
 queryVisualizationMenu(el){const s=selected(el);if(!s?.canEdit||!s.resource.visualizations?.some(v=>v.id===el.dataset.id))return;openOverlay('queryVisualizationMenu',el);Object.assign(S.ui.overlay,{query:s.id,id:el.dataset.id});renderOverlay();},
 queryVisualizationDuplicate(el){const s=selected(el);if(!s)return;const old=s.resource.visualizations?.find(v=>v.id===el.dataset.id);if(!old)return;if(s.resource.visualizations.length>=20)return toast(t.limit,true);patch(s,[...s.resource.visualizations,{...structuredClone(old),id:uid(),title:t.copy(old.title).slice(0,120)}]);closeOverlay();renderOverlay();},
 queryVisualizationRemove(el){const s=selected(el),id=el.dataset.id;if(!s?.resource.visualizations?.some(v=>v.id===id))return;const view=location.hash,identity=scope(),before=signature(s);closeOverlay();openConfirm({title:t.removeTitle,text:t.removeText,label:t.remove,danger:true,run(){if(!valid(s,view,identity)||signature(s)!==before)return t.changed;patch(s,s.resource.visualizations.filter(v=>v.id!==id));if(s.activeVisualization===id)s.activeVisualization=null;}});},
};
export function queryVisualizationOverlay(o){if(o?.type!=='queryVisualizationMenu')return null;const attrs=`data-query="${esc(o.query)}" data-id="${esc(o.id)}"`;return [['queryVisualizationEdit',t.edit],['queryVisualizationRename',t.rename],['queryVisualizationDuplicate',t.duplicate],['queryVisualizationRemove',t.remove]].map(([action,label])=>`<button class="menu-item" role="menuitem" data-a="${action}" ${attrs}>${esc(label)}</button>`).join('');}

window.addEventListener('focus',()=>{if(S.ui.route!=='editor')return;const s=authoring.get(EU.focusedId??EU.activeId);if(s&&!s.visualizationValidating&&queryResult(s))void fresh(s).catch(()=>{});});
