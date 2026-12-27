import {phrase} from '../core/i18n.js';
import {store,OWNER} from '../core/store.js';
import {readableMetadata} from './shared-read.js';

export const SETTINGS_THEMES=[{value:'system',label:phrase('Use system default settings')},{value:'dark',label:phrase('Prefer dark')},{value:'light',label:phrase('Prefer light')}];
export const DATE_FORMATS=['YYYY-MM-DD','DD/MM/YY','MM/DD/YY'],TIME_FORMATS=['HH:mm','hh:mm A'];
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
function context(data,{write=false}={}){
 if(store.error()||data?.version!==1||!readableMetadata(data)||!readableMetadata(data.preferences))throw Error(phrase('Local settings are unavailable. Existing data was preserved.'));
 let canEdit=true;
 for(const value of [data,data.preferences]){
  for(const key of ['readOnly','readonly','protected','canEdit'])if(Object.hasOwn(value,key)&&typeof value[key]!=='boolean')throw Error(phrase('Local settings permissions have an unsupported format.'));
  if(Object.hasOwn(value,'permissions')&&!plain(value.permissions))throw Error(phrase('Local settings permissions have an unsupported format.'));
  if(plain(value.permissions)&&Object.hasOwn(value.permissions,'canEdit')&&typeof value.permissions.canEdit!=='boolean')throw Error(phrase('Local settings permissions have an unsupported format.'));
  canEdit&&=!(value.readOnly===true||value.readonly===true||value.protected===true||value.canEdit===false||value.permissions?.canEdit===false);
 }
 if(write&&!canEdit)throw Error(phrase('Local settings are read-only.'));
 const {theme,language='English',plotly=true,dateFormat='YYYY-MM-DD',timeFormat='HH:mm'}=data.preferences;
 if(typeof plotly!=='boolean'||!DATE_FORMATS.includes(dateFormat)||!TIME_FORMATS.includes(timeFormat))throw Error(phrase('Local settings have an unsupported value. Existing data was preserved.'));
 if(!SETTINGS_THEMES.some(option=>option.value===theme)||typeof language!=='string'||!language.trim()||language.length>128||/[\u0000-\u001f\u007f]/u.test(language))throw Error(phrase('Local settings have an unsupported value. Existing data was preserved.'));
 return {theme,language,plotly,dateFormat,timeFormat,canEdit,profile:{displayName:OWNER,groups:['account users','admins','users']}};
}
function fresh({notify=true}={}){return context(store.refresh({notify}));}
export const settingsService={
 async get({signal}={}){signal?.throwIfAborted();const result=fresh();signal?.throwIfAborted();return result;},
 snapshot(){return fresh();},
 set(key,value){
  const valid=key==='theme'?SETTINGS_THEMES.some(option=>option.value===value):key==='language'?value==='English':key==='plotly'?typeof value==='boolean':key==='dateFormat'?DATE_FORMATS.includes(value):key==='timeFormat'?TIME_FORMATS.includes(value):false;
  if(!valid)throw Error(phrase('Choose a supported local setting.'));
  store.update(data=>{context(data,{write:true});data.preferences[key]=value;},{fresh:true});
  return context(store.get());
 }
};
// Side-panel widths are a presentation preference of this browser only; they never reach the server.
const KEY='datacube.panelWidths.v1';
const read=()=>{try{const value=JSON.parse(localStorage.getItem(KEY)||'{}');return value&&typeof value==='object'?value:{};}catch{return {};}};
export function panelWidth(key,min=200,max=500){const value=Number(read()[key]);return Number.isFinite(value)&&value>=min&&value<=max?value:null;}
export function savePanelWidth(key,width){try{const all=read();all[key]=Math.round(width);localStorage.setItem(KEY,JSON.stringify(all));}catch{/* storage unavailable: the width stays for this page only */}}
export const panelCollapsed=key=>read()[key+':collapsed']===1;
export function savePanelCollapsed(key,value){try{const all=read();all[key+':collapsed']=value?1:0;localStorage.setItem(KEY,JSON.stringify(all));}catch{/* storage unavailable: the choice stays for this page only */}}
