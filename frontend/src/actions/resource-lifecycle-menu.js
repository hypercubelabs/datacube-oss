import {S} from '../core/store.js';
import {openOverlay,closeOverlay} from '../overlays/layer.js';
import {renderOverlay} from '../shell/render.js';
import {LIFECYCLE_TEXT as lt} from '../core/resource-lifecycle-strings.js';
let current;
export function openResourceMenu(el,run,label=lt.delete){openOverlay('resourceLifecycleMenu',el);const overlay=S.ui.overlay;overlay.label=label;current={overlay,run,route:location.hash};renderOverlay();}
export const LIFECYCLE_ACTIONS={resourceLifecycleAction(){const intent=current;if(!intent||intent.overlay!==S.ui.overlay||intent.route!==location.hash)return;current=null;closeOverlay();renderOverlay();return intent.run();}};
window.addEventListener('hashchange',()=>{current=null;});
