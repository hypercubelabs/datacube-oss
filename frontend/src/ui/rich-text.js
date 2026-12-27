import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';

const TAGS=new Set(['p','div','strong','em','u','s','ul','ol','li','br','span','h1','h2','h3','h4','a','table','tbody','tr','th','td','blockquote','pre','code','img']);
const FONT_ALIASES=new Map([['Auto','sans-serif'],['Arial','Arial'],['Brush Script MT','Brush Script MT'],['Courier New','Courier New'],['Georgia','Georgia'],['Impact','Impact'],['Tahoma','Tahoma'],['Times New Roman','Times New Roman'],['Trebuchet MS','Trebuchet MS'],['Verdana','Verdana'],['sans-serif','sans-serif'],['serif','serif'],['monospace','monospace']]);
const FONTS=new Set(FONT_ALIASES.keys());
const BLOCK_ELEMENTS=new Set(['address','article','aside','caption','dd','details','div','dl','dt','figcaption','figure','footer','header','main','nav','section','summary']);
const NAMED_COLORS=new Set(['black','blue','brown','gray','green','grey','orange','pink','purple','red','white','yellow']);
const MAX_IMAGE_BYTES=512*1024,MAX_DOCUMENT_IMAGE_BYTES=1024*1024;
const safeLink=value=>{if(typeof value!=='string'||value.length>2048)throw new Error(phrase('Invalid link.'));try{const url=new URL(value);if(!['http:','https:'].includes(url.protocol))throw new Error();return url.href;}catch{throw new Error(phrase('Use an HTTP or HTTPS link.'));}};
function decodeBase64(value){
 if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw new Error(phrase('Image data must use strict base64.'));
 const binary=typeof atob==='function'?atob(value):typeof Buffer!=='undefined'?Buffer.from(value,'base64').toString('binary'):null;
 if(binary==null)throw new Error(phrase('Image data cannot be decoded.'));
 return Uint8Array.from(binary,character=>character.charCodeAt(0));
}
function matchesSignature(mime,bytes){
 const starts=(...signature)=>signature.every((value,index)=>bytes[index]===value);
 if(mime==='image/png')return bytes.length>=8&&starts(137,80,78,71,13,10,26,10);
 if(mime==='image/jpeg')return bytes.length>=3&&starts(255,216,255);
 if(mime==='image/gif')return bytes.length>=6&&(starts(71,73,70,56,55,97)||starts(71,73,70,56,57,97));
 return mime==='image/webp'&&bytes.length>=12&&starts(82,73,70,70)&&bytes[8]===87&&bytes[9]===69&&bytes[10]===66&&bytes[11]===80;
}
function safeImage(value){
 if(typeof value!=='string'||!value||/[\u0000-\u001f]/.test(value))throw new Error(phrase('Invalid image source.'));
 if(/^https?:\/\//i.test(value))return {src:safeLink(value),bytes:0};
 const match=value.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/i);
 if(!match)throw new Error(phrase('Use an HTTP(S) or raster data image.'));
 const mime=match[1].toLowerCase(),bytes=decodeBase64(match[2]);
 if(bytes.byteLength>MAX_IMAGE_BYTES)throw new Error(phrase('Image is too large.'));
 if(!matchesSignature(mime,bytes))throw new Error(phrase('Image data does not match its declared format.'));
 return {src:value,bytes:bytes.byteLength};
}
function safeColor(value){
 if(typeof value!=='string')return null;
 const color=value.trim();
 if(/^#[a-f\d]{3,8}$/i.test(color))return color;
 const rgb=color.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|0?\.\d+|1))?\s*\)$/i);
 if(rgb&&rgb.slice(1,4).every(component=>Number(component)<=255))return color;
 return NAMED_COLORS.has(color.toLowerCase())?color:null;
}
function normalizeStyle(value){
 if(value==null)return undefined;
 if(typeof value!=='object'||Array.isArray(value))throw new Error(phrase('Invalid text style.'));
 const result={};
 for(const [key,item] of Object.entries(value)){
  if(key==='color'&&safeColor(item))result.color=safeColor(item);
  else if(key==='fontSize'&&typeof item==='number'&&Number.isFinite(item)&&item>=8&&item<=72)result.fontSize=item;
  else if(key==='fontFamily'&&FONTS.has(item))result.fontFamily=FONT_ALIASES.get(item);
  else if(key==='textAlign'&&['left','center','right','justify'].includes(item))result.textAlign=item;
  else throw new Error(phrase('Unsupported text style.'));
 }
 return Object.keys(result).length?result:undefined;
}
/** Persist a bounded document tree, never executable HTML. Unknown shapes fail closed. */
export function normalizeRichDoc(value){
 if(value==null)return null;
 if(typeof value!=='object'||Array.isArray(value)||value.version!==1||!Array.isArray(value.children))throw new Error(phrase('Unsupported rich text document.'));
 let nodes=0,characters=0,imageBytes=0;
 const visit=(node,depth)=>{
  if(++nodes>1000||depth>12||!node||typeof node!=='object'||Array.isArray(node))throw new Error(phrase('Rich text document is too large or invalid.'));
  if(Object.hasOwn(node,'text')){if(typeof node.text!=='string'||Object.keys(node).some(key=>key!=='text'))throw new Error(phrase('Invalid text node.'));characters+=node.text.length;if(characters>30000)throw new Error(phrase('Description is too long.'));return {text:node.text};}
  if(!TAGS.has(node.tag)||!Array.isArray(node.children))throw new Error(phrase('Unsupported rich text node.'));
  const allowed=node.tag==='img'?['tag','children','src','alt']:node.tag==='a'?['tag','children','href','newTab','style']:['tag','children','style'];
  if(Object.keys(node).some(key=>!allowed.includes(key)))throw new Error(phrase('Unsupported rich text node.'));
  if(node.tag==='img'){
   if(node.children.length||typeof node.alt!=='string'||node.alt.length>500)throw new Error(phrase('Invalid image node.'));
   const image=safeImage(node.src);imageBytes+=image.bytes;
   if(imageBytes>MAX_DOCUMENT_IMAGE_BYTES)throw new Error(phrase('Images are too large.'));
   characters+=node.alt.length;if(characters>30000)throw new Error(phrase('Description is too long.'));
   return {tag:'img',children:[],src:image.src,alt:node.alt};
  }
  const result={tag:node.tag,children:node.children.map(child=>visit(child,depth+1))},style=normalizeStyle(node.style);
  if(node.href!=null){if(node.tag!=='a')throw new Error(phrase('Invalid link node.'));result.href=safeLink(node.href);}
  if(node.newTab!=null){if(node.tag!=='a'||typeof node.newTab!=='boolean')throw new Error(phrase('Invalid link target.'));result.newTab=node.newTab;}
  if(style)result.style=style;
  return result;
 };
 return {version:1,children:value.children.map(node=>visit(node,0))};
}
export function renderRichDoc(value,fallback=''){
 let doc;try{doc=normalizeRichDoc(value);}catch{return esc(fallback).replace(/\n/g,'<br>');}
 if(!doc)return esc(fallback).replace(/\n/g,'<br>');
 const render=node=>{
  if(Object.hasOwn(node,'text'))return esc(node.text);
  const styles=Object.entries(node.style||{}).map(([key,item])=>`${{fontSize:'font-size',fontFamily:'font-family',textAlign:'text-align',color:'color'}[key]}:${key==='fontSize'?item+'px':item}`).join(';');
  if(node.tag==='img')return `<img class="rich-text-image" src="${esc(node.src)}" alt="${esc(node.alt)}" referrerpolicy="no-referrer" loading="lazy">`;
  const attrs=(styles?` style="${esc(styles)}"`:'')+(node.tag==='a'&&node.href?` href="${esc(node.href)}"${node.newTab===false?'':` target="_blank" rel="noopener noreferrer"`}`:'');
  return node.tag==='br'?'<br>':`<${node.tag}${attrs}>${node.children.map(render).join('')}</${node.tag}>`;
 };
 return doc.children.map(render).join('');
}
/** Capture the editable's visible structure without preserving pasted active markup. */
export function captureRichDoc(element){
 if(!element||typeof element!=='object')return normalizeRichDoc({version:1,children:[]});
 const walk=node=>{
  if(node.nodeType===3)return [{text:node.textContent||''}];
  if(node.nodeType!==1||['SCRIPT','STYLE','IFRAME','OBJECT','SVG'].includes(node.tagName))return [];
  if(node.tagName==='IMG'){
   try{return [{tag:'img',children:[],src:safeImage(node.getAttribute('src')||'').src,alt:node.getAttribute('alt')||''}];}catch{return [];}
  }
  const children=[...node.childNodes].flatMap(walk),raw=node.tagName.toLowerCase(),tag=({b:'strong',i:'em',strike:'s',font:'span'})[raw]||raw;
  // Keep text from foreign pasted nodes in the safe v1 shape; structural blocks
  // become paragraphs, while unknown inline wrappers are intentionally unwrapped.
  if(!TAGS.has(tag))return BLOCK_ELEMENTS.has(raw)?[{tag:'p',children}]:children;
  const result={tag,children},style={};
  const color=safeColor(node.style?.color||node.getAttribute('color'));if(color)style.color=color;
  const size=parseFloat(node.style?.fontSize);if(Number.isFinite(size)&&size>=8&&size<=72)style.fontSize=size;
  const font=(node.style?.fontFamily||node.getAttribute('face')||'').replace(/["']/g,'');if(FONTS.has(font))style.fontFamily=FONT_ALIASES.get(font);
  const alignment=node.style?.textAlign||node.getAttribute('align');if(['left','center','right','justify'].includes(alignment))style.textAlign=alignment;
  if(raw==='font'&&node.getAttribute('size'))style.fontSize=({1:10,2:13,3:16,4:18,5:24,6:32,7:48})[node.getAttribute('size')]||13;
  if(tag==='a'){try{result.href=safeLink(node.getAttribute('href'));result.newTab=String(node.getAttribute('target')||'').toLowerCase()==='_blank';}catch{return children;}}
  if(Object.keys(style).length)result.style=style;
  return [result];
 };
 return normalizeRichDoc({version:1,children:[...element.childNodes].flatMap(walk)});
}
