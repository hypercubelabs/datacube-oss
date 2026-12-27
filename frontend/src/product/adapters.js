// Composition root for data sources: the original screens keep their service interfaces, and these
// adapters point the ones that have a backend at the real API. Nothing here invents data.
import {phrase} from '../core/i18n.js';
import {homeService} from '../services/home.js';
import {searchApi} from '../services/search-api.js';
import {homeItems} from '../services/activity-api.js';
import {feedbackApi} from '../services/feedback-api.js';
import {request} from '../real/api.js';
// Home › Datacube AI Gateway: the model services of the AI Gateway the person can read (GET /v1/ai-gateway/registry), opening in AI Gateway.
async function gatewayItems(signal){const body=(await request('/v1/ai-gateway/registry',{signal})).body;if(!body||!Array.isArray(body.models))throw Error(phrase('The server returned an incompatible AI Gateway registry.'));return body.models.slice(0,10).map(model=>({id:model.ref.id,name:model.ref.id,type:'Model service',folder:model.providerModelId,viewed:null,href:'#/ai-gateway?tab=models&id='+encodeURIComponent(model.ref.id),resourceKind:'model'}));}
import {S} from '../core/store.js';

// Home uses the activity and feedback of the person on the server.
const dismissOriginal=homeService.dismissBanner;
Object.assign(homeService,{
 async list(category,{signal}={}){signal?.throwIfAborted();return category==='Datacube AI Gateway'?gatewayItems(signal):homeItems(category,signal);},
 open(id){const item=(S.ui.homeItems||[]).find(row=>row.id===id);if(!item?.href)throw Error(phrase('This item is unavailable.'));return item.href;},
 // Good / Bad suggestion: recorded on the server (POST /v1/feedback); pressing the answer already given does not send it again.
 async feedback(id,value){const item=(S.ui.homeItems||[]).find(row=>row.id===id);if(!item)throw Error(phrase('This suggestion is unavailable.'));const answers=S.ui.homeFeedback||={};if(answers[id]===value)return;await feedbackApi.suggestion(item,value);answers[id]=value;},
 dismissBanner(){return dismissOriginal.call(homeService);},
 async search(query,{signal}={}){return (await searchApi.list({query,limit:50,signal})).map(item=>({...item,folder:item.path}));},
});
