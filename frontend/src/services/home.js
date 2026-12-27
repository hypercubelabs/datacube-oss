import {phrase} from '../core/i18n.js';
import {store} from '../core/store.js';
// R4C: List, opening, suggestions and Home search come from the server (product/adapters.js connects list, open, feedback and search
// to /v1/activity, /v1/feedback and /v1/search). Fixed example items and the mounted list of the local state have left.
// Here is only what is browser convenience (hide banner) and search over the list that the adapter delivers.
export const homeService={
  dismissBanner(){return store.update(data=>{data.homePreferences||={};data.homePreferences.bannerDismissed=true;});},
  async search(query,{signal}={}){const items=await this.list(phrase('Suggested'),{signal});return items.filter(item=>`${item.name} ${item.type} ${item.folder}`.toLowerCase().includes(query.toLowerCase()));}
};
