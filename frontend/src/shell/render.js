import {phrase} from '../core/i18n.js';
import {hydrateMetricView} from '../actions/metric-view.js';
import {hydratePipeline} from '../actions/pipeline.js';
import {S} from '../core/store.js';
import {$,$$,focusKey,focus} from '../core/utils.js';
import {applyPrefs} from '../core/theme.js';
import {branded,watchBrandText} from '../core/brand.js';
import {resetPageObject,applyPageTitle} from '../core/page-title.js';
import {startTessCubes} from '../core/tess-cube.js';
import {renderShell} from './layout.js';
import {renderLayer,placeOverlay} from '../overlays/layer.js';
import {enhanceWorkspaceMenu,bindWorkspaceSearch} from './workspace-switcher.js';
import {sharingId} from './sharing-id.js';
import {placeEditorDrawer} from '../ui/editor-drawer-place.js';
import {placeRunColumnsMenu} from '../ui/runs-columns-place.js';
import {preserveEditors,restoreEditorHosts,reconcileEditors,focusEditor,updateEditorTheme} from '../ui/code-editor.js';
import {hydrateDashboards} from '../actions/dashboards.js';
import {hydrateQuerySnippetForm} from '../actions/query-snippets.js';
import {hydrateCleanRoomEditors} from '../actions/catalog-clean-rooms-notebooks.js';
import {hydrateAuthoring} from '../actions/editor.js';
import {collabAfterRender} from '../actions/collab.js';
import {hydrateAlertEditor} from '../actions/alerts.js';
import {preserveFunctionEditor,hydrateFunctionEditor} from '../ui/function-editor.js';
let rendering=false,again=null;
export function render(options={}){if(rendering){again={overlayOnly:(again?again.overlayOnly:true)&&options.overlayOnly===true};return;}rendering=true;try{draw(options);}finally{rendering=false;}if(again){const next=again;again=null;render(next);}}
// Messages and cards already on screen are not recreated with each render: after changing the HTML, the new child whose outerHTML is equal to the old (same position) is the ANTIGO node.
// So spinner does not restart and what the person opened remains open. What changed (the last response in progress) is the only new node.
const KEEP_THREADS=['.one-thread','.tc-thread'];
// data-persist="key": the live node with the same key returns in place of the new one (animation that cannot start over with each drawing, such as the Tess cube).
function swapShell(){const app=$('#app'),olds=KEEP_THREADS.map(sel=>{const t=$(sel);return t?[...t.children].map(n=>[n,n.outerHTML]):null;});const persist=new Map($$('#app [data-persist]').map(e=>[e.dataset.persist,e]));app.innerHTML=renderShell();$$('#app [data-persist]').forEach(fresh=>{const old=persist.get(fresh.dataset.persist);if(old&&old.tagName===fresh.tagName&&old.getAttribute('class')===fresh.getAttribute('class')&&old.dataset.tess===fresh.dataset.tess)fresh.replaceWith(old);});KEEP_THREADS.forEach((sel,i)=>{const list=olds[i],t=list&&$(sel);if(!t)return;[...t.children].forEach((fresh,j)=>{const old=list[j];if(old&&old[1]===fresh.outerHTML)fresh.replaceWith(old[0]);});});}
function draw({overlayOnly=false}={}){applyPrefs();startTessCubes();const active=document.activeElement,key=focusKey(active),selection=[active?.selectionStart,active?.selectionEnd];const functionEditor=preserveFunctionEditor(),chatBefore=chatSnapshot(),keep=$$('[data-keep]').map(e=>[e.dataset.keep,e.scrollTop,e.scrollLeft]),editors=preserveEditors();let focusedEditor;if(!overlayOnly){resetPageObject();swapShell();}$('#layer').innerHTML=renderLayer();$('.side-top .hc-switch')?.setAttribute('aria-expanded',String(S.ui.overlay?.type==='workspace'));$('#app').inert=S.ui.overlay?.type==='accountDemo';focusedEditor=restoreEditorHosts(editors);reconcileEditors();hydrateFunctionEditor(functionEditor);if(!overlayOnly){hydrateAuthoring();collabAfterRender();hydratePipeline();hydrateMetricView();hydrateAlertEditor();}hydrateQuerySnippetForm();hydrateCleanRoomEditors();hydrateDashboards();keep.forEach(([key,top,left])=>{const e=$(`[data-keep="${CSS.escape(key)}"]`);if(e){e.scrollTop=top;e.scrollLeft=left;}});if(focusedEditor)focusEditor(focusedEditor);else focus(key);const restored=key&&$(key);if(restored?.setSelectionRange&&selection[0]!=null)restored.setSelectionRange(...selection);updateEditorTheme();settleChats(chatBefore);revealActiveTab();if(S.ui.overlay?.type==='workspace')enhanceWorkspaceMenu($('.popover'));if(S.ui.overlay?.type==='profile'&&!sharingId.value())sharingId.ensure().then(id=>{if(id&&S.ui.overlay?.type==='profile')renderOverlay();});placeOverlay();placeEditorDrawer();placeRunColumnsMenu();applyPageTitle(S.ui.route,S.ui.params,branded()?phrase('Datacube'):phrase('Datacube'));watchBrandText();}
bindWorkspaceSearch();
export function renderOverlay(){render({overlayOnly:true});}

