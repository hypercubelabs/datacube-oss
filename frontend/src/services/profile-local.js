import {phrase} from '../core/i18n.js';
const KEY='databricks.profile.local.v1',VERSION=1,OWNER='Local user';
const message=phrase('Local profile data is unavailable. Existing data was preserved.');
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const clone=value=>structuredClone(value);
const readOnlyMessage=phrase('Local profile data is read-only. Your current draft was kept.');
function validate(value){
 if(!plain(value)||value.version!==VERSION||!plain(value.session)||!['active','ended'].includes(value.session.status)||typeof value.session.owner!=='string'||value.session.owner!==OWNER||!plain(value.feedback)||typeof value.feedback.draft!=='string'||value.feedback.draft.length>4000||typeof value.feedback.saved!=='string'||value.feedback.saved.length>4000)throw Error(message);
 for(const row of [value,value.session,value.feedback]){for(const key of ['readOnly','readonly','protected','canEdit'])if(Object.hasOwn(row,key)&&typeof row[key]!=='boolean')throw Error(message);if(row.permissions!==undefined&&(!plain(row.permissions)||Object.hasOwn(row.permissions,'canEdit')&&typeof row.permissions.canEdit!=='boolean'))throw Error(message);}
 return value;
}
function read(){
 let raw;try{raw=localStorage.getItem(KEY);}catch{throw Error(message);}
 if(raw===null)return {version:VERSION,session:{status:'active',owner:OWNER},feedback:{draft:'',saved:''}};
 try{return validate(JSON.parse(raw));}catch{throw Error(message);}
}
function write(next){
 validate(next);let text;try{text=JSON.stringify(next);if(text.length>12000)throw Error();localStorage.setItem(KEY,text);}catch{throw Error('Local profile data could not be saved. Your current draft was kept.');}
 return clone(next);
}
function locked(...values){return values.some(value=>plain(value)&&(value.readOnly===true||value.readonly===true||value.protected===true||value.canEdit===false||plain(value.permissions)&&value.permissions.canEdit===false));}
function commit(change,section){const current=read();if(locked(current,current[section]))throw Error(readOnlyMessage);const next=clone(current);change(next);return write(next);}
export const profileLocal={
 key:KEY,
 session(){try{return {status:read().session.status};}catch{return {status:'error',error:message};}},
 endSession(){return {status:commit(data=>{data.session.status='ended';},'session').session.status};},
 resumeSession(){return {status:commit(data=>{data.session.status='active';},'session').session.status};}
 // R3G: feedback is no longer in the browser; the profile menu sends to the server (POST /v1/feedback).
};
export function profileLocalSessionPage(state=profileLocal.session(),error=''){
 const retry=`<button class="btn" data-a="profileLocalRetry">${phrase`Try again`}</button>`;
 const safeError=['Local profile data could not be saved. Your current draft was kept.',readOnlyMessage].includes(error)?`<p role="alert">${error}</p>`:'';
 if(state.status==='active')return '';
 if(state.status==='error')return `<main class="profile-local-session"><h1>${phrase`Local session unavailable`}</h1><p role="alert">${message}</p>${retry}</main>`;
 return `<main class="profile-local-session"><h1>${phrase`Local session ended`}</h1><p>${phrase`This preview session is stored only on this device. Your local data was preserved.`}</p>${safeError}<button class="btn primary" data-a="profileLocalResume" data-focus="profile-local-resume">${phrase`Resume local preview`}</button></main>`;
}
