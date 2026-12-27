import {SQL_COMPLETION as t} from '../core/sql-completion-strings.js';
const reserved=new Set('SELECT FROM JOIN LEFT RIGHT FULL INNER OUTER CROSS ON USING WHERE GROUP ORDER BY HAVING LIMIT OFFSET UNION EXCEPT INTERSECT AS WITH QUALIFY WINDOW LATERAL'.split(' '));
const identifier=x=>x?.kind==='id'||x?.kind==='word';
const name=x=>x.kind==='word'?x.value.toLowerCase():x.value;
const keyword=x=>x?.kind==='word'?x.value.toUpperCase():'';
const quote=value=> '"'+String(value).replaceAll('"','""')+'"';
// Context lexer only: no execution or schema geesses. Quotes/comments rein offsets.
function lex(sql){
 const out=[];let i=0,depth=0,serial=0;const scopes=[];
 while(i<sql.length){const start=i,c=sql[i],next=sql[i+1];if(/\s/.test(c)){i++;continue;}
  let kind='p',value=c,closed=true;
  if(c==='-'&&next==='-'){kind='comment';i+=2;while(i<sql.length&&sql[i]!=='\n')i++;closed=i<sql.length;}
  else if(c==='/'&&next==='*'){kind='comment';let n=1;i+=2;while(i<sql.length&&n){if(sql[i]==='/'&&sql[i+1]==='*'){n++;i+=2;}else if(sql[i]==='*'&&sql[i+1]==='/'){n--;i+=2;}else i++;}closed=n===0;}
  else if(c==='$'&&/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.test(sql.slice(i))){kind='literal';const tag=sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)[0],end=sql.indexOf(tag,i+tag.length);closed=end>=0;i=closed?end+tag.length:sql.length;}
  else if(c===String.fromCharCode(39)||c==='"'||c==='`'){kind=c===String.fromCharCode(39)?'literal':'id';value='';closed=false;i++;while(i<sql.length){if(sql[i]===c){if(sql[i+1]===c){value+=c;i+=2;continue;}i++;closed=true;break;}if(kind==='literal'&&sql[i]==='\\'&&i+1<sql.length){value+=sql.slice(i,i+2);i+=2;}else value+=sql[i++];}}
  else if(/[\p{L}_]/u.test(c)){kind='word';i++;while(/[\p{L}\p{N}_$]/u.test(sql[i]||''))i++;value=sql.slice(start,i);}
  else{i++;if(c===')'){depth=Math.max(0,depth-1);scopes.pop();}}
  const token={kind,value,start,end:i,depth,closed,scope:[...scopes]};if(kind==='p'&&c==='('){depth++;scopes.push(++serial);}token.afterScope=[...scopes];out.push(token);
 }
 return out;
}
function chain(tokens,at){const parts=[];let next=at;while(identifier(tokens[next])){parts.push(name(tokens[next++]));if(tokens[next]?.value!=='.'||!identifier(tokens[next+1]))break;next++;}return {parts,next};}
export function sqlCompletionContext(sql,offset){
 if(typeof sql!=='string'||sql.length>200000||!Number.isInteger(offset)||offset<0||offset>sql.length)return null;
 const all=lex(sql),inside=all.find(x=>offset>x.start&&(offset<x.end||!x.closed&&offset===x.end));if(inside&&['literal','comment'].includes(inside.kind))return null;
 const left=all.filter(x=>x.kind!=='comment'&&x.end<=offset),current=all.find(x=>identifier(x)&&x.start<offset&&offset<=x.end);
 let start=offset,end=offset,prefix='',at=left.length,qualifiers=[];
 if(current){start=current.start;end=current.end;prefix=sql.slice(start,offset);if(current.kind==='id'){prefix=prefix.slice(1);if(current.closed&&offset===current.end)prefix=prefix.slice(0,-1);prefix=prefix.replaceAll('""','"').replaceAll('``','`');}if(left.at(-1)===current)at--;}
 let back=at-1;while(left[back]?.value==='.'&&identifier(left[back-1])){qualifiers.unshift(name(left[back-1]));back-=2;}
 const depth=current?.depth??left.at(-1)?.depth??0,scope=current?.scope??left.at(-1)?.afterScope??[];
 const statementStart=[...all].reverse().find(x=>x.kind==='p'&&x.value===';'&&x.end<=offset)?.end??0,statementEnd=all.find(x=>x.kind==='p'&&x.value===';'&&x.start>=offset)?.start??sql.length;
 const tokens=all.filter(x=>x.kind!=='comment'&&x.start>=statementStart&&x.end<=statementEnd),ctes=new Set();
 for(let j=0;j<tokens.length;j++)if(identifier(tokens[j])&&keyword(tokens[j+1])==='AS'&&tokens[j+2]?.value==='(')ctes.add(name(tokens[j]));
 const operators=new Map(),bounds=new Map();for(const token of tokens)if(['UNION','EXCEPT','INTERSECT'].includes(keyword(token))){const key=token.scope.join(',');if(!operators.has(key))operators.set(key,[]);operators.get(key).push(token.start);}
 const inArm=token=>{const key=token.scope.join(',');if(!bounds.has(key)){const positions=operators.get(key)||[];bounds.set(key,[positions.filter(p=>p<offset).at(-1)??-1,positions.find(p=>p>=offset)??sql.length+1]);}const [lo,hi]=bounds.get(key);return token.start>lo&&token.start<hi;};
 const sources=[];
 for(let j=0;j<tokens.length;j++)if(['FROM','JOIN'].includes(keyword(tokens[j]))&&tokens[j].scope.every((part,n)=>scope[n]===part)&&inArm(tokens[j])){let next=j+1;do{const found=chain(tokens,next);if(!found.parts.length||tokens[found.next]?.value==='(')break;next=found.next;let alias;if(keyword(tokens[next])==='AS')next++;if(identifier(tokens[next])&&!reserved.has(keyword(tokens[next]))){alias=name(tokens[next]);next++;}if(!(found.parts.length===1&&ctes.has(found.parts[0])))sources.push({parts:found.parts,alias,depth:tokens[j].depth});if(tokens[next]?.value!==',')break;next++;}while(sources.length<8);}
 const previousKeyword=keyword(left[back]);
 return {start,end,prefix,qualifiers,sources:sources.slice(0,8),tablePosition:['FROM','JOIN'].includes(previousKeyword),previousKeyword,quoted:current?.kind==='id',depth};
}
const qualified=(parts,context)=>parts.length===1?[context.catalog,context.schema,...parts]:parts.length===2?[context.catalog,...parts]:parts.length===3?parts:null;
/** Fresh reads only; rejection removes the affected branch, never reuses a previous response. */
export async function catalogCompletions({sql,offset,context,api,signal}){
 const c=sqlCompletionContext(sql,offset);if(!c)return {items:[],context:null};const items=[],safe=async fn=>{signal?.throwIfAborted();try{const value=await fn();signal?.throwIfAborted();return value;}catch(e){signal?.throwIfAborted();return [];}};
 const add=(label,kind,detail,insertText=quote(label))=>{if(String(label).toLowerCase().startsWith(c.prefix.toLowerCase()))items.push({label:String(label),kind,detail,insertText});};
 const columns=async(parts,alias,qualifiedInsert=false)=>{if(!parts)return;for(const col of await safe(()=>api.completionColumns(...parts,signal)))add(col.name,'column',`${parts.join('.')} · ${col.type}`,qualifiedInsert?quote(alias)+'.'+quote(col.name):quote(col.name));};
 if(c.qualifiers.length){
  const catalogs=await safe(()=>api.listCatalogs({signal}));
  const q=c.qualifiers,source=!c.tablePosition&&c.sources.filter(s=>q.length===1?(s.alias===q[0]||!s.alias&&s.parts.at(-1)===q[0]):!s.alias&&qualified(s.parts,context)?.join('.')===qualified(q,context)?.join('.')).sort((a,b)=>b.depth-a.depth)[0];
  if(source)await columns(qualified(source.parts,context));
  else if(q.length===1&&catalogs.some(x=>x.name===q[0]||x.id===q[0]))for(const s of await safe(()=>api.listSchemas(q[0],signal)))add(s.name,'schema',t.schema);
  else if(q.length===1){const schemas=await safe(()=>api.listSchemas(context.catalog,signal));if(schemas.some(s=>s.name===q[0]))for(const x of await safe(()=>api.listTables(context.catalog,q[0],signal)))add(x.name,'table',t.table);else await columns(qualified(q,context));}
  else if(q.length===2){const schemas=!c.tablePosition&&!catalogs.some(x=>(x.name||x.id)===q[0])?await safe(()=>api.listSchemas(context.catalog,signal)):[];if(schemas.some(s=>s.name===q[0]))await columns([context.catalog,...q]);else for(const x of await safe(()=>api.listTables(q[0],q[1],signal)))add(x.name,'table',t.table);}
  else if(q.length===3)await columns(q);
 }else{
  const [catalogs,schemas,tables]=await Promise.all([
   safe(()=>api.listCatalogs({signal})),
   safe(()=>api.listSchemas(context.catalog,signal)),
   safe(()=>api.listTables(context.catalog,context.schema,signal)),
   ...(!c.tablePosition?c.sources.map(source=>columns(qualified(source.parts,context),source.alias||source.parts.at(-1),c.sources.length>1)):[]),
  ]);
  for(const x of catalogs)add(x.name||x.id,'catalog',t.catalog);
  for(const x of schemas)add(x.name,'schema',t.schema);
  for(const x of tables)add(x.name,'table',`${context.catalog}.${context.schema}`);
 }
 signal?.throwIfAborted();return {items:[...new Map(items.map(x=>[x.kind+':'+x.insertText,x])).values()],context:c};
}
