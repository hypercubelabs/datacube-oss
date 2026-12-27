// DAT-12: Developer Console. Developer applications (saved in the "dx" document), the API generated from the real object types,
// code examples in four languages, example responses built with workspace objects, and simulated tokens (no real secret).
import {DX} from '../data/dx-lumina.js';
import {D,M,mutate,now,uniqueId,typeById,objectsOf,val,pkKey,titleKey,linksOf} from './dx-data.js';
import {T} from '../core/foundry-strings-dev.js';

const t=T.dc;
const clone=x=>structuredClone(x);
DX.console||={tab:'api',sel:'',op:'list',lang:'ts',resp:true,q:'',redirectOpen:false};
export const C=()=>DX.console;

export const API_BASE='https://api.datacube.example';
export const API_V='v1';
export const PKG={ts:'@datacube/sdk',py:'datacube-sdk',java:'com.datacube:datacube-sdk',curl:''};

// ---------- applications ----------
const SEED=()=>[{id:'late-orders',name:t.seedName,desc:t.seedDesc,types:['order','customer'],actions:['reschedule','escalate'],tokens:[],created:'Oct 16 9:00 AM',updated:'Oct 16 9:00 AM',sdk:'',sdkV:'',redirect:'https://late-orders.example/callback'}];
export const appsOf=()=>D().devapps||SEED();
export const appById=id=>appsOf().find(a=>a.id===id);
export function mutateApps(fn){mutate(d=>{d.devapps||=SEED();fn(d.devapps,d);});}
export const appTypes=a=>(a?.types||[]).map(typeById).filter(Boolean);
export const appActions=a=>(a?.actions||[]).map(id=>M().actions.find(x=>x.id===id)).filter(Boolean);
export const activeTokens=a=>(a?.tokens||[]).filter(k=>tokenState(k)==='active');
export function createApp({name,desc,types,actions}){
 let id='';
 mutateApps(l=>{id=uniqueId(name,l.map(a=>a.id));l.unshift({id,name,desc,types:[...types],actions:[...actions],tokens:[],created:now(),updated:now(),sdk:'',sdkV:'',redirect:''});});
 return id;
}
export const patchApp=(id,fn)=>mutateApps(l=>{const a=l.find(x=>x.id===id);if(a){fn(a);a.updated=now();}});
export const removeApp=id=>mutateApps(l=>{const i=l.findIndex(a=>a.id===id);if(i>=0)l.splice(i,1);});
export const appsUsing=typeId=>appsOf().filter(a=>a.types.includes(typeId));

// ---------- tokens and scopes (simulated) ----------
export function scopeOptions(app){
 const out=[];
 for(const x of appTypes(app)){out.push([`read:${x.id}`,t.scopeRead(x.name)]);out.push([`write:${x.id}`,t.scopeWrite(x.name)]);}
 for(const a of appActions(app))out.push([`action:${a.id}`,t.scopeAction(a.name)]);
 return out;
}
export const scopeLabel=(app,s)=>scopeOptions(app).find(o=>o[0]===s)?.[1]||s;
const ALPHA='abcdefghijklmnopqrstuvwxyz0123456789';
const rnd=n=>{const b=new Uint32Array(n);(globalThis.crypto||{getRandomValues:a=>a.map(()=>Math.random()*4294967296)}).getRandomValues(b);return Array.from(b,x=>ALPHA[x%ALPHA.length]).join('');};
const MS_DAY=86400000;
export function tokenState(k){
 if(k.revoked)return 'revoked';
 if(k.expiresAt&&Date.parse(k.expiresAt)<Date.now())return 'expired';
 return 'active';
}
/** Makes a fake token. Only a short hint is saved; the full text is returned once to be shown to the user. */
export function createToken(appId,{name,expiry,scopes}){
 const secret='dcu_test_'+rnd(32),hint=secret.slice(0,13)+'…'+secret.slice(-4);
 const rec={id:'tk'+Date.now().toString(36)+rnd(3),name,hint,scopes:[...scopes],created:now(),expiresAt:expiry==='never'?'':new Date(Date.now()+(+expiry)*MS_DAY).toISOString(),revoked:false};
 patchApp(appId,a=>{a.tokens.unshift(rec);});
 return secret;
}
export const revokeToken=(appId,tid)=>patchApp(appId,a=>{const k=a.tokens.find(x=>x.id===tid);if(k)k.revoked=true;});
export const removeToken=(appId,tid)=>patchApp(appId,a=>{a.tokens=a.tokens.filter(x=>x.id!==tid);});
export const expiryText=k=>k.expiresAt?t.expires(new Date(k.expiresAt).toISOString().slice(0,10)):t.noExpiry;
export const clientIdOf=a=>'dcu_app_'+a.id.replace(/[^a-z0-9]/g,'').slice(0,12).padEnd(8,'x');

