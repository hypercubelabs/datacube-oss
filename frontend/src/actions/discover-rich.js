import {S} from '../core/store.js';
import {feedbackApi} from '../services/feedback-api.js';
import {phrase, t} from '../core/i18n.js';
import {renderOverlay} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {captureRichDoc,normalizeRichDoc,renderRichDoc} from '../ui/rich-text.js';
import {captureSelectionBookmark,restoreSelectionBookmark,selectionFormatState} from '../ui/rich-text-selection.js';
import {RICH_FONTS,RICH_BLOCKS} from '../components/discover-rich-toolbar.js';

let bookmark;
const form=()=>S.ui.discover?.form;
const editable=()=>{const f=form();return f&&!f.saving&&f.canEdit!==false?f:null;};
const editor=()=>document.querySelector('.discover-rich-content');
export function clearRichSelection(){bookmark=null;}
export function rememberRichSelection(){const el=editor(),f=form();if(!el||!f||f.child)return;const value=captureSelectionBookmark(el);if(value){bookmark=value;const format=selectionFormatState(el),node=document.getSelection()?.anchorNode,element=node?.nodeType===1?node:node?.parentElement,style=element&&getComputedStyle(element);f.richControls={...f.richControls,font:RICH_FONTS.includes(format.fontFamily.replace(/["']/g,''))?format.fontFamily.replace(/["']/g,''):'Auto',size:parseFloat(style?.fontSize)||13,align:format.alignment,block:element?.closest('h1,h2,h3,h4,blockquote,pre,p,div')?.tagName.toLowerCase()||'p'};for(const [command,key] of [['bold','bold'],['italic','italic'],['underline','underline'],['insertUnorderedList','unorderedList'],['insertOrderedList','orderedList']])document.querySelector('[data-focus="discover-rich-'+command+'"]')?.setAttribute('aria-pressed',String(format[key]));}}
export function captureDescription(){const el=editor(),f=editable();if(!el||!f)return;for(const font of el.querySelectorAll('font[size="7"]')){font.removeAttribute('size');font.style.fontSize=(f.richControls?.size||48)+'px';}const doc=captureRichDoc(el);f.draft.description=el.innerText;f.draft.descriptionDoc=doc;}
function restore(){const el=editor();if(!editable()||!el)return;el.focus();if(bookmark)restoreSelectionBookmark(el,bookmark);const selected=document.getSelection();if(!selected.rangeCount||!el.contains(selected.anchorNode)){const range=document.createRange();range.selectNodeContents(el);range.collapse(false);selected.removeAllRanges();selected.addRange(range);}return el;}
function mutate(callback){const el=restore();if(!el)return;const before=el.innerHTML;try{callback(el,document.getSelection());captureDescription();rememberRichSelection();}catch(error){el.innerHTML=before;toast(error.message,true);}}
function command(name,value){mutate(()=>document.execCommand(name,false,value));}
function positionRichPopup(){
 const popup=document.querySelector('.discover-rich-popover');
 const dialog=popup?.closest('.discover-domain-dialog');
 const fields=dialog?.querySelector('.discover-domain-body');
 const anchor=dialog?.querySelector(form()?.childOpener||'[data-focus="discover-rich-overflow"]');
 if(!dialog||!fields||!anchor)return;
 const target=anchor.getBoundingClientRect(), frame=dialog.getBoundingClientRect(), body=fields.getBoundingClientRect();
 const inset=16, gap=8, origin=frame.top+dialog.clientTop;
 const firstTop=body.top-origin+gap, lastBottom=body.bottom-origin-gap;
 popup.style.maxHeight=Math.min(360,Math.max(0,lastBottom-firstTop))+'px';
 const height=popup.offsetHeight;
 const below=target.bottom+4-origin, above=target.top-4-origin-height;
 const top=below+height<=lastBottom||above<firstTop?below:above;
 const left=target.left-frame.left-dialog.clientLeft;
 popup.style.left=Math.max(inset,Math.min(dialog.clientWidth-popup.offsetWidth-inset,left))+'px';
 popup.style.top=Math.max(firstTop,Math.min(lastBottom-height,top))+'px';
}
function childRender(){renderOverlay();positionRichPopup();}
function closeChild(){const f=form();if(!f)return;f.child=null;f.richError=null;renderOverlay();}
function fail(error){const f=form();if(!f)return;f.richError=error.message;childRender();}
function markdown(value){
 const visit=node=>{if(Object.hasOwn(node,'text'))return node.text;const text=(node.children||[]).map(visit).join('');if(node.tag==='img')return `![${node.alt||''}](${node.src})`;if(node.tag==='a')return `[${text}](${node.href})`;if(node.tag==='strong')return `**${text}**`;if(node.tag==='em')return `*${text}*`;if(/^h[1-4]$/.test(node.tag))return '#'.repeat(Number(node.tag[1]))+' '+text+'\n\n';if(node.tag==='br')return '\n';if(node.tag==='li')return '- '+text+'\n';if(node.tag==='blockquote')return '> '+text+'\n\n';if(node.tag==='pre')return '```\n'+text+'\n```\n\n';return text+(['p','ul','ol','table','tr'].includes(node.tag)?'\n\n':'');};return (value?.children||[]).map(visit).join('').trim();
}
export const DR={
 discoverRich(el){const f=editable();if(!f)return;rememberRichSelection();const value=el.dataset.value;f.richError=null;f.childOpener='[data-focus="discover-rich-'+value+'"]';
  if(['bold','italic','underline','insertUnorderedList','insertOrderedList'].includes(value)){command(value);return;}
  if(value==='table'){mutate((el,selected)=>{const table=document.createElement('table'),body=table.createTBody();for(let row=0;row<5;row++){const tr=body.insertRow();for(let col=0;col<5;col++){const cell=document.createElement(row===0?'th':'td');cell.append(document.createElement('br'));tr.append(cell);}}const range=selected.getRangeAt(0);range.deleteContents();range.insertNode(table);const trailing=document.createElement('p');trailing.append(document.createElement('br'));table.after(trailing);range.selectNodeContents(table.rows[0].cells[0]);range.collapse(true);selected.removeAllRanges();selected.addRange(range);});return;}
  if(value==='link'){const selected=document.getSelection();f.richLink={url:'',text:editor()?.contains(selected?.anchorNode)?selected.toString():'',newTab:true};}
  if(value==='image')f.richImage={src:'',alt:''};
  f.child=f.child===value?null:value;childRender();if(value==='link')focus('#discover-rich-link');
 },
 discoverRichOption(el){const f=editable();if(!f)return;const {type,value}=el.dataset;f.richControls||={};
  if(type==='block'&&!RICH_BLOCKS.some(([id])=>id===value)||type==='font'&&!RICH_FONTS.includes(value))return;
  closeChild();
  if(type==='block'){f.richControls.block=value;command('formatBlock',value);}
  if(type==='font'){f.richControls.font=value;command('fontName',value==='Auto'?'sans-serif':value);}
  if(type==='size'){const size=Number(value);if(!Number.isInteger(size)||size<8||size>72){toast(phrase('Choose a font size from 8 to 72'),true);return;}f.richControls.size=size;command('fontSize','7');}
  if(type==='alignment'){if(!['left','center','right','justify'].includes(value))return;f.richControls.align=value;command({left:'justifyLeft',center:'justifyCenter',right:'justifyRight',justify:'justifyFull'}[value]);}
  if(type==='color'){const color=getComputedStyle(editor()).getPropertyValue(value==='secondary'?'--text-2':'--text').trim();command('foreColor',color);}
 },
 discoverRichColor(){const f=editable();if(!f)return;const value=f.richColor||'';if(!/^#[a-f\d]{6}$/i.test(value)){fail(new Error(phrase('Enter a six-digit hex color')));return;}closeChild();command('foreColor',value);},
 discoverRichLink(){const f=editable();if(!f)return;let value;try{value=normalizeRichDoc({version:1,children:[{tag:'a',href:f.richLink?.url,newTab:f.richLink?.newTab!==false,children:[]}]}).children[0];}catch(error){fail(error);return;}const text=f.richLink?.text;closeChild();mutate((el,selected)=>{const range=selected.getRangeAt(0),link=document.createElement('a');link.href=value.href;if(value.newTab!==false){link.target='_blank';link.rel='noopener noreferrer';}if(!range.collapsed&&text===selected.toString())link.append(range.extractContents());else{range.deleteContents();link.textContent=text||value.href;}range.insertNode(link);range.setStartAfter(link);range.collapse(true);selected.removeAllRanges();selected.addRange(range);});},
 discoverRichImage(){const f=editable();if(!f||f.richUploading)return;let node;try{node=normalizeRichDoc({version:1,children:[{tag:'img',src:f.richImage.uploadedSrc||f.richImage.src,alt:f.richImage.alt||'',children:[]}]}).children[0];}catch(error){fail(error);return;}closeChild();mutate((el,selected)=>{const range=selected.getRangeAt(0),host=document.createElement('template');host.innerHTML=renderRichDoc({version:1,children:[node]});const img=host.content.firstChild;range.deleteContents();range.insertNode(img);range.setStartAfter(img);range.collapse(true);selected.removeAllRanges();selected.addRange(range);});},
 discoverRichMarkdown(){const f=editable();if(!f)return;captureDescription();f.markdownPreview=markdown(f.draft.descriptionDoc);f.child='markdown';childRender();},
 discoverRichText(){closeChild();focus('[data-focus="discover-domain-description"]');},
 discoverRichFeedback(){const f=editable();if(!f)return;captureDescription();f.child='richFeedback';f.richFeedback='';childRender();},
 // R3G: feedback goes to the server (POST /v1/feedback, with the page and the session person), never stays in the browser alone.
 async discoverRichFeedbackSave(){const f=editable();if(!f||!f.richFeedback?.trim()||f.richSending)return;f.richSending=true;try{await feedbackApi.send(f.richFeedback.slice(0,4000));if(form()!==f)return;f.richSending=false;closeChild();toast(t('discover.richFeedbackSent'));}catch(error){if(form()===f)f.richSending=false;toast(error.message,true);}}
};
export const DRI={
 discoverRichField(el){const f=editable();if(!f)return;const target=f.child==='image'?f.richImage:f.richLink;if(!target)return;target[el.dataset.field]=el.type==='checkbox'?el.checked:el.value;if(el.dataset.field==='src')delete target.uploadedSrc;},
 discoverRichSizeDraft(el){const f=editable();if(f)f.richSizeDraft=el.value;},discoverRichColorDraft(el){const f=editable();if(f)f.richColor=el.value;},discoverRichFeedbackDraft(el){const f=editable();if(f)f.richFeedback=el.value;},
 async discoverRichUpload(el){const f=editable(),file=el.files?.[0];if(!f||!file)return;if(file.size>512*1024){fail(new Error(phrase('Choose an image up to 512 KiB')));return;}f.richUploading=true;try{const src=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error(phrase('Unable to read image')));reader.readAsDataURL(file);});normalizeRichDoc({version:1,children:[{tag:'img',src,alt:'',children:[]}]});if(form()!==f)return;f.richImage.uploadedSrc=src;f.richError=null;}catch(error){if(form()===f)f.richError=error.message;}finally{if(form()===f){f.richUploading=false;childRender();}}}
};
document.addEventListener('selectionchange',rememberRichSelection);
window.addEventListener('resize',positionRichPopup);
document.addEventListener('pointerdown',event=>{if(event.target.closest('.discover-rich-toolbar'))rememberRichSelection();if(event.target.closest('.discover-rich-button,.discover-rich-select'))event.preventDefault();});
document.addEventListener('keydown',event=>{if(event.target.matches('[data-in="discoverRichSizeDraft"]')&&event.key==='Enter'){event.preventDefault();DR.discoverRichOption({dataset:{type:'size',value:event.target.value}});}});
document.addEventListener('paste',event=>{if(!event.target.closest('.discover-rich-content'))return;event.preventDefault();rememberRichSelection();command('insertText',event.clipboardData?.getData('text/plain')||'');});
