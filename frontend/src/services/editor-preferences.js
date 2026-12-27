import {phrase} from '../core/i18n.js';
import {store} from '../core/store.js';
import {EDITOR_SETTINGS_BY_KEY,EDITOR_SETTINGS_FIELDS,editorSettingsDefaults} from '../core/editor-settings-schema.js';

const copy=value=>structuredClone(value);
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const MAX_KEYS=64;
const themeToValue={system:'Use system default settings',dark:'Dark mode',light:'Light mode'};
const valueToTheme=Object.fromEntries(Object.entries(themeToValue).map(([key,value])=>[value,key]));
const abort=signal=>{if(!signal?.aborted)return;if(typeof signal.throwIfAborted==='function')signal.throwIfAborted();throw signal.reason||new DOMException('The operation was aborted.','AbortError');};

function flags(value){
 if(!plain(value))throw new Error(phrase('Editor preferences have an unsupported format; existing data was preserved'));
 for(const key of ['readOnly','readonly','canEdit','canView','private','hidden','accessible','protected'])if(Object.hasOwn(value,key)&&typeof value[key]!=='boolean')throw new Error(phrase('Editor preferences have unsupported permissions; existing data was preserved'));
 if(Object.hasOwn(value,'permissions')&&!Array.isArray(value.permissions)&&!plain(value.permissions))throw new Error(phrase('Editor preferences have unsupported permissions; existing data was preserved'));
 if(plain(value.permissions))for(const key of ['readOnly','readonly','canEdit','canView','private','hidden','accessible','protected'])if(Object.hasOwn(value.permissions,key)&&typeof value.permissions[key]!=='boolean')throw new Error(phrase('Editor preferences have unsupported permissions; existing data was preserved'));
 const permissions=plain(value.permissions)?value.permissions:{};
 if(value.private===true||value.hidden===true||value.canView===false||value.accessible===false||permissions.private===true||permissions.hidden===true||permissions.canView===false||permissions.accessible===false)throw new Error(phrase('Editor preferences are unavailable'));
 return value.readOnly===true||value.readonly===true||value.canEdit===false||value.protected===true||permissions.readOnly===true||permissions.readonly===true||permissions.canEdit===false||permissions.protected===true;
}
function valid(field,value){
 if(field.type==='boolean')return typeof value==='boolean';
 if(field.type==='number')return Number.isInteger(value)&&value>=field.min&&value<=field.max;
 return typeof value==='string'&&field.options.includes(value);
}
function namespace(data,{write=false}={}){
 const rootReadOnly=flags(data),preferences=data.preferences;
 if(!plain(preferences))throw new Error(phrase('Editor preferences have an unsupported format; existing data was preserved'));
 const preferencesReadOnly=flags(preferences),current=preferences.editorSettings;
 if(current!==undefined&&!plain(current))throw new Error(phrase('Editor preferences have an unsupported format; existing data was preserved'));
 const settings=current||{};
 if(Object.keys(settings).length>MAX_KEYS)throw new Error(phrase('Editor preferences exceed the supported local quota; existing data was preserved'));
 const settingsReadOnly=flags(settings);
 for(const [key,value] of Object.entries(settings)){const field=EDITOR_SETTINGS_BY_KEY.get(key);if(field&&!valid(field,value))throw new Error(phrase('Editor preferences contain an invalid value; existing data was preserved'));}
 if(write&&(rootReadOnly||preferencesReadOnly||settingsReadOnly))throw new Error(phrase('Editor preferences are read-only'));
 return settings;
}
function values(data){
 const settings=namespace(data),result=editorSettingsDefaults();
 for(const field of EDITOR_SETTINGS_FIELDS)if(field.theme)result[field.key]=themeToValue[data.preferences.theme]||field.defaultValue;else if(Object.hasOwn(settings,field.key))result[field.key]=settings[field.key];
 return result;
}

export const editorPreferences={
 valuesFrom(data){return copy(values(data));},
 get({signal}={}){abort(signal);const data=store.refresh({notify:true});if(store.error())throw new Error(phrase('Local editor preferences could not be read; existing data was preserved'));const result=values(data);abort(signal);return copy(result);},
 set(key,value){
  const field=EDITOR_SETTINGS_BY_KEY.get(key);if(!field)throw new Error(phrase('Choose a supported editor setting'));
  if(!valid(field,value))throw new Error(phrase('Choose a valid editor setting value'));
  let saved;
  store.update(data=>{const current=namespace(data,{write:true});if(!field.theme&&Object.keys(current).length>=MAX_KEYS&&!Object.hasOwn(current,key))throw new Error(phrase('Editor preferences exceed the supported local quota'));const next={...current};if(field.theme)data.preferences.theme=valueToTheme[value];else next[key]=value;data.preferences={...data.preferences,editorSettings:next};saved=values(data);},{fresh:true});
  return copy(saved);
 }
};