// ---------- generated API ----------
export const apiName=x=>{const s=String(x.name||x.id).replace(/[^A-Za-z0-9]+(.)?/g,(_,c)=>c?c.toUpperCase():'');return s.charAt(0).toUpperCase()+s.slice(1);};
const camel=s=>s.charAt(0).toLowerCase()+s.slice(1);
const snakeCase=s=>String(s).replace(/([a-z0-9])([A-Z])/g,'$1_$2').toLowerCase();
const TYPES={String:['string','str','String'],Integer:['integer','int','Long'],Double:['double','float','Double'],Decimal:['decimal','float','BigDecimal'],Date:['date','date','LocalDate'],Timestamp:['timestamp','datetime','Instant'],Boolean:['boolean','bool','Boolean']};
const typeMap=p=>TYPES[p.type]||TYPES.String;
export const fieldsOf=x=>x.props.map(p=>({key:p.key,type:p.type,pk:!!p.pk,title:!!p.title,req:!!p.required||!!p.pk,desc:p.desc||'',ts:typeMap(p)[0]}));
const tsType=p=>({String:'string',Integer:'number',Double:'number',Decimal:'number',Date:'string',Timestamp:'string',Boolean:'boolean'}[p.type]||'string');
export const fieldType=p=>`${p.type} · ${tsType(p)}`;
export const fieldCount=a=>appTypes(a).reduce((n,x)=>n+x.props.length,0);
/** Version of the generated SDK: follows the number of fields and actions of the application. */
export const sdkVersion=a=>`1.${appTypes(a).length}.${fieldCount(a)+appActions(a).length}`;
export const sdkStale=a=>!!a.sdk&&a.sdkV!==sdkVersion(a);
export const generateSdk=id=>patchApp(id,a=>{a.sdkV=sdkVersion(a);a.sdk=now();});

const sampleRec=(x,rec)=>Object.fromEntries(x.props.map(p=>[p.key,val(x.id,rec,p.key)??null]));
export const samples=(x,n=2)=>objectsOf(x.id).slice(0,n).map(r=>sampleRec(x,r));
const pkOf=x=>{const r=objectsOf(x.id)[0];return r?String(val(x.id,r,pkKey(x))??'1'):'1';};
const groupKey=x=>(x.props.find(p=>p.type==='String'&&!p.pk&&!p.title)||x.props.find(p=>p.pk)||x.props[0]).key;
const sumKey=x=>x.props.find(p=>['Decimal','Double','Integer'].includes(p.type)&&!p.pk)?.key||'';
const json=o=>JSON.stringify(o,null,2);
const quote=s=>JSON.stringify(String(s));
const pyDict=o=>json(o).replace(/\btrue\b/g,'True').replace(/\bfalse\b/g,'False').replace(/\bnull\b/g,'None');

