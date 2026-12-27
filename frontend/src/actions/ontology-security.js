// Security tab of a real object type: every change is one PUT on /v1/permissions/object-type/{id}; the list shown is the one the
// server answers. Prototype types (the local document) keep the handlers of dx-ontology.js.
import {S} from '../core/store.js';
import {t} from '../core/i18n.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {typeById} from '../services/dx-data.js';
import {ONTA,ONTI} from './dx-ontology.js';
import {securityOf,loadSecurity,applyChange,policyChange,roleChange,candidatesOf,ROLES} from '../services/ontology-security.js';

const typeId=()=>(S.ui.params||{}).t;
const realType=()=>{const x=typeById(typeId());return x?.real?x:null;};
const showing=id=>S.ui.route==='ontology'&&typeId()===id;

/** Reads the roles of the type again and draws the tab when it is still open. */
export async function openSecurity(id){await loadSecurity(id,{force:true});if(showing(id))render();}

async function send(x,make){
 const s=securityOf(x.id);if(!s||s.status!=='ready'||s.saving)return;
 const change=make(s.data,s);if(!change){render();return;}
 const pending=applyChange(x.id,change);render();
 const done=await pending;
 if(showing(x.id))render();
 if(done&&!done.error)toast(t('ontology.security.saved',{name:x.name}));
}
const principalOf=el=>({kind:el.dataset.kind,id:el.dataset.id});

export const OSECA={
 dxSecAdd(el){
  const x=realType();if(!x)return ONTA.dxSecAdd(el);
  return send(x,(data,s)=>{
   const free=candidatesOf(data,s.principals),pick=free.find(p=>`${p.kind}:${p.id}`===s.pick)||free[0];
   if(!pick)return null;s.pick='';
   // The role chosen next to the person or group (Viewer by default), saved by the same PUT with If-Match.
   return roleChange(data,pick,ROLES.includes(s.addRole)?s.addRole:'view');
  });
 },
 dxSecDel(el){const x=realType();if(!x)return ONTA.dxSecDel(el);return send(x,data=>roleChange(data,principalOf(el),null));},
 dxSecRetry(){const x=realType();if(x)return openSecurity(x.id);},
};
export const OSECI={
 dxSecPolicy(el){const x=realType();if(!x)return ONTI.dxSecPolicy(el);return send(x,data=>policyChange(data,el.value));},
 dxSecGroupPick(el){const x=realType();if(!x)return ONTI.dxSecGroupPick(el);const s=securityOf(x.id);if(s)s.pick=el.value;},
 dxSecAddRole(el){const x=realType();const s=x&&securityOf(x.id);if(s)s.addRole=el.value;},
 dxSecRole(el){const x=realType();if(!x)return ONTI.dxSecRole(el);return send(x,data=>roleChange(data,principalOf(el),el.value||null));},
};
