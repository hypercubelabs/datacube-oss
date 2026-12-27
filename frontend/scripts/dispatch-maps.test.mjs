// Statistic guard of the event dispatcher (src/actions/events.js).
// data-a -> mapa A (clique), data-in -> mapa IN (input/change), data-submit -> mapa SUBMIT.
// Failed when a control references a name that is on another map (or none).
// Rotate: node --test scripts/dispatch-maps.test.mjs (tamps on npm run check).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const SRC=fileURLToPath(new URL('../src',import.meta.url));
const ACTIONS=path.join(SRC,'actions','actions.js');
const read=file=>fs.readFileSync(file,'utf8');
const walk=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{const f=path.join(dir,e.name);return e.isDirectory()?walk(f):f.endsWith('.js')?[f]:[];});

// Tess reserved area: do not fix here; the guard ignores these files.
const TESS_FILE=/tess|genie-one|overlays[\\/]layer\.js$/i;
// Dispatches expo: these renderers rewrite data-a/data-in for date-<scope>-a/-in
// (components/scope-controls.js and replace in the files themselves) and are treated by local listeners
// (actions/*-live.js and aiml-demo.js: gateway, demo, da, tracking, feature, models, pg).
const SCOPED_RENDERERS=/^(components\/(ai-gateway-live|ai-gateway-model|ai-gateway-coding-agents|ai-gateway-govern|aiml-[\w-]+|document-agents-live|experiments-live|features-live|models-live|scope-controls|playground-live)\.js|pages\/(agents-list|ai-gateway-create|ai-gateway-list|experiments-list|features-list|models-list|playground)\.js)$/;

// Range: only code account imported (statically or dynamically) from src/app.js.
// Orphaned modules (never imported) have controls that do not reach the screen.
function reachableFiles(){
  const seen=new Set(),queue=[path.join(SRC,'app.js')];
  while(queue.length){
    const f=queue.pop();if(seen.has(f))continue;seen.add(f);
    const text=read(f);
    for(const m of text.matchAll(/(?:from\s*|import\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g)){const r=resolveFile(path.resolve(path.dirname(f),m[1]));if(r)queue.push(r);}
  }
  return seen;
}
let REACHABLE=null;

// Documented exceptions: data-* names treated by local dispatchers (not by the global map).
const KNOWN_LOCAL={
  // Catalog metadata overlay reloading buttons: reloadConfirm state is never connected, so UI
  // is unreachable today (without purpose handler until flow exists).
  a:new Set(['catalogMetadataKeep','catalogMetadataReloadConfirm',
  // lanesW (pages/dx-widgets.js) is not used by any screen; handlers live in the actions/dx-ws.js legacy (outside A).
  'dxLaneReview']),
  // Field with data-a (menu on click) and data-in redundant in the same element: the click works by data-a.
  in:new Set(['discoverLocation']),
  submit:new Set()};

// Exchange comments for spaces, preserving strings, templates and text size.
function stripComments(s){
  let out='',i=0,q=null,prev='(';
  const stack=[];// '{' inside ${...} template: guard key depth
  let braces=0;
  const blank=t=>t.replace(/[^\n]/g,' ');
  while(i<s.length){
    const c=s[i],n=s[i+1];
    if(q){
      if(c==='\\'){out+=c+(s[i+1]??'');i+=2;continue;}
      if(q==='`'&&c==='$'&&n==='{'){stack.push(braces);braces=0;q=null;out+='${';i+=2;prev='(';continue;}
      if(c===q){q=null;prev='s';}
      out+=c;i++;continue;
    }
    if(c==='/'&&n==='/'){let j=i;while(j<s.length&&s[j]!=='\n')j++;out+=blank(s.slice(i,j));i=j;continue;}
    if(c==='/'&&n==='*'){let j=s.indexOf('*/',i+2);j=j<0?s.length:j+2;out+=blank(s.slice(i,j));i=j;continue;}
    if(c==='/'&&!/[\w)\]$]/.test(prev)){// literal regex
      let j=i+1,cls=false;
      while(j<s.length&&(s[j]!=='/'||cls)){if(s[j]==='\\')j++;else if(s[j]==='[')cls=true;else if(s[j]===']')cls=false;else if(s[j]==='\n')break;j++;}
      if(s[j]==='/'){out+=s.slice(i,j+1);i=j+1;prev='r';continue;}
    }
    if(c==='"'||c==="'"||c==='`'){q=c;out+=c;i++;continue;}
    if(c==='{')braces++;
    if(c==='}'){if(braces===0&&stack.length){braces=stack.pop();q='`';out+=c;i++;continue;}braces--;}
    out+=c;i++;
    if(!/\s/.test(c))prev=c;
  }
  return out;
}

