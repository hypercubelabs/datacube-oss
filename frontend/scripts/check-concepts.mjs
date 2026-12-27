/**
 * Static checks for the local storage adapter (ADR-18). Requires Node.js and yaml.
 * Tracks store.get/refresh/update, D/M, mutate/mutateModel and mutateApps/mutateEvals
 * callbacks, including direct aliases, literal keys and keys computed from constants.
 * The unit of ownership is a root key or dx collection. Assignments and mutating
 * method calls count as writes. The scanner cannot infer aliases passed through
 * helpers, eval, reflection or template expressions. It provides no security boundary.
 * Dynamic callback keys require an explicit exception in the known duplicates list.
 * Each exception matches a fingerprint and count and never exempts an entire file.
 *
 * In platform/db/migrations/<group>/, each table must use an allowed schema and
 * appear as canonical_storage (<schema>.<table>) on a concept owned by the group.
 * The SQL scanner handles comments and literals in one pass. It rejects statements
 * that can create, move or rename tables beyond the scanner's view.
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {parse} from 'yaml';

export const root=fileURLToPath(new URL('../../',import.meta.url));
const src=path.join(root,'frontend/src');
const relative=file=>path.relative(root,file).split(path.sep).join('/');
const hash=value=>createHash('sha256').update(value).digest('hex');
const assignments=new Set(['=','||=','&&=','??=','+=','-=','++','--','*=','/=']);
const mutators=new Set(['push','unshift','pop','shift','splice','sort','reverse','copyWithin','fill']);
const groups=['fundacao','dados','transformacao','ontologia','acoes','aplicacoes','tess','operacao'];
// Migration subgroups have their own directory and schema. The parent group owns the tables.
const subgroups={aplicacoes_dashboards:'aplicacoes',alerts:'acoes',jobs:'transformacao'};
const baseline='ea60cc4b69eaab6e3823c979e6da7fec3c2c40b483c8fb2a71ce2f88a5898d35';
function gitText(ref,file){const r=spawnSync('git',['show',`${ref}:${file}`],{cwd:root,encoding:'utf8',maxBuffer:8*1024*1024});return r.status===0?r.stdout:null;}

// Skip comments and treat strings as single tokens while preserving source offsets.
export function tokens(text){
 const out=[];let i=0;
 while(i<text.length){
  const start=i,c=text[i];
  if(/\s/.test(c)){i++;continue;}
  if(text.startsWith('//',i)){i=text.indexOf('\n',i);if(i<0)break;continue;}
  if(text.startsWith('/*',i)){const end=text.indexOf('*/',i+2);i=end<0?text.length:end+2;continue;}
  if(c==='"'||c==="'"||c==='`'){
   i++;while(i<text.length){if(text[i]==='\\'){i+=2;continue;}if(text[i++]===c)break;}
   const raw=text.slice(start,i);let value=raw.slice(1,-1);
   if(c==='"')try{value=JSON.parse(raw);}catch{}
   out.push({v:value,kind:c==='`'?'template':'string',start,end:i});continue;
  }
  const previous=out.at(-1)?.v;
  if(c==='/'&&(!previous||['(','=',':',',','!','&&','||','return','=>','?','[',';'].includes(previous))){
   let j=i+1,bracket=false;for(;j<text.length&&text[j]!=='\n';j++){if(text[j]==='\\'){j++;continue;}if(text[j]==='[')bracket=true;if(text[j]===']')bracket=false;if(text[j]==='/'&&!bracket)break;}
   if(text[j]==='/'){i=j+1;while(/[a-z]/i.test(text[i]||'')&&i<text.length)i++;out.push({v:text.slice(start,i),kind:'regex',start,end:i});continue;}
  }
  const id=/^[\w$]+/.exec(text.slice(i));
  if(id){i+=id[0].length;out.push({v:id[0],kind:'id',start,end:i});continue;}
  const op=['===','!==','||=','&&=','??=','=>','?.','==','!=','++','--','+=','-=','*=','/=','&&','||','??','...'].find(x=>text.startsWith(x,i))||c;
  i+=op.length;out.push({v:op,kind:'punct',start,end:i});
 }
 return out;
}
function pairs(ts){const map=new Map(),stack=[];for(let i=0;i<ts.length;i++){if(ts[i].kind!=='punct')continue;const v=ts[i].v;if(['(','[','{'].includes(v))stack.push(i);else if([')',']','}'].includes(v)){const a=stack.pop();if(a!==undefined){map.set(a,i);map.set(i,a);}}}return map;}
function objectKeys(ts,open,ps){const result=[];for(let i=open+1;i<(ps.get(open)??open);i++){if((ts[i].kind==='id'||ts[i].kind==='string')&&ts[i+1]?.v===':')result.push(i);if(ts[i].kind==='punct'&&['{','[','('].includes(ts[i].v))i=ps.get(i)??i;}return result;}
function files(dir){return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en')).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):/\.(?:js|json|mjs|ts)$/.test(e.name)?[path.join(dir,e.name)]:[]);}

// Check ownership of every CREATE TABLE in migrations without executing SQL.
const migrationsDir='platform/db/migrations';
// Replace line comments and nested block comments with spaces and clear string contents.
// Keep quoted identifiers and recursively scan dollar-quoted DO and function bodies.
// Reject unterminated tokens to avoid silently skipping table definitions.
export function sqlCode(sql){
 let out='',i=0;const n=sql.length;
 while(i<n){
  const c=sql[i],d=sql[i+1];
  if(c==='-'&&d==='-'){while(i<n&&sql[i]!=='\n')i++;out+=' ';continue;}
  if(c==='/'&&d==='*'){
   let depth=1;i+=2;
   while(i<n&&depth){if(sql[i]==='/'&&sql[i+1]==='*'){depth++;i+=2;}else if(sql[i]==='*'&&sql[i+1]==='/'){depth--;i+=2;}else i++;}
   if(depth)throw Error('Unterminated block comment');
   out+=' ';continue;
  }
  if(c==="'"){
   const escapes=/(^|[^\w$])[eE]$/.test(out);
   let j=i+1,closed=false;
   while(j<n){
    if(escapes&&sql[j]==='\\'){j+=2;continue;}
    if(sql[j]==="'"){if(sql[j+1]==="'"){j+=2;continue;}closed=true;j++;break;}
    j++;
   }
   if(!closed)throw Error('Unterminated string literal');
   out+="''";i=j;continue;
  }
  if(c==='"'){
   let j=i+1;
   while(j<n){if(sql[j]==='"'){if(sql[j+1]==='"'){j+=2;continue;}break;}j++;}
   if(j>=n)throw Error('Unterminated quoted identifier');
   out+=sql.slice(i,j+1);i=j+1;continue;
  }
  if(c==='$'&&!/[\w$]$/.test(out)){
   const tag=/^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i,i+80));
   if(tag){
    const end=sql.indexOf(tag[0],i+tag[0].length);
    if(end<0)throw Error('Unterminated dollar-quoted body opened with '+tag[0]+'.');
    out+=tag[0]+sqlCode(sql.slice(i+tag[0].length,end))+tag[0];i=end+tag[0].length;continue;
   }
  }
  out+=c;i++;
 }
 return out;
}
const tablesIn=code=>[...code.matchAll(/\bCREATE\s+(?:(?:GLOBAL\s+|LOCAL\s+)?(?:TEMP|TEMPORARY)\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("[^"]+"|[A-Za-z_][\w$]*)(?:\s*\.\s*("[^"]+"|[A-Za-z_][\w$]*))?/gi)].map(m=>{const name=x=>x.startsWith('"')?x.slice(1,-1):x.toLowerCase();return m[2]?{schema:name(m[1]),table:name(m[2])}:{schema:null,table:name(m[1])};});
export const migrationTables=sql=>tablesIn(sqlCode(sql));
// Reject statements that can bypass a literal CREATE TABLE <schema>.<table> declaration.
// This conservative check also flags SELECT ... INTO assignments to PL/pgSQL variables.
export function migrationHazards(code){
 const found=[];
 const before=at=>(/([A-Za-z_]+|,)\s*$/.exec(code.slice(0,at))||[])[1]?.toUpperCase();
 for(const m of code.matchAll(/\bEXECUTE\b/gi)){
  const next=/^\s*([A-Za-z_]+)/.exec(code.slice(m.index+7))?.[1]?.toUpperCase();
  if(['GRANT','REVOKE',',','FOR'].includes(before(m.index))||['FUNCTION','PROCEDURE'].includes(next))continue;
  found.push('Dynamic SQL (EXECUTE) is prohibited because the guard cannot identify tables it creates.');break;
 }
 for(const m of code.matchAll(/\bINTO\b/gi)){
  if(['INSERT','MERGE'].includes(before(m.index)))continue;
  found.push('SELECT ... INTO can create an unregistered table. Use CREATE TABLE ... AS.');break;
 }
 if(/\bFOREIGN\s+TABLE\b|\bIMPORT\s+FOREIGN\s+SCHEMA\b/i.test(code))found.push('Foreign tables are unsupported because RLS does not apply and the guard cannot register them.');
 if(/\bALTER\s+(?:FOREIGN\s+)?TABLE\b[^;]*?\b(?:SET\s+SCHEMA|RENAME\s+TO)\b/i.test(code))found.push('ALTER TABLE ... SET SCHEMA or RENAME TO would move or rename a registered table.');
 return found;
}
// platform/db/src/migrate.ts verifies checksums of applied migrations. Exempt only the
// exact path and SHA-256 of the SQL with LF line endings, as normalized by the runner.
// In 0034_automate.sql (DAT-132), the FOREACH loop uses EXECUTE format() only to enable
// and force row-level security and create the tenant_isolation policy on registered tables.
// These are acoes.automate_automations, acoes.automate_members and acoes.automate_runs
// (object-automation, automation-member and automation-run). Table ownership checks still apply.
export const dynamicSqlExceptions=new Map([
 ['platform/db/migrations/acoes/0034_automate.sql','a14890ea86fcf8d3f5b0fecc58bd47b09341227a8de78cabfe275c63b6e57e46'],
]);
const dynamicSqlAllowed=m=>dynamicSqlExceptions.get(m.file)===hash(m.sql.replace(/\r\n/g,'\n'));
// Apply the same path and LF-normalized SHA-256 check to 0078_clean_room_runs.sql
// (DAT-248), already applied on port 8470. In the PL/pgSQL function clean_room_run_pin,
// SELECT count(*) INTO unresolved FROM dados.clean_room_run_pinned(...) assigns a local
// variable. Exempt only this migration from the SELECT ... INTO warning.
// Use variable := (SELECT ...) in new migrations.
export const selectIntoExceptions=new Map([
 ['platform/db/migrations/dados/0078_clean_room_runs.sql','6e647d427b7ab75287ad43e7107ab82569cd959e17fa6427764e5de1b4d7eabf'],
]);
const selectIntoAllowed=m=>selectIntoExceptions.get(m.file)===hash(m.sql.replace(/\r\n/g,'\n'));
export function migrationFiles(){
 const dir=path.join(root,migrationsDir);
 if(!fs.existsSync(dir))return [];
 return fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name,'en')).flatMap(g=>fs.readdirSync(path.join(dir,g.name)).filter(f=>f.endsWith('.sql')).sort().map(f=>({file:`${migrationsDir}/${g.name}/${f}`,group:g.name,sql:fs.readFileSync(path.join(dir,g.name,f),'utf8')})));
}
export function checkMigrationTables(registry,migrations){
 const owners=new Map(),errors=[];
 for(const c of [...registry.concepts,...(registry.v1_concepts??[])])if(!c.alias_of&&typeof c.canonical_storage==='string')owners.set(c.canonical_storage,c.group);
 const refuse=(m,key,message)=>errors.push({rule:'migration-table',file:m.file,key,line:1,message});
 for(const m of migrations){
  if(!groups.includes(m.group)&&!Object.hasOwn(subgroups,m.group))refuse(m,m.group,'The migration directory must belong to one of the eight groups or a registered subgroup.');
  let code;
  try{code=sqlCode(m.sql);}catch(e){refuse(m,'sql','The guard could not parse the SQL. '+e.message);continue;}
  for(const message of migrationHazards(code))if(!(dynamicSqlAllowed(m)&&message.startsWith('Dynamic SQL (EXECUTE)'))&&!(selectIntoAllowed(m)&&message.startsWith('SELECT ... INTO')))refuse(m,'sql',message);
  for(const t of tablesIn(code)){
   const key=(t.schema??'?')+'.'+t.table;
   if((t.schema!==m.group&&t.schema!==subgroups[m.group]))refuse(m,key,'Table outside the schema for migration group ('+m.group+')');
   else if(owners.get(key)!==(subgroups[m.group]??m.group))refuse(m,key,'The table has no matching canonical storage owner in concepts.yaml.');
  }
 }
 return errors;
}