/** The operations of an object type. */
export function typeOps(x){
 const n=apiName(x),base=`/${API_V}/ontology/objects/${n}`,pk=pkKey(x);
 const ops=[
  {id:'list',verb:'GET',path:base,kind:'type',typeId:x.id,title:t.ops.list[0],text:t.ops.list[1]},
  {id:'get',verb:'GET',path:`${base}/{${pk}}`,kind:'type',typeId:x.id,title:t.ops.get[0],text:t.ops.get[1]},
  {id:'search',verb:'POST',path:`${base}/search`,kind:'type',typeId:x.id,title:t.ops.search[0],text:t.ops.search[1]},
  {id:'aggregate',verb:'POST',path:`${base}/aggregate`,kind:'type',typeId:x.id,title:t.ops.aggregate[0],text:t.ops.aggregate[1]}
 ];
 for(const l of linksOf(x.id)){
  if(l.from!==x.id)continue;
  const to=typeById(l.to);if(!to)continue;
  ops.push({id:'link:'+l.id,verb:'GET',path:`${base}/{${pk}}/links/${camel(apiName({name:l.name}))}`,kind:'type',typeId:x.id,link:l,title:t.ops.link(l.name)[0],text:t.ops.link(l.name)[1]});
 }
 return ops;
}
export function actionOp(a){
 return {id:'action',verb:'POST',path:`/${API_V}/ontology/actions/${a.id}/apply`,kind:'action',actionId:a.id,title:t.ops.action[0]+': '+a.name,text:t.ops.action[1]};
}
/** Items of the endpoint list: [{key,label,ops}]. */
export function endpointGroups(types,actions){
 return [...types.map(x=>({key:'type:'+x.id,label:x.name,icon:'cube',ops:typeOps(x)})),...actions.map(a=>({key:'action:'+a.id,label:a.name,icon:'bolt',ops:[actionOp(a)]}))];
}

const actionBody=a=>{
 const o={parameters:{}};
 for(const p of a.params||[]){
  const ty=p.objType&&typeById(p.objType);
  o.parameters[p.id]=ty?pkOfType(ty):p.type==='date'?'2026-10-22':p.type==='list'?(p.def||(p.options||[])[0]||''):p.def||'sample';
 }
 return o;
};
const pkOfType=ty=>pkOf(ty);