// First level keys of the literal object that opens in s[open]==='{'.
function objectKeys(s,open){
  const names=new Set(),spreads=[];
  const frames=[];let q=null,expectKey=false,prev='(';
  for(let k=open;k<s.length;k++){
    const c=s[k];
    if(q){
      if(c==='\\'){k++;continue;}
      if(q==='`'&&c==='$'&&s[k+1]==='{'){frames.push('${');q=null;k++;continue;}
      if(c===q)q=null;
      continue;
    }
    if(c==='"'||c==="'"||c==='`'){
      if(frames.length===1&&expectKey){const r=/^(['"])([^'"]+)\1\s*(?:\(|:)/.exec(s.slice(k,k+200));if(r)names.add(r[2]);expectKey=false;}
      q=c;prev='s';continue;
    }
    if(c==='/'&&!/[\w)\]]/.test(prev)){// literal regex
      let j=k+1,cls=false;
      while(j<s.length&&(s[j]!=='/'||cls)){if(s[j]==='\\')j++;else if(s[j]==='[')cls=true;else if(s[j]===']')cls=false;else if(s[j]==='\n')break;j++;}
      if(s[j]==='/'){k=j;prev='r';continue;}
    }
    if(c==='{'||c==='('||c==='['){frames.push(c);expectKey=frames.length===1&&c==='{';prev=c;continue;}
    if(c==='}'||c===')'||c===']'){
      const f=frames.pop();
      if(f==='${'){q='`';continue;}
      if(frames.length===0)break;
      prev=c;continue;
    }
    if(frames.length===1){
      if(c===','){expectKey=true;prev=c;continue;}
      if(/\s/.test(c))continue;
      if(expectKey){
        expectKey=false;
        const rest=s.slice(k,k+200);let m;
        if((m=/^\.\.\.\s*([A-Za-z_$][\w$]*)/.exec(rest)))spreads.push(m[1]);
        else if((m=/^(?:async\s*\*?\s+|get\s+|set\s+|\*\s*)?([A-Za-z_$][\w$]*)\s*(?:\(|:|,|\})/.exec(rest)))names.add(m[1]);
        else if((m=/^\[\s*(['"])([^'"]+)\1\s*\]/.exec(rest)))names.add(m[2]);
      }
    }
    if(!/\s/.test(c))prev=c;
  }
  return {keys:names,spreads};
}

const importsOf=(file,text)=>{
  const map=new Map();
  for(const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g))for(const part of m[1].split(',')){const [orig,local]=part.trim().split(/\s+as\s+/);if(orig)map.set((local||orig).trim(),{orig:orig.trim(),from:path.resolve(path.dirname(file),m[2])});}
  return map;
};
const resolveFile=p=>[p,p+'.js',path.join(p,'index.js')].find(f=>fs.existsSync(f)&&fs.statSync(f).isFile());
const cache=new Map();
const stripped=file=>{if(!cache.has(file))cache.set(file,stripComments(read(file)));return cache.get(file);};
const esc=name=>name.replace(/\$/g,'\\$');

// Manufactures of shares (e.g. createSharingNotebookActions): without executing, joins the names of metodo/propriedade
// declared in the factory file. Deliberate approach: accepts too many names, never less.
function factoryKeys(file,fn){
  const imp=importsOf(file,stripped(file)).get(fn);
  const src=imp?resolveFile(imp.from):file;
  if(!src)return null;
  const keys=new Set();
  for(const m of stripped(src).matchAll(/^[ \t]+(?:async\s+)?([A-Za-z_$][\w$]*)\s*(?:\([^)]*\)\s*\{|:\s*(?:async\s*)?(?:\(|[A-Za-z_$][\w$]*\s*=>|function\b))/gm))keys.add(m[1]);
  return keys;
}

export function keysOfExport(file,name,seen=new Set()){
  const id=file+'#'+name;if(seen.has(id))return new Set();seen.add(id);
  const text=stripped(file);
  const m=new RegExp(`(?:\\bconst\\s+|[,;]\\s*)${esc(name)}\\s*=\\s*(\\{|([A-Za-z_$][\\w$]*)\\()`).exec(text);
  if(!m)return null;
  if(m[1]!=='{'){
    // const X=fn(Y): wrapper returns Y keys; sinao and manufactures (fn set in this or another file).
    const args=splitArgs(text,m.index+m[0].length-1).map(a=>a.trim());
    // Argument already visited (two manufacturers with the same argument, e.g.: createSharingNotebookActions(sharingState)
    // and createSharingObjectActions(sharingState)) returns empty set: no and response, falls into the factory.
    if(args.length===1&&/^[A-Za-z_$][\w$]*$/.test(args[0])){const sub=keysOfExport(file,args[0],seen);if(sub?.size)return sub;}
    return factoryKeys(file,m[2]);
  }
  const {keys,spreads}=objectKeys(text,m.index+m[0].length-1);
  // Later increases: Object.assign(X,{...}) and X.nome=... in the same file.
  for(const a of text.matchAll(new RegExp(`Object\\.assign\\(\\s*${esc(name)}\\s*,`,'g'))){
    const args=splitArgs(text,a.index+a[0].indexOf('(')).slice(1);
    for(const arg of args){
      const lit=arg.indexOf('{');const t=arg.trim();
      if(t.startsWith('{')){const extra=objectKeys(arg,lit);extra.keys.forEach(k=>keys.add(k));spreads.push(...extra.spreads);}
      else if(/^[A-Za-z_$][\w$]*$/.test(t))spreads.push(t);
    }
  }
  for(const a of text.matchAll(new RegExp(`(?<![\\w$.])${esc(name)}\\.([A-Za-z_$][\\w$]*)\\s*=[^=]`,'g')))keys.add(a[1]);
  const imps=importsOf(file,text);
  for(const sp of spreads){
    let sub;
    if(imps.has(sp)){const f=resolveFile(imps.get(sp).from);sub=f?keysOfExport(f,imps.get(sp).orig,seen):null;}
    else sub=keysOfExport(file,sp,seen);
    if(sub)sub.forEach(k=>keys.add(k));
  }
  return keys;
}

// Members of a global actions.js map: name -> source file.
function mapMembers(mapName){
  const text=stripped(ACTIONS);
  const m=new RegExp(`export\\s+const\\s+${mapName}\\s*=\\s*\\{`).exec(text);
  assert.ok(m,`map ${mapName} not found in actions.js`);
  const {keys,spreads}=objectKeys(text,m.index+m[0].length-1);
  const imps=importsOf(ACTIONS,text);
  const names=new Map(),unresolved=[];
  for(const k of keys)names.set(k,'actions/actions.js');
  for(const sp of spreads){
    let sub=null,origin='actions/actions.js';
    if(imps.has(sp)){const f=resolveFile(imps.get(sp).from);if(f){sub=keysOfExport(f,imps.get(sp).orig);origin=path.relative(SRC,f).replace(/\\/g,'/');}}
    else sub=keysOfExport(ACTIONS,sp);
    if(!sub){unresolved.push(sp);continue;}
    for(const k of sub)if(!names.has(k))names.set(k,origin);
  }
  return {names,unresolved};
}

const MAPS={a:'A',in:'IN',submit:'SUBMIT'};
const members={};
for(const [attr,map] of Object.entries(MAPS))members[attr]=mapMembers(map);

// Literally uses: data-a="x", data-in='x', data-submit="x" (including with escaped quotes in strings).
const ATTR=/\bdata-(a|in|submit)=\\?(["'])([A-Za-z_$][\w$]*)\\?\2/g;
// Helpers who receive the action name as a literal argument and issue data-a.
const HELPERS=[
  {fn:'button',arg:1,attr:'a',file:/^components[\/]account-demo.js$/},
  {fn:'button',arg:1,attr:'a',file:/^components[\/]custom-connector.js$/},
  {fn:'btn',arg:1,attr:'a',file:/^components[\/]platform-config.js$/},
  {fn:'button',arg:0,attr:'a',file:/^components[\/]table-browser.js$/},
  {fn:'button',arg:1,attr:'a',file:/^pages[\/]action-rules-editor.js$/},
  {fn:'button',arg:0,attr:'a',file:/^pages[\/]evaluations-real.js$/},
  {fn:'button',arg:1,attr:'a',file:/^pages[\/]genie-room.js$/},
  {fn:'btn',arg:0,attr:'a',file:/^pages[\/]hosted-apps.js$/},
  {fn:'btn',arg:1,attr:'a',file:/^pages[\/]lakebase.js$/},
  {fn:'btn',arg:0,attr:'a',file:/^pages[\/]map-app.js$/},
  {fn:'btn',arg:0,attr:'a',file:/^pages[\/]map-real.js$/},
  {fn:'button',arg:1,attr:'a',file:/^pages[\/]marketplace-provider.js$/},
  {fn:'btn',arg:0,attr:'a',file:/^pages[\/]dx-graph.js$/},
  {fn:'ibtn',arg:2,attr:'a',file:/[.]js$/},
];

function splitArgs(text,openIdx){
  const args=[];let d=0,q=null,cur='';
  for(let i=openIdx;i<text.length;i++){
    const c=text[i];
    if(q){cur+=c;if(c==='\\'){cur+=text[++i]??'';continue;}if(c===q)q=null;continue;}
    if(c==='"'||c==="'"||c==='`'){q=c;cur+=c;continue;}
    if('([{'.includes(c)){d++;if(d>1)cur+=c;continue;}
    if(')]}'.includes(c)){d--;if(d===0){args.push(cur);return args;}cur+=c;continue;}
    if(c===','&&d===1){args.push(cur);cur='';continue;}
    cur+=c;
  }
  return args;
}
function collectUses(){
  const uses=[];
  for(const file of walk(SRC)){
    const rel=path.relative(SRC,file).replace(/\\/g,'/');
    const text=read(file);
    const line=idx=>text.slice(0,idx).split('\n').length;
    for(const m of text.matchAll(ATTR))uses.push({attr:m[1],name:m[3],rel,line:line(m.index)});
    for(const h of HELPERS){
      if(!h.file.test(rel))continue;
      for(const m of text.matchAll(new RegExp(`(?<![\\w$.])${h.fn}\\(`,'g'))){
        const args=splitArgs(text,m.index+m[0].length-1);
        const lit=/^\s*(['"])([A-Za-z_$][\w$]*)\1\s*$/.exec(args[h.arg]??'');
        if(lit)uses.push({attr:h.attr,name:lit[2],rel,line:line(m.index)});
      }
    }
  }
  return uses;
}

test('maps A, IN and SUBMIT were completely solved',()=>{
  for(const [attr,{names,unresolved}] of Object.entries(members)){
    assert.deepEqual(unresolved,[],`${MAPS[attr]} map: unresolved unsourced spread`);
    assert.ok(names.size>=(attr==='submit'?50:200),`map ${MAPS[attr]} suspiciously small (${names.size})`);
  }
});

test('all data-a / data-in / data-submit literal points to the right map',()=>{
  const bugs=[];
  for(const u of collectUses()){
    if(u.rel==='actions/events.js')continue;// the own dispatcher (click selectors, not controls)
    if(TESS_FILE.test(u.rel))continue;// Tess reserved area
    if(SCOPED_RENDERERS.test(u.rel))continue;// escopated dispatcher (see above)
    if(!(REACHABLE??=reachableFiles()).has(path.join(SRC,u.rel)))continue;// Orphaned module
    if(KNOWN_LOCAL[u.attr].has(u.name))continue;
    if(members[u.attr].names.has(u.name))continue;
    const elsewhere=Object.keys(MAPS).filter(k=>k!==u.attr&&members[k].names.has(u.name)).map(k=>`${MAPS[k]} (${members[k].names.get(u.name)})`);
    bugs.push(`${u.rel}:${u.line} data-${u.attr}="${u.name}" nao esta em ${MAPS[u.attr]}`+(elsewhere.length?`; esta em ${elsewhere.join(', ')}`:'; nao esta em mapa nenhum'));
  }
  assert.deepEqual(bugs,[],'\n'+bugs.join('\n'));
});
