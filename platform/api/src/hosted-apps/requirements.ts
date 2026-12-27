import {Refusal} from '@datacube/contracts-ts';

// requirements.txt of Apps: Runtime does NOT install anything over the network. The file is only accepted when each package order is
// already installed and the installed version satisfies the PEP 440 (and `-c` constraints) specifiers, with evaluated environment markers.
const field='requirements.txt';
const fail=(message:string)=>new Refusal(422,'capability_unsupported',[{field,reason:'unsupported'}],{message:message.slice(0,300)});
const norm=(name:string)=>name.toLowerCase().replace(/[-_.]+/g,'-');

interface Ver{epoch:number;release:number[];pre:[number,number]|null;post:number|null;dev:number|null;local:(string|number)[]|null;}
const VERSION=/^\s*v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(alpha|a|beta|b|preview|pre|c|rc)[-_.]?(\d+)?)?(?:(?:-(\d+))|(?:[-_.]?(post|rev|r)[-_.]?(\d+)?))?(?:[-_.]?(dev)[-_.]?(\d+)?)?(?:\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?\s*$/i;
const PRE:Record<string,number>={alpha:0,a:0,beta:1,b:1,c:2,pre:2,preview:2,rc:2};
export function parseVersion(text:string):Ver|null{
 if(text.length>64)return null;
 const m=VERSION.exec(text);if(!m)return null;
 return {epoch:Number(m[1]??0),release:m[2]!.split('.').map(Number),pre:m[3]?[PRE[m[3].toLowerCase()]!,Number(m[4]??0)]:null,
  post:m[5]!==undefined?Number(m[5]):m[6]?Number(m[7]??0):null,dev:m[8]?Number(m[9]??0):null,
  local:m[10]?m[10].toLowerCase().split(/[-_.]/).map(x=>/^\d+$/.test(x)?Number(x):x):null};
}
const cmpNum=(a:number,b:number)=>a<b?-1:a>b?1:0;
const cmpList=(a:number[],b:number[])=>{for(let i=0;i<Math.max(a.length,b.length);i++){const c=cmpNum(a[i]??0,b[i]??0);if(c)return c;}return 0;};
const cmpLocal=(a:(string|number)[]|null,b:(string|number)[]|null)=>{
 if(!a||!b)return a===b?0:!a?-1:1;
 for(let i=0;i<Math.min(a.length,b.length);i++){
  const x=a[i]!,y=b[i]!;if(x===y)continue;
  if(typeof x==='number'&&typeof y==='number')return cmpNum(x,y);
  return typeof x==='number'?1:typeof y==='number'?-1:x<y?-1:1;
 }
 return cmpNum(a.length,b.length);
};
export function compareVersions(a:Ver,b:Ver):number{
 const key=(v:Ver)=>({pre:v.pre??(v.post===null&&v.dev!==null?[-Infinity,0]:[Infinity,0]),post:v.post??-Infinity,dev:v.dev??Infinity});
 const ka=key(a),kb=key(b);
 return cmpNum(a.epoch,b.epoch)||cmpList(a.release,b.release)||cmpNum(ka.pre[0],kb.pre[0])||cmpNum(ka.pre[1],kb.pre[1])||cmpNum(ka.post,kb.post)||cmpNum(ka.dev,kb.dev)||cmpLocal(a.local,b.local);
}
const withoutLocal=(v:Ver):Ver=>({...v,local:null});
const base=(v:Ver):Ver=>({epoch:v.epoch,release:v.release,pre:null,post:null,dev:null,local:null});
const isPre=(v:Ver)=>v.pre!==null||v.dev!==null;

type Op='~='|'==='|'=='|'!='|'<='|'>='|'<'|'>';
export interface Spec{op:Op;ref:string}
const SPEC=/^(~=|===|==|!=|<=|>=|<|>)\s*([A-Za-z0-9][A-Za-z0-9.*+!_-]*)$/;
export function parseSpec(text:string):Spec|null{
 const m=SPEC.exec(text.trim());if(!m)return null;
 const op=m[1] as Op,ref=m[2]!;
 if(op==='==='){return ref.length<=64?{op,ref}:null;}
 const wildcard=ref.endsWith('.*');
 if(wildcard&&op!=='=='&&op!=='!=')return null;
 const v=parseVersion(wildcard?ref.slice(0,-2):ref);
 if(!v||wildcard&&(v.local||v.pre||v.post!==null||v.dev!==null))return null;
 if(op==='~='&&v.release.length<2)return null;
 return {op,ref};
}
/** An installed version satisfies a PEP 440 specifier (the packaging.specifiers rules, without default pre-release: the version is already installed). */
export function specHolds(installed:string,spec:Spec):boolean{
 if(spec.op==='===')return installed.toLowerCase()===spec.ref.toLowerCase();
 const v=parseVersion(installed);if(!v)return false;
 const wildcard=spec.ref.endsWith('.*');
 const ref=parseVersion(wildcard?spec.ref.slice(0,-2):spec.ref)!;
 const prefix=(r:Ver,p:Ver)=>v.epoch===p.epoch&&p.release.every((n,i)=>(r.release[i]??0)===n);
 switch(spec.op){
  case '==':return wildcard?prefix(v,ref):compareVersions(ref.local?v:withoutLocal(v),ref)===0;
  case '!=':return !specHolds(installed,{op:'==',ref:spec.ref});
  case '<=':return compareVersions(withoutLocal(v),ref)<=0;
  case '>=':return compareVersions(withoutLocal(v),ref)>=0;
  case '<':{
   if(compareVersions(withoutLocal(v),ref)>=0)return false;
   return !(!isPre(ref)&&isPre(v)&&compareVersions(base(v),base(ref))===0);
  }
  case '>':{
   if(compareVersions(withoutLocal(v),ref)<=0)return false;
   if(ref.post===null&&v.post!==null&&compareVersions(base(v),base(ref))===0)return false;
   if(v.local&&compareVersions(base(v),base(ref))===0)return false;
   return true;
  }
  case '~=':{
   const head:Ver={...ref,release:ref.release.slice(0,-1),pre:null,post:null,dev:null,local:null};
   return compareVersions(withoutLocal(v),ref)>=0&&prefix(v,head);
  }
 }
}

// Environment markers (PEP 508). Runtime is Python 3.12, CPython, Linux amd64; variables that depend on patch
// or kernel are not known safely and refuse instead of guessing.
const environment:Record<string,string>={python_version:'3.12',os_name:'posix',sys_platform:'linux',platform_system:'Linux',platform_machine:'x86_64',implementation_name:'cpython',platform_python_implementation:'CPython',extra:''};
const aliases:Record<string,string>={'os.name':'os_name','sys.platform':'sys_platform','platform.machine':'platform_machine','platform.python_implementation':'platform_python_implementation',python_implementation:'platform_python_implementation'};
const unknownVariables=new Set(['python_full_version','implementation_version','platform_release','platform_version']);
type Token={kind:'(' | ')' | 'str' | 'op' | 'word';text:string};
function tokens(text:string):Token[]{
 const out:Token[]=[],re=/\s*(?:(\()|(\))|('[^']*'|"[^"]*")|(===|==|!=|~=|<=|>=|<|>)|([A-Za-z_][A-Za-z0-9_.]*))/y;
 let at=0;
 while(at<text.length){
  if(/^\s*$/.test(text.slice(at)))break;
  re.lastIndex=at;const m=re.exec(text);
  if(!m)throw fail('The environment marker after ";" could not be read, so the line was not accepted.');
  at=re.lastIndex;
  if(m[1])out.push({kind:'(',text:'('});else if(m[2])out.push({kind:')',text:')'});else if(m[3])out.push({kind:'str',text:m[3].slice(1,-1)});else if(m[4])out.push({kind:'op',text:m[4]});else out.push({kind:'word',text:m[5]!});
 }
 return out;
}
export function evaluateMarker(text:string):boolean{
 if(text.length>400)throw fail('An environment marker is too long.');
 const list=tokens(text);let i=0;
 const operand=()=>{
  const t=list[i++];if(!t)throw fail('An environment marker ended unexpectedly.');
  if(t.kind==='str')return {value:t.text,variable:null as string|null};
  if(t.kind!=='word')throw fail('An environment marker could not be read.');
  const name=aliases[t.text]??t.text;
  if(unknownVariables.has(name))throw fail(`The marker variable "${name}" is not supported because this runtime does not expose it.`);
  if(!Object.hasOwn(environment,name))throw fail(`The marker variable "${t.text.slice(0,40)}" is not known.`);
  return {value:environment[name]!,variable:name};
 };
 const compare=(left:string,op:string,right:string):boolean=>{
  if(op==='in')return right.includes(left);
  if(op==='not in')return !right.includes(left);
  const spec=parseSpec(op+right);
  if(spec&&parseVersion(left))return specHolds(left,spec);
  switch(op){case '==':case '===':return left===right;case '!=':return left!==right;case '<':return left<right;case '<=':return left<=right;case '>':return left>right;case '>=':return left>=right;default:throw fail('An environment marker uses an operator that cannot compare these values.');}
 };
 const atom=():boolean=>{
  if(list[i]?.kind==='('){i++;const value=orExpr();if(list[i++]?.kind!==')')throw fail('An environment marker has unbalanced parentheses.');return value;}
  const left=operand();
  let op=list[i++];
  if(op?.kind==='word'&&op.text==='not'){if(list[i++]?.text!=='in')throw fail('An environment marker could not be read.');op={kind:'op',text:'not in'};}
  else if(op?.kind==='word'&&op.text==='in')op={kind:'op',text:'in'};
  if(!op||op.kind!=='op')throw fail('An environment marker is missing its comparison.');
  const right=operand();
  return compare(left.value,op.text,right.value);
 };
 const andExpr=():boolean=>{let value=atom();while(list[i]?.kind==='word'&&list[i]!.text==='and'){i++;const next=atom();value=value&&next;}return value;};
 const orExpr=():boolean=>{let value=andExpr();while(list[i]?.kind==='word'&&list[i]!.text==='or'){i++;const next=andExpr();value=value||next;}return value;};
 const result=orExpr();
 if(i<list.length)throw fail('An environment marker has extra text at the end.');
 return result;
}

interface Requirement{name:string;specs:Spec[];source:string}
const NAME=/^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(?:\[[^\]]*\])?\s*(.*)$/;
const specText=(specs:Spec[])=>specs.map(s=>s.op+s.ref).join(',');
function parseRequirement(line:string,where:string):Requirement|null{
 const semi=line.indexOf(';');
 const body=(semi<0?line:line.slice(0,semi)).trim(),marker=semi<0?'':line.slice(semi+1).trim();
 const m=NAME.exec(body);
 if(!m)throw fail(`${where}: "${body.slice(0,60).replace(/[^\x20-\x7e]/g,'?')}" is not a package requirement.`);
 const name=m[1]!;
 let rest=m[2]!.trim();
 if(rest.startsWith('@'))throw fail(`${name} is a direct URL requirement; this runtime does not download packages, so only installed packages are accepted.`);
 if(/(^|\s)--?[A-Za-z]/.test(rest))throw fail(`${name} has per-requirement options (such as --hash), which are not supported.`);
 if(rest.startsWith('(')&&rest.endsWith(')'))rest=rest.slice(1,-1).trim();
 const specs:Spec[]=[];
 if(rest)for(const part of rest.split(',')){
  const spec=parseSpec(part);
  if(!spec)throw fail(`${name}: "${part.trim().slice(0,40).replace(/[^\x20-\x7e]/g,'?')}" is not a valid version specifier.`);
  specs.push(spec);
 }
 if(marker&&!evaluateMarker(marker))return null;
 return {name:norm(name),specs,source:name+specText(specs)};
}

const SAFE_PATH=/^[A-Za-z0-9._\/-]{1,200}$/;
function resolveInclude(from:string,target:string):string{
 if(!SAFE_PATH.test(target)||target.startsWith('/'))throw fail('A file named in requirements.txt (-r or -c) has a path that is not accepted; use a relative path inside the app.');
 const parts=from.split('/').slice(0,-1);
 for(const part of target.split('/')){if(!part||part==='.')continue;if(part==='..'){if(!parts.length)throw fail('A file named in requirements.txt (-r or -c) points outside the app.');parts.pop();}else parts.push(part);}
 return parts.join('/');
}
const decodeUtf8=(buffer:Buffer,path:string)=>{try{return new TextDecoder('utf-8',{fatal:true}).decode(buffer);}catch{throw fail(`${path} is not valid UTF-8 text.`);}};

/** Accept requirements.txt only if every package is already installed and the installed version satisfies the specifiers and constraints. Nothing is installed. */
export function checkRequirements(files:Map<string,Buffer>,installed:Record<string,string>,entry='requirements.txt'):void{
 const wanted:Requirement[]=[],constraints=new Map<string,Requirement[]>(),visited=new Set<string>();
 let lines=0;
 const read=(path:string,mode:'requirements'|'constraints',depth:number)=>{
  if(depth>4)throw fail('requirements.txt includes files nested too deeply.');
  if(visited.has(mode+':'+path))throw fail(`${path} is included more than once (or in a loop).`);
  visited.add(mode+':'+path);
  const buffer=files.get(path);
  if(!buffer)throw fail(`${path} is named in requirements.txt but is not part of the deployment; add the file or remove the line.`);
  if(buffer.length>64*1024)throw fail(`${path} is larger than 64 KiB.`);
  const joined=decodeUtf8(buffer,path).replace(/\\\r?\n/g,' ');
  for(const raw of joined.split(/\r?\n/)){
   const line=raw.replace(/(^|\s)#.*$/,'').trim();
   if(!line)continue;
   if(++lines>1000)throw fail('requirements.txt has too many lines.');
   if(line.startsWith('-')){
    const opt=/^(-r|--requirement|-c|--constraint)(?:\s*=\s*|\s+|(?=[^\s=-]))(\S+)$/.exec(line);
    if(opt){
     const kind=opt[1]==='-r'||opt[1]==='--requirement'?'requirements':'constraints';
     read(resolveInclude(path,opt[2]!),mode==='constraints'?'constraints':kind,depth+1);
     continue;
    }
    const name=/^--?[A-Za-z][A-Za-z-]{0,39}/.exec(line)?.[0]??'-';
    throw fail(`The option ${name} in ${path} is not supported: this runtime does not install packages, so index, URL and build options have no effect. Remove the line.`);
   }
   const requirement=parseRequirement(line,path);
   if(!requirement)continue;
   if(mode==='constraints')constraints.set(requirement.name,[...constraints.get(requirement.name)??[],requirement]);
   else wanted.push(requirement);
  }
 };
 read(entry,'requirements',0);
 for(const requirement of wanted){
  // Object.hasOwn: a name like "builder" cannot read the prototype and pass as installed (or break with 500).
  const version=Object.hasOwn(installed,requirement.name)?installed[requirement.name]:undefined;
  if(typeof version!=='string')throw fail(`${requirement.source}: package ${requirement.name} is not available in this runtime.`);
  for(const item of [requirement,...constraints.get(requirement.name)??[]])
   for(const spec of item.specs)if(!specHolds(version,spec))throw fail(`${item.source} is not satisfied by installed ${version.slice(0,40)}${item===requirement?'':' (constraint)'}.`);
 }
}