/** Request, call snippets and example response of one operation. */
export function buildOp(op){
 if(op.kind==='action'){
  const a=M().actions.find(z=>z.id===op.actionId);
  const body=actionBody(a||{params:[]}),target=a?.params?.find(p=>p.objType)?.id;
  const x=a?typeById(a.type):null,key=target?body.parameters[target]:'';
  const resp={result:'VALID',edits:[{type:'modifyObject',objectType:x?apiName(x):'Object',primaryKey:key||null}]};
  return {verb:'POST',path:op.path,query:{},body,
   ts:[`const result = await client.ontology.actions.${camel(apiName({name:a?.id||'action'}))}.apply(${json(body.parameters).replace(/\n/g,'\n')});`,`console.log(result.result);`],
   py:[`result = client.ontology.actions.${snakeCase(a?.id||'action').replace(/-/g,'_')}.apply(${pyDict(body.parameters)})`,`print(result.result)`],
   java:[`ActionResult result = client.ontology().actions().apply(${quote(a?.id||'action')}, Map.of(${Object.entries(body.parameters).map(([k,v])=>`${quote(k)}, ${quote(v)}`).join(', ')}));`,`System.out.println(result.getResult());`],
   resp};
 }
 const x=typeById(op.typeId);
 const n=apiName(x),pk=pkOf(x),title=titleKey(x),rows=samples(x,2);
 if(op.id==='list')return {verb:'GET',path:op.path,query:{pageSize:20},body:null,
  ts:[`const page = await client.ontology.objects.${n}.list({ pageSize: 20 });`,`for (const item of page.data) console.log(item.${title});`],
  py:[`page = client.ontology.objects.${n}.list(page_size=20)`,`for item in page.data:`,`    print(item.${title})`],
  java:[`Page<${n}> page = client.ontology().objects().${camel(n)}().list(ListOptions.pageSize(20));`,`page.getData().forEach(item -> System.out.println(item.get${apiName({name:title})}()));`],
  resp:{data:rows,totalCount:objectsOf(x.id).length,nextPageToken:objectsOf(x.id).length>20?'eyJwIjoyfQ':null}};
 if(op.id==='get')return {verb:'GET',path:op.path.replace(`{${pkKey(x)}}`,pk),query:{},body:null,
  ts:[`const item = await client.ontology.objects.${n}.get(${quote(pk)});`,`console.log(item.${title});`],
  py:[`item = client.ontology.objects.${n}.get(${quote(pk)})`,`print(item.${title})`],
  java:[`${n} item = client.ontology().objects().${camel(n)}().get(${quote(pk)});`,`System.out.println(item.get${apiName({name:title})}());`],
  resp:rows[0]||{}};
 if(op.id==='search'){
  const prop=groupKey(x),v=rows[0]?.[prop]??'';
  const body={where:{type:'eq',field:prop,value:v},pageSize:20},m=objectsOf(x.id).filter(r=>String(val(x.id,r,prop))===String(v));
  return {verb:'POST',path:op.path,query:{},body,
   ts:[`const page = await client.ontology.objects.${n}.search({`,`  where: { type: "eq", field: ${quote(prop)}, value: ${quote(v)} },`,`  pageSize: 20,`,`});`],
   py:[`page = client.ontology.objects.${n}.search(`,`    where={"type": "eq", "field": ${quote(prop)}, "value": ${quote(v)}},`,`    page_size=20,`,`)`],
   java:[`Page<${n}> page = client.ontology().objects().${camel(n)}().search(`,`    Filter.eq(${quote(prop)}, ${quote(v)}), ListOptions.pageSize(20));`],
   resp:{data:m.slice(0,2).map(r=>sampleRec(x,r)),totalCount:m.length}};
 }
 if(op.id==='aggregate'){
  const g=groupKey(x),sk=sumKey(x),counts={},sums={};
  for(const r of objectsOf(x.id)){const k=String(val(x.id,r,g)??'—');counts[k]=(counts[k]||0)+1;if(sk)sums[k]=(sums[k]||0)+(+val(x.id,r,sk)||0);}
  const metrics=[{type:'count'},...(sk?[{type:'sum',field:sk}]:[])];
  const body={groupBy:[g],metrics};
  return {verb:'POST',path:op.path,query:{},body,
   ts:[`const result = await client.ontology.objects.${n}.aggregate({`,`  groupBy: [${quote(g)}],`,`  metrics: ${JSON.stringify(metrics)},`,`});`],
   py:[`result = client.ontology.objects.${n}.aggregate(`,`    group_by=[${quote(g)}],`,`    metrics=${pyDict(metrics).replace(/\s+/g,' ')},`,`)`],
   java:[`AggregateResult result = client.ontology().objects().${camel(n)}().aggregate(`,`    Aggregate.groupBy(${quote(g)}).count()${sk?`.sum(${quote(sk)})`:''});`],
   resp:{data:Object.keys(counts).map(k=>({group:{[g]:k},metrics:{count:counts[k],...(sk?{[`sum_${sk}`]:Math.round(sums[k]*100)/100}:{})}}))}};
 }
 // link
 const to=typeById(op.link.to),tr=to?samples(to,1):[];
 return {verb:'GET',path:op.path.replace(`{${pkKey(x)}}`,pk),query:{},body:null,
  ts:[`const linked = await client.ontology.objects.${n}.links.${camel(apiName({name:op.link.name}))}(${quote(pk)});`,`console.log(linked.data.length);`],
  py:[`linked = client.ontology.objects.${n}.links.${snakeCase(apiName({name:op.link.name}))}(${quote(pk)})`,`print(len(linked.data))`],
  java:[`Page<${to?apiName(to):'Object'}> linked = client.ontology().objects().${camel(n)}().links().${camel(apiName({name:op.link.name}))}(${quote(pk)});`,`System.out.println(linked.getData().size());`],
  resp:{data:tr}};
}

