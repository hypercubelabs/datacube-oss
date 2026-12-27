import {readExtraction,startExtraction,mediaState} from '../services/media-extraction.js';
import {objectView} from '../services/object-view-state.js';
import {render} from '../shell/render.js';
async function refresh(work){const view=objectView(),promise=work();render();await promise;if(objectView()===view)render();}
export const MEDIA_ACTIONS={
  mediaExtract:el=>refresh(()=>startExtraction(el.dataset.property)),
  mediaRefresh:el=>refresh(()=>readExtraction(el.dataset.property)),
  mediaMore:el=>refresh(()=>readExtraction(el.dataset.property,{more:true})),
};
export const MEDIA_INPUTS={mediaLanguage(el){const state=mediaState(el.dataset.property);if(state&&!state.busy&&['auto','pt','en'].includes(el.value))state.language=el.value;}};
export const MEDIA_SUBMITS={mediaSearch:form=>{const state=mediaState(form.dataset.property);if(!state||state.busy)return;state.q=String(new FormData(form).get('q')||'').trim();return refresh(()=>readExtraction(form.dataset.property));}};