const CHATS=[['.one-thread','[data-one-composer]'],['.tess-thread','.tess-form textarea'],['.gr-thread','[data-focus="genie-prompt"]'],['.tc-thread','[data-focus="tc-prompt"]']];
function chatSnapshot(){return CHATS.map(([sel])=>{const e=$(sel);if(!e)return null;const n=scroller(e);return {count:e.children.length,top:n.scrollTop,nearEnd:n.scrollHeight-n.scrollTop-n.clientHeight<48,answered:e.lastElementChild?.classList.contains('tc-answer')===true};});}
// Tess chat: a finished answer shows from its first line (never the empty space after it); a short one ends at the bottom as usual.
function revealAnswer(thread){const answer=thread.lastElementChild,box=scroller(thread);if(!answer?.classList.contains('tc-answer'))return false;const top=answer.getBoundingClientRect().top-box.getBoundingClientRect().top+box.scrollTop-12;box.scrollTop=Math.max(0,Math.min(top,box.scrollHeight-box.clientHeight));return true;}
function revealActiveTab(){const strip=$('.tc-tabs'),tab=strip&&strip.querySelector('.tc-tab.active');if(!tab)return;const a=tab.offsetLeft,b=a+tab.offsetWidth;if(a<strip.scrollLeft+12)strip.scrollLeft=Math.max(0,a-12);else if(b>strip.scrollLeft+strip.clientWidth-16)strip.scrollLeft=b-strip.clientWidth+16;}
// Chat opens in the last message with the field in focus (like Tess); if the person rolled up, it keeps the position.
function settleChats(before){const tcAnchor=S.ui.tessChat?.anchor;if(tcAnchor){S.ui.tessChat.anchor=null;const box=$('.tc-body');if(box){box.scrollTop=tcAnchor.top+(box.scrollHeight-tcAnchor.height);return;}}CHATS.forEach(([sel,composer],i)=>{const e=$(sel);if(!e||!e.children.length)return;const was=before[i];if(sel==='.tc-thread'&&was&&e.lastElementChild?.classList.contains('tc-answer')&&(!was.answered||was.count!==e.children.length)&&revealAnswer(e))return;if(was&&!was.nearEnd&&was.count===e.children.length){scroller(e).scrollTop=was.top;return;}for(let n=e;n&&n!==document.body;n=n.parentElement){if(n.scrollHeight>n.clientHeight+1&&/auto|scroll/.test(getComputedStyle(n).overflowY))n.scrollTop=n.scrollHeight;}if(!was){const c=$(composer);if(c&&!c.disabled&&c.getClientRects().length)c.focus({preventScroll:true});}});}
/** It takes the scroll of open conversation (Tess or Tess panel) to the end; the scroll container is the main area, not the column. */
export function scrollChatToEnd(){CHATS.forEach(([sel])=>{const e=$(sel);if(!e)return;const n=scroller(e);n.scrollTop=n.scrollHeight;});}
function scroller(e){for(let n=e;n&&n!==document.body;n=n.parentElement){if(n.scrollHeight>n.clientHeight+1&&/auto|scroll/.test(getComputedStyle(n).overflowY))return n;}return e;}