export function scanFile(file,text,registry){
 const ts=tokens(text),ps=pairs(ts),found=[],seen=new Set(),constants=new Map();
 const scopeEnd=at=>{let end=ts.length;for(let j=0;j<at;j++)if(ts[j].kind==='punct'&&ts[j].v==='{'&&ps.get(j)>at)end=Math.min(end,ps.get(j));return end;};
 const arrowEnd=arrow=>{if(ts[arrow+1]?.v==='{')return ps.get(arrow+1)??ts.length;let j=arrow+1;for(;j<ts.length;j++){if(ts[j].kind!=='punct')continue;if([',',';',')',']','}'].includes(ts[j].v))break;if(['(','[','{'].includes(ts[j].v))j=ps.get(j)??j;}return j;};
 const shadows=[];
 for(let i=0;i<ts.length;i++)if(ts[i].kind==='punct'&&ts[i].v==='=>'){
  const a=ts[i-1]?.v===')'?ps.get(i-1)+1:i-1;
  shadows.push({start:i+1,end:arrowEnd(i),params:ts.slice(a,i).filter(t=>t.kind==='id').map(t=>t.v)});
 }
 const emit=(rule,key,i)=>{
  const signature=ts.slice(Math.max(0,i-2),Math.min(ts.length,i+14)).map(t=>[t.kind,typeof t.v==='string'?t.v.replace(/Tess Agent/g,'Genie Agent'):t.v]); // DAT-315: Preserve existing fingerprints across the agent rename.
  const finding={rule,key,file,line:text.slice(0,ts[i]?.start??0).split('\n').length,fingerprint:hash(JSON.stringify(signature))};
  const identity=rule+':'+key+':'+i;if(!seen.has(identity)){seen.add(identity);found.push(finding);}
 };
 for(let i=0;i<ts.length-2;i++)if(ts[i].kind==='id'&&ts[i+1].v==='='&&ts[i+2].kind==='string')constants.set(ts[i].v,ts[i+2].v);
 const access=(at,prefix)=>{
  let i=at,parts=[],dynamic=false;
  while(i<ts.length){
   if(['.','?.'].includes(ts[i].v)&&ts[i+1]?.kind==='id'){parts.push(ts[i+1].v);i+=2;}
   else if(ts[i].v==='['){const end=ps.get(i);if(end===undefined)break;const key=ts[i+1];if(end===i+2&&(key.kind==='string'||constants.has(key.v)))parts.push(key.kind==='string'?key.v:constants.get(key.v));else{dynamic=true;parts.push('*');}i=end+1;}
   else break;
  }
  if(!parts.length)return {full:prefix,end:i};
  const full=[...prefix,...parts],key=full[0]==='dx'&&full.length>1?'dx.'+full[1]:full[0];
  const write=assignments.has(ts[i]?.v)||mutators.has(parts.at(-1))&&ts[i]?.v==='('||ts[at-2]?.v==='delete';
  if(key.includes('*')){if(write)emit('dynamic-storage',key,at);return {full,end:i};}
  // Check collections inside mutate/D. The ls.dx property is a wrapper.
  const concept=registry.concepts.find(c=>c.storage.includes(key));
  if(!concept)emit('unregistered-storage',key,at);
  else if(write&&file!==concept.api)emit('foreign-write',key,at);
  return {full,end:i};
 };
 const ranges=[];
 for(let i=0;i<ts.length;i++){
  let method,prefix,open;
  if(ts[i].v==='store'&&ts[i+1]?.v==='.'&&['get','refresh','update'].includes(ts[i+2]?.v)&&ts[i+3]?.v==='('){method=ts[i+2].v;prefix=[];open=i+3;}
  else if(['D','M','mutate','mutateModel','mutateApps','mutateEvals'].includes(ts[i].v)&&ts[i+1]?.v==='('){method=ts[i].v;prefix=method==='M'||method==='mutateModel'?['dx','model']:method==='mutateApps'?['dx','devapps']:method==='mutateEvals'?['dx','evals']:['dx'];open=i+1;}
  if(!method)continue;
  const end=ps.get(open);if(end===undefined)continue;
  if(['update','mutate','mutateModel','mutateApps','mutateEvals'].includes(method)){
   let a=open+1;if(ts[a]?.v==='(')a++;if(ts[a]?.kind!=='id')continue;
   let arrow=a+1;if(ts[arrow]?.v===')')arrow++;if(ts[arrow]?.v!=='=>')continue;
   ranges.push({alias:ts[a].v,prefix,start:arrow+1,end:Math.min(end,arrowEnd(arrow))});
  }else{
   const member=access(end+1,prefix);
   if(ts[i-1]?.v==='='&&ts[i-2]?.kind==='id'&&ts[member.end]?.v!=='(')ranges.push({alias:ts[i-2].v,prefix:member.full,start:member.end,end:scopeEnd(i)});
  }
 }
 for(const range of ranges)for(let i=range.start;i<range.end;i++){
  if(shadows.some(s=>s.start>range.start&&s.start<=i&&i<s.end&&s.params.includes(range.alias)))continue;
  if(ts[i].kind==='id'&&ts[i].v===range.alias&&ts[i+1]?.v==='='&&ts[i-1]?.v!=='.'){
   const end=scopeEnd(i);
   if(['const','let'].includes(ts[i-1]?.v)&&end<range.end){i=end;continue;}
   break;
  }
  if(ts[i].kind==='id'&&ts[i].v===range.alias&&ts[i-1]?.v!=='.'){
   const member=access(i+1,range.prefix);
   if(ts[i-1]?.v==='='&&ts[i-2]?.kind==='id'&&ts[member.end]?.v!=='('&&ts[i-2].v!==range.alias){
    const alias=ts[i-2].v,start=member.end,end=Math.min(range.end,scopeEnd(i));
    if(!ranges.some(r=>r.alias===alias&&r.start===start))ranges.push({alias,prefix:member.full,start,end});
   }
  }
  if(ts[i].v==='Object'&&ts[i+1]?.v==='.'&&ts[i+2]?.v==='assign'&&ts[i+4]?.v===range.alias&&ts[i+5]?.v===','&&ts[i+6]?.v==='{')for(const k of objectKeys(ts,i+6,ps)){
   const full=[...range.prefix,ts[k].v],key=full[0]==='dx'&&full.length>1?'dx.'+full[1]:full[0],c=registry.concepts.find(c=>c.storage.includes(key));if(!c)emit('unregistered-storage',key,k);else if(c.api!==file)emit('foreign-write',key,k);
  }
 }
 // Check keys in the initial documents, including collections with no writer.
 if(file==='frontend/src/core/store.js'||file==='frontend/src/services/dx-data.js'){
  const name=file.includes('store.js')?'empty':'doc';
  const index=ts.findIndex((t,i)=>t.v===name&&ts[i+1]?.v==='=');
  if(index>=0){let open=index+2;while(open<ts.length&&ts[open].v!=='{')open++;for(const k of objectKeys(ts,open,ps)){const key=(name==='doc'?'dx.':'')+ts[k].v;if(!registry.concepts.some(c=>c.storage.includes(key)))emit('unregistered-storage',key,k);}}
 }
 for(const concept of registry.concepts)for(const pattern of concept.literal_patterns??[]){
  const matcher=new RegExp(pattern.id_pattern,'i');
  for(let i=0;i<ts.length;i++)if(ts[i].v==='['&&ts[i].kind==='punct'){
   const end=ps.get(i);if(end===undefined)continue;
   let matches=0;for(let j=i+1;j<end;j++){if(ts[j].v!=='{')continue;const keys=objectKeys(ts,j,ps);const id=keys.find(k=>ts[k].v==='id'),hasName=keys.some(k=>ts[k].v==='name');if(id!==undefined&&hasName&&ts[id+2]?.kind==='string'&&matcher.test(ts[id+2].v))matches++;j=ps.get(j)??j;}
   if(matches&&file!==concept.api)emit('literal-list',concept.id,i);
  }
 }
 // Also check localStorage keys outside the main document.
 for(let i=0;i<ts.length;i++)if(ts[i].v==='localStorage'&&ts[i+1]?.v==='.'&&['getItem','setItem','removeItem'].includes(ts[i+2]?.v)){
  const token=ts[i+4],key=token?.kind==='string'?token.v:constants.get(token?.v);
  if(!key){emit('dynamic-storage','localStorage.*',i);continue;}
  const storage='localStorage:'+key,c=registry.concepts.find(c=>c.storage.includes(storage));
  if(!c)emit('unregistered-storage',storage,i);else if(ts[i+2].v!=='getItem'&&file!==c.api)emit('foreign-write',storage,i);
 }
 return found;
}

