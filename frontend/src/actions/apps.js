import {S,store} from '../core/store.js';
import {render} from '../shell/render.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {phrase, t} from '../core/i18n.js';
import {appsState} from '../pages/apps.js';

const guard=fn=>(...args)=>{try{return fn(...args);}catch(error){toast(error.message||phrase('This action is unavailable.'),true,{placement:'side'});}};
const openPop=(type,el,extra={})=>{if(S.ui.overlay?.type===type){closeOverlay();render();return;}openOverlay(type,el);Object.assign(S.ui.overlay,extra);render();};
const closePop=()=>{if(/^apps[A-Z]/.test(S.ui.overlay?.type||''))closeOverlay();};
// DAT-279 (CMP-06): Without the Apps server in this installation, nothing is created, started, stopped or deleted; the screens show the reason.
const unavailable=()=>{toast(t('apps.unavailable'),true,{placement:'side'});};

export const APA={
 appsDismissBanner:guard(()=>{store.update(data=>{data.homePreferences||={};data.homePreferences.appsBannerDismissed=true;});render();}),
 appsRefresh:unavailable,
 appsMenu(el){const kind=el.dataset.menu;if(kind)return openPop('apps'+kind[0].toUpperCase()+kind.slice(1),el);if(el.dataset.id)return openPop('appsRow',el,{id:el.dataset.id});},
 appsCreator(el){appsState().creator=el.dataset.value;closePop();render();},
 appsStatus(el){appsState().status=el.dataset.value==='Any'?'':el.dataset.value;closePop();render();},
 appsUpdated(el){appsState().updated=el.dataset.value==='Any'?'':el.dataset.value;closePop();render();},
 appsClearCreator(el,event){event?.stopPropagation();appsState().creator='any';closePop();render();},
 appsFavorites(){const u=appsState();u.favorites=!u.favorites;render();},
 appsMarketplace(){const u=appsState();u.marketplace=!u.marketplace;render();},
 appsClearFilters(){Object.assign(appsState(),{query:'',creator:'me',status:'',updated:'',favorites:false,marketplace:false});closePop();render();},
 appsTab(el){appsState().tab=el.dataset.value;render();},
 appsNewFrom:unavailable,
 appsStart:unavailable,
 appsStop:unavailable,
 appsDelete:unavailable,
 appsConfirmDelete:unavailable,
 appsSpaceScope(el){appsState().spaceDraft.scope=el.dataset.value;render();},
 appsSpacePreview(){const u=appsState();u.preview=!u.preview;render();},
 mgNewNote(){toast(phrase('Browsing folders and choosing options is unavailable in Datacube.'),false,{placement:'side'});},
 appsSpaceFilter(){toast(phrase('There are no spaces to filter in Datacube.'),false,{placement:'side'});},
 appsSpaceDelete:unavailable
};
export const API={
 appsQuery(el){appsState().query=el.value;render();focus('[data-in="appsQuery"]');},
 appsName(el){if(S.ui.overlay?.type==='appsNew')S.ui.overlay.name=el.value;},
 mgNewName(el){if(S.ui.overlay?.type==='migrationNew')S.ui.overlay.name=el.value;},
 mgNewPath(){},
 appsCreatorQuery(){},
 appsSpaceQuery(){},
 appsSpaceName(el){appsState().spaceDraft.name=el.value;},
 appsSpaceDescription(el){appsState().spaceDraft.description=el.value;},
 appsSpaceRbac(el){appsState().spaceDraft.rbac=el.value;render();}
};
export const APS={
 appsCreate:unavailable,
 appsSpaceCreate:unavailable
};