const qs=q=>{const e=Object.entries(q||{});return e.length?'?'+e.map(([k,v])=>`${k}=${v}`).join('&'):'';};
/** Full text of the example in one language. */
export function codeFor(lang,op){
 const b=buildOp(op),url=`${API_BASE}${b.path}${qs(b.query)}`;
 if(lang==='curl'){
  return `curl -X ${b.verb} "${url}" \\\n  -H "Authorization: Bearer $DATACUBE_TOKEN"${b.body?` \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(b.body)}'`:''}`;
 }
 if(lang==='ts')return `import { createClient } from "${PKG.ts}";\n\nconst client = createClient({\n  baseUrl: "${API_BASE}",\n  token: process.env.DATACUBE_TOKEN!,\n});\n\n${b.ts.join('\n')}`;
 if(lang==='py')return `import os\nfrom datacube_sdk import Client\n\nclient = Client(\n    base_url="${API_BASE}",\n    token=os.environ["DATACUBE_TOKEN"],\n)\n\n${b.py.join('\n')}`;
 return `import com.datacube.sdk.DatacubeClient;\n\nDatacubeClient client = DatacubeClient.builder()\n    .baseUrl("${API_BASE}")\n    .token(System.getenv("DATACUBE_TOKEN"))\n    .build();\n\n${b.java.join('\n')}`;
}
export const responseOf=op=>json(buildOp(op).resp);
export function installFor(lang,a){
 const v=a?sdkVersion(a):'1.0.0';
 if(lang==='ts')return `npm install ${PKG.ts}@${v}`;
 if(lang==='py')return `pip install ${PKG.py}==${v}`;
 if(lang==='java')return `<dependency>\n  <groupId>com.datacube</groupId>\n  <artifactId>datacube-sdk</artifactId>\n  <version>${v}</version>\n</dependency>`;
 return t.curlInstall;
}
/** Call to a published agent (Agent Studio, F-AG12). */
export function agentOp(ag){
 return {verb:'POST',path:`/${API_V}/agents/${ag.id}/messages`,body:{message:'Which orders from supplier Aurora Packaging are late?',sessionId:null},
  resp:{sessionId:'ses_8f2a1c',answer:'There are 2 late orders from supplier Aurora Packaging. The largest delay is LUM-2026-004871, from Boa Vista Market, 5 days late.',sources:['LUM-2026-004871 · Boa Vista Market'],tool:'Late orders'}};
}
export function agentCode(lang,ag){
 const o=agentOp(ag),msg=quote(o.body.message);
 if(lang==='curl')return `curl -X POST "${API_BASE}${o.path}" \\\n  -H "Authorization: Bearer $DATACUBE_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify({message:o.body.message})}'`;
 if(lang==='ts')return `import { createClient } from "${PKG.ts}";\n\nconst client = createClient({ baseUrl: "${API_BASE}", token: process.env.DATACUBE_TOKEN! });\n\nconst reply = await client.agents.${camel(apiName({name:ag.id}))}.send(${msg});\nconsole.log(reply.answer);`;
 if(lang==='py')return `import os\nfrom datacube_sdk import Client\n\nclient = Client(base_url="${API_BASE}", token=os.environ["DATACUBE_TOKEN"])\n\nreply = client.agents.${snakeCase(apiName({name:ag.id}))}.send(${msg})\nprint(reply.answer)`;
 return `import com.datacube.sdk.DatacubeClient;\n\nDatacubeClient client = DatacubeClient.builder()\n    .baseUrl("${API_BASE}")\n    .token(System.getenv("DATACUBE_TOKEN"))\n    .build();\n\nAgentReply reply = client.agents().${camel(apiName({name:ag.id}))}().send(${msg});\nSystem.out.println(reply.getAnswer());`;
}
