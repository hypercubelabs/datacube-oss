// DAT-12: actions of the Developer Console: applications (create, edit, delete), choice of types and actions, language and endpoint of the
// API reference, copy buttons, SDK generation, simulated tokens (generate, show once, revoke) and the OAuth redirect URL.
import {render} from '../shell/render.js';
import {S} from '../core/store.js';
import {T} from '../core/foundry-strings-dev.js';
import {M,allTypes} from '../services/dx-data.js';
import {C,appsOf,appById,activeTokens,createApp,patchApp,removeApp,createToken,revokeToken,removeToken,generateSdk,scopeOptions,sdkVersion} from '../services/dx-sdk.js';
import {openForm,openConfirm,openInfo,toast} from './dx-dialog.js';
import {codeBox} from '../pages/developer-console.js';

const t=T.dc;
const go=h=>{location.hash=h.replace(/^#/,'');};
const params=()=>S.ui.params||{};
const nameTaken=(name,except)=>appsOf().some(a=>a.id!==except&&a.name.trim().toLowerCase()===name.trim().toLowerCase());

export async function copyText(text){
 try{await navigator.clipboard.writeText(text);return true;}catch{
  try{const ta=document.createElement('textarea');ta.value=text;ta.setAttribute('readonly','');ta.style.cssText='position:fixed;opacity:0;top:0;left:0';document.body.appendChild(ta);ta.select();const ok=document.execCommand('copy');ta.remove();return ok;}catch{return false;}
 }
}
const checks=(prefix,list,on=()=>false)=>list.map(([id,name])=>({key:prefix+id,label:'',type:'check',text:name,_on:on(id)}));
const initial=fields=>Object.fromEntries(fields.map(f=>[f.key,f._on]));

export const DCA={
 dxDcNew(){
  const tf=checks('t.',allTypes().map(x=>[x.id,x.name]),id=>id==='order'),af=checks('a.',M().actions.map(x=>[x.id,x.name]));
  const fields=[{key:'name',label:t.name,req:true,ph:t.namePh},{key:'desc',label:t.desc,type:'textarea',ph:t.descPh},{type:'heading',label:t.pickTypes},...tf,{type:'heading',label:t.pickActions},...af];
  openForm({title:t.newTitle,wide:true,vals:{name:'',desc:'',...initial([...tf,...af])},fields,label:T.c.create,run(v){
   const name=v.name.trim(),types=allTypes().filter(x=>v['t.'+x.id]).map(x=>x.id),actions=M().actions.filter(x=>v['a.'+x.id]).map(x=>x.id);
   if(nameTaken(name))return t.nameTaken;
   if(!types.length)return t.needType;
   const id=createApp({name,desc:v.desc.trim(),types,actions});
   C().tab='api';C().sel='';C().op='list';
   toast(t.created(name));go('#/developer-console?app='+id);
  }});
 },
 dxDcEdit(el){
  const a=appById(el.dataset.id);if(!a)return;
  openForm({title:t.editTitle,vals:{name:a.name,desc:a.desc||''},fields:[{key:'name',label:t.name,req:true},{key:'desc',label:t.desc,type:'textarea'}],run(v){
   const name=v.name.trim();
   if(nameTaken(name,a.id))return t.nameTaken;
   patchApp(a.id,x=>{x.name=name;x.desc=v.desc.trim();});toast(t.saved(name));
  }});
 },
 dxDcDelete(el){
  const a=appById(el.dataset.id);if(!a)return;
  const n=activeTokens(a).length;
  openConfirm({title:t.deleteTitle,text:t.deleteText(a.name),list:n?[t.deleteList(n)]:[],label:T.c.delete,run(){
   removeApp(a.id);toast(t.deleted(a.name));if(params().app)go('#/developer-console');
  }});
 },
 dxDcTab(el){C().tab=el.dataset.value;render();},
 dxDcOp(el){C().sel=el.dataset.group;C().op=el.dataset.value;render();},
 dxDcLang(el){C().lang=el.dataset.value;render();},
 dxDcResp(){C().resp=!C().resp;render();},
 async dxDcCopy(el){
  const text=el.closest('.dx-code')?.querySelector('pre')?.textContent||'';
  toast((await copyText(text))?t.copied:t.copyFail);
 },
 dxDcGen(){
  const id=params().app,a=appById(id);if(!a||C().gen)return;
  C().gen=true;render();
  setTimeout(()=>{generateSdk(id);C().gen=false;toast(t.generated(sdkVersion(appById(id)||a)));render();},700);
 },
 dxDcTokenNew(el){
  const a=appById(el.dataset.id);if(!a)return;
  const sf=scopeOptions(a).map(([s,l])=>({key:'s.'+s,label:'',type:'check',text:l,_on:s.startsWith('read:')}));
  openForm({title:t.newToken,vals:{name:'',expiry:'90',...initial(sf)},fields:[{key:'name',label:t.tokName,req:true,ph:t.tokNamePh},{key:'expiry',label:t.tokExpiry,type:'select',options:t.expiries},{type:'heading',label:t.scopesH},...sf],note:t.scopesHint,label:t.newToken,run(v){
   const scopes=scopeOptions(a).map(o=>o[0]).filter(s=>v['s.'+s]);
   if(!scopes.length)return t.needScope;
   const name=v.name.trim(),secret=createToken(a.id,{name,expiry:v.expiry,scopes});
   toast(t.tokenMade(name));
   // the form closes after this function returns; the dialog with the token opens right after
   setTimeout(()=>openInfo({title:t.tokenTitle,body:`<div class="dx-banner warn" role="status"><span>${t.tokenWarn}</span></div>${codeBox('Token',secret)}<p class="dx-mute">${t.tokenFake}</p>`}),0);
  }});
 },
 dxDcRevoke(el){
  const a=appById(el.dataset.id),k=a?.tokens.find(x=>x.id===el.dataset.tok);if(!k)return;
  openConfirm({title:t.revokeTitle,text:t.revokeText(k.name),label:t.revoke,run(){revokeToken(a.id,k.id);toast(t.revokedToast(k.name));}});
 },
 dxDcTokenDel(el){removeToken(el.dataset.id,el.dataset.tok);toast(t.tokRemoved);render();},
 dxDcRedirect(el){
  const a=appById(el.dataset.id);if(!a)return;
  openForm({title:t.editRedirect,vals:{url:a.redirect||''},fields:[{key:'url',label:t.redirect,ph:'https://my-app.example/callback'}],run(v){
   const u=v.url.trim();
   if(u&&!/^(https:\/\/|http:\/\/localhost)/.test(u))return t.redirectBad;
   patchApp(a.id,x=>{x.redirect=u;});toast(t.redirectSaved);
  }});
 },
 dxDcAddType(el){
  const typeId=el.dataset.value,apps=appsOf();
  if(!apps.length){toast(t.noAppsYet);return;}
  openForm({title:t.addToApp,vals:{app:apps[0].id},fields:[{key:'app',label:t.pickApp,type:'select',options:apps.map(a=>[a.id,a.name])}],label:T.c.add,run(v){
   const a=appById(v.app);if(!a)return t.notFound;
   if(a.types.includes(typeId))return t.alreadyIn(a.name);
   patchApp(a.id,y=>{y.types.push(typeId);});toast(t.addedToApp(a.name));
  }});
 }
};
export const DCI={
 dxDcQuery(el){C().q=el.value;render();},
 dxDcPick(el){
  const id=el.dataset.id,group=el.dataset.group,v=el.dataset.value,on=el.checked;
  patchApp(id,a=>{
   const list=a[group],i=list.indexOf(v);
   if(on&&i<0)list.push(v);
   if(!on&&i>=0){
    list.splice(i,1);
    const key=(group==='types'?'':'action:')+v;
    // scopes of a removed type or action stop existing in the tokens
    for(const k of a.tokens)k.scopes=k.scopes.filter(s=>group==='types'?!(s==='read:'+v||s==='write:'+v):s!==key);
   }
  });
  render();
 }
};
