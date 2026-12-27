import {phrase} from '../core/i18n.js';
import {skeleton} from './skeletons.js';
import '../styles/components/loading.css';

const aborted=signal=>signal?.reason||new DOMException('The loading operation was cancelled','AbortError');
const ensureActive=signal=>{if(signal?.aborted)throw aborted(signal);};

// Explicit local QA only. Normal reads have no minimum duration.
export function loadingPreviewDuration(){
 const raw=new URL(location.href).searchParams.get('loading-preview');
 return raw&&/^\d+$/.test(raw)?Math.min(5000,Number(raw)):0;
}
function delay(ms,signal){
 ensureActive(signal);if(ms<=0)return Promise.resolve();
 return new Promise((resolve,reject)=>{
  const cancel=()=>{clearTimeout(timer);reject(aborted(signal));};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',cancel);resolve();},ms);
  signal?.addEventListener('abort',cancel,{once:true});
 });
}
function paintedFrame(signal){
 ensureActive(signal);if(document.visibilityState==='hidden')return Promise.resolve();
 return new Promise((resolve,reject)=>{
  let first,second,watchdog;
  const clean=()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);clearTimeout(watchdog);signal?.removeEventListener('abort',cancel);};
  const done=()=>{clean();resolve();},cancel=()=>{clean();reject(aborted(signal));};
  signal?.addEventListener('abort',cancel,{once:true});
  // A single rAF resolves before that frame paints. The second observes the next frame.
  first=requestAnimationFrame(()=>{second=requestAnimationFrame(done);});
  watchdog=setTimeout(done,120);
 });
}
export async function loadingPresentation({signal,duration=loadingPreviewDuration()}={}){
 ensureActive(signal);
 await Promise.all([paintedFrame(signal),delay(duration,signal)]);
 ensureActive(signal);
}

/** Call after the consumer renders pending. Starts the read immediately; only ready/error
 * presentation waits for a frame. The consumer owns state, errors and retry callbacks.
 * Existing providers keep their DTOs, AbortSignal and data ownership unchanged.
 */
export function presentRead(read,{signal,isCurrent=()=>true}={}){
 ensureActive(signal);
 let request;try{request=typeof read==='function'?read(signal):read;}catch(error){request=Promise.reject(error);}
 const outcome=Promise.resolve(request).then(value=>({value}),error=>({error,failed:true}));
 const presentation=loadingPresentation({signal});
 return new Promise((resolve,reject)=>{
  let finished=false;
  const finish=(fn,value)=>{if(finished)return;finished=true;signal?.removeEventListener('abort',cancel);fn(value);};
  const cancel=()=>finish(reject,aborted(signal));
  signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted){cancel();return;}
  Promise.all([outcome,presentation]).then(([result])=>{
   if(signal?.aborted){cancel();return;}
   if(!isCurrent()){finish(reject,new DOMException('The loading view changed','AbortError'));return;}
   finish(result.failed?reject:resolve,result.failed?result.error:result.value);
  },error=>finish(reject,error)).catch(error=>finish(reject,error));
 });
}

const regions=new WeakMap();
const nativeLoading='[data-testid="tabs-loading-skeleton"],[data-testid="PageLoading"],[role="status"][aria-busy="true"]';
export function beginLoadingRegion(host,{label=phrase('Loading page'),signal,preserveCaptured=true}={}){
 if(!host)throw new Error('Loading region is unavailable');
 regions.get(host)?.cancel();
 const controller=new AbortController(),previousBusy=host.getAttribute('aria-busy'),previousInert=host.inert;
 const current=()=>host.isConnected&&regions.get(host)===region;
 const captured=preserveCaptured&&!!host.querySelector(nativeLoading);
 let surface=null,observer=null,announcement=null,closed=false;
 const presentation=loadingPresentation({signal:controller.signal});presentation.catch(()=>{});
 function position(){
  if(!surface||!host.isConnected)return;
  const rect=host.getBoundingClientRect(),style=getComputedStyle(host);
  Object.assign(surface.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px',color:style.color,font:style.font});
  let node=host,background='';while(node&&!background){const color=getComputedStyle(node).backgroundColor;if(color!=='transparent'&&color!=='rgba(0, 0, 0, 0)')background=color;node=node.parentElement;}
  surface.style.background=background||'var(--surface)';
 }
 function restore(){
  surface?.remove();announcement?.remove();observer?.disconnect();window.removeEventListener('resize',position);document.removeEventListener('scroll',position,true);signal?.removeEventListener('abort',cancel);
  if(regions.get(host)===region){previousBusy===null?host.removeAttribute('aria-busy'):host.setAttribute('aria-busy',previousBusy);host.inert=previousInert;regions.delete(host);}
 }
 function mountSurface(){
  surface=document.createElement('div');surface.className='async-loading-surface';document.body.append(surface);position();observer=new ResizeObserver(position);observer.observe(host);window.addEventListener('resize',position);document.addEventListener('scroll',position,true);
 }
 function cancel(){if(closed)return;closed=true;controller.abort();restore();}
 const region={signal:controller.signal,cancel,
  async ready(){if(closed)return;await presentation;if(!current()){cancel();return;}closed=true;restore();},
  async fail({message='Unable to load this page.',retry=()=>location.reload()}={}){
   if(closed)return;await presentation;
   if(closed||!current()){cancel();return;}
   announcement?.remove();
   if(!surface)mountSurface();
   const content=document.createElement('div');content.className='async-loading-error';content.setAttribute('role','alert');
   const text=document.createElement('p');text.textContent=message;
   const button=document.createElement('button');button.type='button';button.className='async-loading-retry';button.textContent=phrase('Try again');button.addEventListener('click',retry);
   content.append(text,button);surface.replaceChildren(content);host.setAttribute('aria-busy','false');
  }
 };
 regions.set(host,region);host.setAttribute('aria-busy','true');host.inert=true;
 if(!captured){mountSurface();surface.innerHTML=skeleton(label);}
 else{announcement=document.createElement('span');announcement.className='async-loading-announcement';announcement.setAttribute('role','status');announcement.setAttribute('aria-busy','true');announcement.textContent=label;document.body.append(announcement);}
 signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
 return region;
}
