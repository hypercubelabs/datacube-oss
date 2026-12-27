// Run the editor's public flush with the actual HTTP adapter; the write response is retained until the draft assertion.
import {installDom} from './loader/dom-stub.mjs';
installDom({hash:'#/editor?id=nb-n1'});
const {S,OWNER,store}=await import('../src/core/store.js');
const {sessionInfo}=await import('../src/core/session-info.js');
sessionInfo.set({email:'ana@example.invalid',principal:{workspaceId:'w',subjectId:'s',tenantId:'t'}});
const {resources}=await import('../src/services/resources.js');
const {authoring}=await import('../src/services/authoring.js');
const {signatureOf}=await import('../src/services/notebooks-bodies.js');
const {EU}=await import('../src/core/editor-state.js');
const {flushAuthoring}=await import('../src/actions/editor.js');
let sent,release,started;
const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{started=resolve;});
globalThis.fetch=async(path,init={})=>{
 const reply=(body,etag='"3"')=>({ok:true,status:200,headers:new Headers({etag}),json:async()=>body});
 if(String(path)==='/auth/state')return reply({authenticated:false,setupRequired:false,recoveryRequired:false,csrfToken:'c'.repeat(40)});
 if(String(path)==='/v1/notebooks/n1'&&init.method==='PUT'){
  sent={body:JSON.parse(init.body),etag:init.headers['If-Match']};started();await gate;
  return reply({version:{ref:{version:'v2'}}});
 }
 return reply({items:[]});
};
await (await import('../src/real/auth.js')).initializeAuth();
const cells=[{id:'c1',language:'Python',content:'print(1)'}];
resources.adoptRemote({id:'nb-n1',type:'Notebook',name:'Analysis',folder:'Home',owner:OWNER,language:'Python',defaultLanguage:'Python',primaryCellId:'c1',content:'print(1)',cells:[],parameters:[],remote:{notebookId:'n1',version:'v1',etag:'"2"',savedSignature:signatureOf(cells)}});
EU.tabs=['nb-n1'];EU.activeId='nb-n1';EU.focusedId='nb-n1';S.ui.route='editor';
authoring.open('nb-n1');authoring.patchCell('nb-n1','c1',{content:'print(42)'});
const pagehide=process.argv[2]==='pagehide';
flushAuthoring(pagehide?{type:'pagehide'}:undefined);
const duringDirty=authoring.get('nb-n1').dirty;
if(!pagehide){await ready;release();for(let n=0;n<100&&authoring.get('nb-n1').dirty;n++)await new Promise(resolve=>setTimeout(resolve,5));}
process.stdout.write(JSON.stringify({sent:sent??null,duringDirty,afterDirty:authoring.get('nb-n1').dirty,draft:store.get().authoringDrafts?.['nb-n1']??null,stored:resources.get('nb-n1').content})+'\n');
process.exit(0);