export function check(){
 const registryPath='contracts/concepts.yaml',debtPath='contracts/known-duplicates.yaml';
 const registry=parse(fs.readFileSync(path.join(root,registryPath),'utf8')),debt=parse(fs.readFileSync(path.join(root,debtPath),'utf8'));
 const errors=[],known=[],raw=[];
 const error=(rule,file,key,message)=>errors.push({rule,file,key,line:1,message});
 if(registry.version!==1||debt.version!==1||!Array.isArray(registry.concepts)||!Array.isArray(registry.routes)||!Array.isArray(debt.duplicates))throw Error('Invalid concept registry or known duplicates file format.');
 const ids=new Set(),storage=new Set();
 for(const c of registry.concepts){
  if(ids.has(c.id)||!/^[a-z][a-z0-9-]*$/.test(c.id))error('registry',registryPath,c.id,'Invalid or duplicate concept ID.');ids.add(c.id);
  if(!groups.includes(c.group)||!c.name||!c.contract||!Array.isArray(c.screens)||!Array.isArray(c.storage)||!c.api?.startsWith('frontend/src/services/')||!fs.existsSync(path.join(root,c.api)))error('registry',registryPath,c.id,'Check the concept group, name, contract, screens, storage and API file.');
  for(const key of c.storage){if(storage.has(key))error('registry',registryPath,key,'Multiple concepts own this storage key.');storage.add(key);}
 }
 for(const c of registry.concepts)if(c.alias_of&&(!ids.has(c.alias_of)||registry.concepts.find(x=>x.id===c.alias_of)?.group!==c.group))error('registry',registryPath,c.id,'The alias must reference a canonical owner in the same group.');
 const routesFile='frontend/src/core/routes.js';
 // Read route declarations without relying on browser state.
 const ts=tokens(fs.readFileSync(path.join(root,routesFile),'utf8'));
 const own=ts.findIndex(t=>t.v==='ownRoutes'),start=ts.findIndex((t,i)=>i>own&&t.v==='['),ps=pairs(ts);
 const routes=new Set(ts.slice(start+1,ps.get(start)).filter(t=>t.kind==='string').map(t=>t.v));
 // Treat SQL Warehouses as a tab and validate the destinations of navigation links.
 const nav=ts.findIndex(t=>t.v==='NAV'),navStart=ts.findIndex((t,i)=>i>nav&&t.v==='[');
 const labels=ts.slice(navStart+1,ps.get(navStart)).filter(t=>t.kind==='string').map(t=>t.v);
 if(labels.includes('SQL Warehouses'))routes.add('compute?tab=sql-warehouses');
 const slugAt=ts.findIndex(t=>t.v==='slugs'),slugOpen=ts.findIndex((t,i)=>i>slugAt&&t.v==='{');
 for(const k of objectKeys(ts,slugOpen,ps))if(labels.includes(ts[k].v)&&ts[k].v!=='SQL Warehouses'&&!routes.has(ts[k+2]?.v))error('route',routesFile,ts[k+2]?.v,'The NAV destination has no matching route in ownRoutes.');
 const seenRoutes=new Set();
 for(const r of registry.routes){if(seenRoutes.has(r.path)||!groups.includes(r.group)||!r.concepts?.length||r.concepts.some(id=>!ids.has(id)))error('route',registryPath,r.path,'Duplicate route, invalid group or missing or unknown concepts.');seenRoutes.add(r.path);if(!routes.has(r.path))error('route',registryPath,r.path,'The route no longer exists in the code. Remove it from the registry.');}
 for(const r of routes)if(!seenRoutes.has(r))error('route',routesFile,r,'Register the route with its group and concepts.');
 for(const c of registry.concepts)for(const r of c.screens)if(!seenRoutes.has(r)||!registry.routes.find(x=>x.path===r)?.concepts.includes(c.id))error('route',registryPath,c.id,'Associate the concept with this screen in the registry: '+r);
 const migrations=migrationFiles();
 errors.push(...checkMigrationTables(registry,migrations));
 const sourceFiles=files(src),contents=new Map();
 for(const file of sourceFiles){const name=relative(file),text=fs.readFileSync(file,'utf8');contents.set(name,text);raw.push(...scanFile(name,text,registry));}
 const allowances=[];const debtIds=new Set(),allowanceIds=new Set();
 if(debt.baseline!==baseline)error('debt',debtPath,'baseline','The known duplicates baseline must remain unchanged.');
 // Use fixed public limits that require no history before the initial release.
 const source=fs.readFileSync(path.join(root,'contracts/duplicate-limits.json'),'utf8');
 if(hash(source)!==baseline)error('debt',debtPath,'baseline','The duplicate limits have changed.');
 const limits=JSON.parse(source);
 const allowedDebt=new Set(Object.keys(limits));
 for(const entry of debt.duplicates){
  if(!allowedDebt.has(entry.id))error('debt',debtPath,entry.id,'This duplicate is absent from the fixed baseline.');
  if(debtIds.has(entry.id)||!ids.has(entry.concept)||registry.concepts.find(c=>c.id===entry.concept)?.group!==entry.group||!/^DAT-\d+$/.test(entry.task)||!entry.locations?.length)error('debt',debtPath,entry.id,'Check the duplicate ID, concept, owner, task and source locations.');debtIds.add(entry.id);
  for(const location of entry.locations??[]){const text=contents.get(location.file);if(!text||!location.anchor||!text.includes(location.anchor))error('stale-debt',debtPath,entry.id,'The source location changed. Remove or update the corresponding duplicate entry for '+location.file);}
  for(const f of entry.findings??[]){
   const identity=[f.rule,f.file,f.key,f.fingerprint].join(':');
   if(allowanceIds.has(identity))error('debt',debtPath,entry.id,'Multiple entries declare the same exception.');allowanceIds.add(identity);
   const maximum=limits[entry.id]?.[identity];
   if(!Number.isInteger(f.count)||f.count<1||!Number.isInteger(maximum)||f.count>maximum)error('debt',debtPath,entry.id,'Missing or expanded exception for '+f.file+' '+f.key);
   allowances.push({...f,used:0,debt:entry.id});
  }
 }
 // Compare with the base revision to prevent reintroducing resolved duplicates.
 const baseArg=process.argv.indexOf('--base'),ref=baseArg>=0?process.argv[baseArg+1]:(process.env.GITHUB_EVENT_NAME==='push'?'HEAD^':'origin/main');
 const previousText=(ref?gitText(ref,debtPath):null)??(baseArg<0?gitText('HEAD',debtPath):null);
 if(baseArg>=0&&!previousText)error('debt',debtPath,ref??'--base','The comparison revision is unavailable.');
 if(previousText){const previous=parse(previousText);for(const d of debt.duplicates){const p=previous.duplicates?.find(x=>x.id===d.id);if(!p){error('debt',debtPath,d.id,'A removed duplicate cannot be reintroduced.');continue;}for(const f of d.findings??[]){const old=p.findings?.find(x=>x.rule===f.rule&&x.file===f.file&&x.key===f.key&&x.fingerprint===f.fingerprint);if(!old||f.count>old.count)error('debt',debtPath,d.id,'An existing exception cannot be expanded.');}}}
 for(const f of raw){const a=allowances.find(a=>a.rule===f.rule&&a.file===f.file&&a.key===f.key&&a.fingerprint===f.fingerprint&&a.used<a.count);if(a){a.used++;known.push({...f,debt:a.debt});}else errors.push({...f,message:({'unregistered-storage':'Unregistered storage key.','foreign-write':'Only the owning API may write this storage key.','dynamic-storage':'The guard cannot resolve this dynamic storage key statically.','literal-list':'Local list duplicates a concept managed by another API.'})[f.rule]});}
 for(const a of allowances)if(a.used!==a.count)error('stale-debt',debtPath,a.debt,'The finding changed or was resolved. Remove the stale exception for '+a.file+' '+a.key);
 const sort=(a,b)=>a.file.localeCompare(b.file,'en')||a.line-b.line||a.rule.localeCompare(b.rule,'en')||a.key.localeCompare(b.key,'en');
 return {concepts:registry.concepts.length,owners:groups.length,routes:routes.size,knownDebt:debt.duplicates.length,knownFindings:known.length,migrationTables:migrations.reduce((n,m)=>{try{return n+migrationTables(m.sql).length;}catch{return n;}},0),errors:errors.sort(sort),known:known.sort(sort),raw:raw.sort(sort),inventory:{concepts:registry.concepts.map(c=>({id:c.id,group:c.group,storage:c.storage,api:c.api,screens:c.screens})),routes:registry.routes}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const result=check();if(process.argv.includes('--json'))console.log(JSON.stringify(result,null,2));else{for(const e of result.errors)console.error(`${e.file}:${e.line}: ${e.message} [${e.rule}: ${e.key}]`);console.log(`Checked ${result.concepts} concepts, ${result.owners} owners, ${result.routes} routes and ${result.migrationTables} migration tables. Found ${result.knownDebt} known duplicates (${result.knownFindings} occurrences) and ${result.errors.length} errors.`);}process.exitCode=result.errors.length&&!process.argv.includes('--warn')?1:0;}
 catch(e){if(process.argv.includes('--json'))console.log(JSON.stringify({errors:[{rule:'configuration',message:e.message}]}));else console.error('Concept check failed. '+e.message);process.exitCode=1;}
}
