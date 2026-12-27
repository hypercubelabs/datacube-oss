import { Refusal, isValid } from '@datacube/contracts-ts';
import type { LogicalColumn, LogicalSchema } from '@datacube/contracts-ts';
import { findTableReferences, tokenize } from '@datacube/queries/sqlnames';

export interface VisualNode { id:string; type:string; name:string; position:{x:number;y:number}; config:Record<string,any> }
export interface VisualDocument { nodes:VisualNode[]; edges:Array<{id:string;source:string;target:string}> }
// DAT-281 (VDP-03/04): Join and Combine join and stack inputs; Code is a SELECT itself on the inputs (the SQL flame reference).
// unresolved: Code without columns detected yet (the Code's own Preview detects them); who depends on it refuses until then.
export interface VisualPlan { node:VisualNode; sql:string; schema:LogicalSchema; unresolved?:boolean; rawSql?:string }
// rawSql: Code SELECT without conversion to detected columns (Code's own Preview uses this to detect again).
export const invalidVisual = (field='document',message?:string):never => { throw new Refusal(400,'invalid_schema',[{field,reason:'invalid'}],message?{message}:undefined); };
/** Configuration accepts by type of operator and how many entries it receives (minimum to run, maximum in draft). */
export const visualKeys:Record<string,string[]>={source:['sample'],filter:['column','operator','value'],select:['columns'],rename:['from','to'],sort:['column','direction'],limit:['count'],aggregate:['groupBy','column','operation','as'],output:['destination'],join:['joinType','leftKeys','rightKeys','matchCase'],combine:['operation','strategy','byName','allowMissing'],sql:['sql','columns']};
const arity=(type:string):[number,number]=>type==='source'?[0,0]:type==='join'?[2,2]:type==='combine'?[2,8]:type==='sql'?[1,8]:[1,1];
const codeTypes=['integer','decimal','double','boolean','string','date','timestamp','binary'];
const duckType=(c:Pick<LogicalColumn,'type'|'precision'|'scale'>)=>c.type==='decimal'?`DECIMAL(${c.precision},${c.scale})`:({integer:'BIGINT',double:'DOUBLE',boolean:'BOOLEAN',string:'VARCHAR',date:'DATE',timestamp:'TIMESTAMPTZ',binary:'BLOB'} as Record<string,string>)[c.type]??invalidVisual('column');
const family=(t:string)=>['integer','decimal','double'].includes(t)?'number':t;
const sameType=(a:LogicalColumn,b:LogicalColumn)=>a.type===b.type&&(a.type!=='decimal'||a.precision===b.precision&&a.scale===b.scale);
/** Table name of a Code entry: the operator name in lowercases, with _ in place of the rest (Aggregate 2 -> aggregate_2). */
export const codeAlias=(name:string)=>{const v=name.trim().toLowerCase().replace(/[^a-z0-9_]+/g,'_').replace(/^_+|_+$/g,'').slice(0,64);return /^[a-z_][a-z0-9_]*$/.test(v)?v:'';};
/** Code SQL: a SELECT (or WITH) only, without ; in the middle, closed brackets, text and comment closed, and only entries as tables. */
export function codeBody(sql:string,aliases:string[]):string{
  const fail=(message:string)=>invalidVisual('code.sql',message);
  const text=sql.replace(/[\s;]+$/,'');if(!text.trim())fail('Enter a SELECT statement.');
  const tokens=tokenize(text);
  // Open text or comment would swallow what the platform puts after SELECT.
  const probe=tokenize(text+'\n) AS __vp_end');if(probe.length!==tokens.length+3||probe.at(-1)!.value!=='__vp_end')fail('Close every quote and comment in the SQL.');
  const first=tokens[0];if(!first||first.type!=='word'||!['SELECT','WITH'].includes(first.value.toUpperCase()))fail('The Code operator takes one SELECT statement.');
  let depth=0;for(const t of tokens){if(t.type!=='p')continue;if(t.value===';')fail('The Code operator takes one SELECT statement.');if(t.value==='(')depth++;if(t.value===')'&&--depth<0)fail('Close every parenthesis in the SQL.');}
  if(depth!==0)fail('Close every parenthesis in the SQL.');
  for(const r of findTableReferences(text))if(r.parts.length!==1||!aliases.includes(r.parts[0]!))fail(`The Code operator can only read its inputs: ${aliases.join(', ')||'none'}. ${r.parts.join('.')} is not one of them.`);
  return text;
}
const ident=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v);
const table=(v:unknown):v is string=>typeof v==='string'&&/^[a-z0-9][a-z0-9_]{0,62}\.[a-z0-9][a-z0-9_]{0,62}\.[a-z0-9][a-z0-9_]{0,62}$/.test(v);
export const quoteVisual=(v:string)=>'"'+v.replaceAll('"','""')+'"';
const literal=(v:string|number|boolean)=>typeof v==='string'?"'"+v.replaceAll("'","''")+"'":String(v);
export const sampleSchema:LogicalSchema={schemaVersion:'v1',columns:[{name:'id',type:'integer',nullable:false},{name:'region',type:'string',nullable:false},{name:'category',type:'string',nullable:false},{name:'amount',type:'integer',nullable:false},{name:'active',type:'boolean',nullable:false}]};
export const sampleSql='SELECT * FROM (VALUES '+Array.from({length:12},(_,i)=>`(${i+1},'${['North','South','East'][i%3]}','${['A','B'][i%2]}',${(i+1)*10},${i%2===0})`).join(',')+') AS example(id,region,category,amount,active)';
/** Columns that Code Preview detected: name, logical type and precision/decimal scale. */
function codeColumns(v:unknown):boolean{
  return Array.isArray(v)&&v.length>=1&&v.length<=64&&new Set(v.map(x=>x?.name)).size===v.length&&v.every(x=>!!x&&typeof x==='object'&&ident(x.name)&&codeTypes.includes(x.type)&&Object.keys(x).every(k=>['name','type','precision','scale','timezone'].includes(k))&&(x.type!=='decimal'||Number.isInteger(x.precision)&&Number.isInteger(x.scale)&&x.precision>=1&&x.precision<=38&&x.scale>=0&&x.scale<=x.precision));
}
/** Operator that has not yet chosen table or column: can be saved in draft, does not rotate (DAT-344). */
export function unfinishedVisual(n:VisualNode):boolean{
  const c=n.config;
  switch(n.type){
    case 'source':return c.sample==='';
    case 'filter':case 'sort':return c.column==='';
    case 'select':return Array.isArray(c.columns)&&!c.columns.length;
    case 'rename':return c.from===''||c.to==='';
    case 'aggregate':return c.column===''||c.as==='';
    case 'join':return Array.isArray(c.leftKeys)&&!c.leftKeys.length||Array.isArray(c.rightKeys)&&!c.rightKeys.length;
    default:return false;
  }
}
/** Refuses with the name of the missing operator. */
export function requireFinished(doc:VisualDocument):void{
  const n=doc.nodes.find(unfinishedVisual);
  if(n)invalidVisual(n.type==='source'?'source':'operator',n.type==='source'?`Choose a table for ${n.name}.`:`Choose the columns of ${n.name}.`);
}
export function validateVisual(value:unknown,complete=false):VisualDocument {
  if(!isValid('VisualPrepDocument',value))invalidVisual();
  // In the draft, table or column not yet chosen is empty; rotate requires all.
  const named=(v:unknown)=>ident(v)||!complete&&v==='';
  const doc=structuredClone(value as VisualDocument), ids=new Set<string>(), incoming=new Map<string,number>();
  if(complete)requireFinished(doc);
  for(const n of doc.nodes){
    if(ids.has(n.id)||['__proto__','constructor','prototype'].includes(n.id))invalidVisual();ids.add(n.id);
    const c=n.config, keys=visualKeys;
    if(!keys[n.type]||Object.keys(c).some(k=>!keys[n.type]!.includes(k)))invalidVisual();
    const cols=(v:unknown)=>Array.isArray(v)&&v.length<=64&&v.every(ident)&&new Set(v).size===v.length;
    if(n.type==='source'&&c.sample!=='local-sample'&&!table(c.sample)&&(complete||c.sample!==''))invalidVisual('source');
    if(n.type==='filter'&&(!named(c.column)||!['equals','notEquals','gt','lt','contains'].includes(c.operator)||!['string','boolean','number'].includes(typeof c.value)||typeof c.value==='number'&&!Number.isFinite(c.value)||['gt','lt'].includes(c.operator)&&typeof c.value!=='number'))invalidVisual('filter');
    if(n.type==='select'&&(!cols(c.columns)||complete&&!c.columns.length))invalidVisual('select');
    if(n.type==='rename'&&(!named(c.from)||!named(c.to)||c.from===c.to&&c.from!==''))invalidVisual('rename');
    if(n.type==='sort'&&(!named(c.column)||!['asc','desc'].includes(c.direction)))invalidVisual('sort');
    if(n.type==='limit'&&(!Number.isInteger(c.count)||c.count<0||c.count>10000))invalidVisual('limit');
    if(n.type==='aggregate'&&(!cols(c.groupBy)||!named(c.column)||!named(c.as)||c.groupBy.includes(c.as)||!['sum','count','average'].includes(c.operation)))invalidVisual('aggregate');
    if(n.type==='output'&&!table(c.destination))invalidVisual('destination');
    if(n.type==='join'&&(!['inner','left','right','full'].includes(c.joinType)||!cols(c.leftKeys)||!cols(c.rightKeys)||complete&&!c.leftKeys.length||c.leftKeys.length>16||c.leftKeys.length!==c.rightKeys.length||c.matchCase!==undefined&&typeof c.matchCase!=='boolean'))invalidVisual('join');
    if(n.type==='combine'&&(!['union','intersect','except'].includes(c.operation)||!['distinct','all'].includes(c.strategy)||typeof c.byName!=='boolean'||typeof c.allowMissing!=='boolean'||c.operation!=='union'&&(c.byName||c.allowMissing)||c.allowMissing&&!c.byName))invalidVisual('combine');
    if(n.type==='sql'&&(typeof c.sql!=='string'||!c.sql.trim()||c.sql.length>8000||c.columns!==undefined&&!codeColumns(c.columns)))invalidVisual('code');
  }
  const edges=new Set();for(const e of doc.edges){if(edges.has(e.id)||!ids.has(e.source)||!ids.has(e.target)||e.source===e.target)invalidVisual();edges.add(e.id);incoming.set(e.target,(incoming.get(e.target)??0)+1);}
  for(const n of doc.nodes)if((incoming.get(n.id)??0)>arity(n.type)[1])invalidVisual('inputs');
  if(complete&&(!doc.nodes.length||doc.nodes.some(n=>(incoming.get(n.id)??0)<arity(n.type)[0])))invalidVisual('inputs');
  const seen=new Set<string>(),active=new Set<string>();function visit(id:string){if(active.has(id))invalidVisual('cycle');if(seen.has(id))return;active.add(id);for(const e of doc.edges.filter(e=>e.target===id))visit(e.source);active.delete(id);seen.add(id);}for(const n of doc.nodes)visit(n.id);
  return doc;
}
/** Targets: only these operators (and what comes before them); no targets, all. */
export function compileVisual(doc:VisualDocument,sources:Map<string,{sql:string;schema:LogicalSchema}>,targets?:string[]):VisualPlan[]{
  validateVisual(doc,true);const memo=new Map<string,VisualPlan>();
  function run(id:string):VisualPlan{const old=memo.get(id);if(old)return old;const n=doc.nodes.find(n=>n.id===id)!,c=n.config,parents=doc.edges.filter(e=>e.target===id).map(e=>run(e.source)),input=parents[0]??null;
    // Code without columns detected: only it can be previewed itself; those who read it need Preview before.
    if(n.type!=='sql'&&parents.some(p=>p.unresolved))invalidVisual('code.columns','Preview the Code operator to detect its output columns before using its result.');
    let sql='',columns=structuredClone(input?.schema.columns??[]),unresolved=false,rawSql:string|undefined;const from=input?`(${input.sql}) AS input`:'';
    const col=(name:string)=>{const v=columns.find(c=>c.name===name);if(!v)return invalidVisual('column');return v;};
    if(n.type==='source'){const source=sources.get(n.id);if(!source)return invalidVisual('source');sql=source.sql;columns=structuredClone(source.schema.columns);}
    else if(n.type==='select'){c.columns.forEach(col);columns=c.columns.map((v:string)=>col(v));sql=`SELECT ${c.columns.map(quoteVisual).join(',')} FROM ${from}`;}
    else if(n.type==='rename'){col(c.from);if(columns.some(v=>v.name===c.to))invalidVisual('rename');sql=`SELECT ${columns.map(v=>quoteVisual(v.name)+(v.name===c.from?` AS ${quoteVisual(c.to)}`:'')).join(',')} FROM ${from}`;columns=columns.map(v=>v.name===c.from?{...v,name:c.to}:v);}
    else if(n.type==='filter'){const v=col(c.column),q=quoteVisual(c.column);if(['gt','lt'].includes(c.operator)&&!['integer','decimal','double'].includes(v.type))invalidVisual('filter');const op:Record<string,string>={equals:'=',notEquals:'<>',gt:'>',lt:'<'};sql=`SELECT * FROM ${from} WHERE `+(c.operator==='contains'?`contains(lower(CAST(${q} AS VARCHAR)),lower(${literal(String(c.value))}))`:`${q} ${op[c.operator]} ${literal(c.value)}`);}
    else if(n.type==='sort'){col(c.column);sql=`SELECT * FROM ${from} ORDER BY ${quoteVisual(c.column)} ${c.direction==='asc'?'ASC':'DESC'} NULLS LAST`;}
    else if(n.type==='limit')sql=`SELECT * FROM ${from} LIMIT ${c.count}`;
    else if(n.type==='aggregate'){const v=col(c.column),groups:LogicalColumn[]=c.groupBy.map(col);if(c.operation!=='count'&&!['integer','decimal','double'].includes(v.type))invalidVisual('aggregate');const result:LogicalColumn=c.operation==='count'?{name:c.as,type:'integer',nullable:false}:c.operation==='average'?{name:c.as,type:'double',nullable:true}:{...v,name:c.as,nullable:true,...(v.type==='decimal'?{precision:18}:{})};columns=[...groups,result];const expr=c.operation==='count'?'count(*)':`${c.operation==='average'?'avg':'sum'}(${quoteVisual(c.column)})`;sql=`SELECT ${groups.map(v=>quoteVisual(v.name)+',').join('')}${expr} AS ${quoteVisual(c.as)} FROM ${from}`+(groups.length?` GROUP BY ${groups.map(v=>quoteVisual(v.name)).join(',')}`:'');}
    else if(n.type==='join'){
      const [l,r]=parents as [VisualPlan,VisualPlan],pick=(p:VisualPlan,name:string)=>p.schema.columns.find(v=>v.name===name)??invalidVisual('join',`Column ${name} is not in the input.`);
      const pairs=(c.leftKeys as string[]).map((k,x)=>[pick(l,k),pick(r,c.rightKeys[x])] as const);
      for(const [a,b] of pairs)if(family(a.type)!==family(b.type))invalidVisual('join',`Join keys ${a.name} and ${b.name} have different types.`);
      const leftNull=['right','full'].includes(c.joinType),rightNull=['left','full'].includes(c.joinType),names=new Set(l.schema.columns.map(v=>v.name));
      // As in the reference: Repeated name of the right table wins the right_ prefix.
      const right=r.schema.columns.map(v=>{const name=names.has(v.name)?'right_'+v.name:v.name;if(names.has(name)||!ident(name))invalidVisual('join',`Rename column ${v.name} before the join.`);names.add(name);return {from:v.name,column:{...v,name,nullable:v.nullable||rightNull}};});
      columns=[...l.schema.columns.map(v=>({...v,nullable:v.nullable||leftNull})),...right.map(v=>v.column)];
      const on=pairs.map(([a,b])=>c.matchCase!==true&&a.type==='string'?`lower(trim(l.${quoteVisual(a.name)})) = lower(trim(r.${quoteVisual(b.name)}))`:`l.${quoteVisual(a.name)} = r.${quoteVisual(b.name)}`).join(' AND ');
      sql=`SELECT ${[...l.schema.columns.map(v=>`l.${quoteVisual(v.name)} AS ${quoteVisual(v.name)}`),...right.map(v=>`r.${quoteVisual(v.from)} AS ${quoteVisual(v.column.name)}`)].join(',')} FROM (${l.sql}) AS l ${({inner:'INNER JOIN',left:'LEFT JOIN',right:'RIGHT JOIN',full:'FULL OUTER JOIN'} as Record<string,string>)[c.joinType]} (${r.sql}) AS r ON ${on}`;
    }
    else if(n.type==='combine'){
      const op=({union:'UNION',intersect:'INTERSECT',except:'EXCEPT'} as Record<string,string>)[c.operation]+(c.strategy==='all'?' ALL':'');let parts:string[];
      if(!c.byName){
        // By position: same number of columns and same type in each position; names come from the first entry.
        const first=parents[0]!.schema.columns;
        for(const p of parents){if(p.schema.columns.length!==first.length)invalidVisual('combine','Every input must have the same number of columns.');p.schema.columns.forEach((v,x)=>{if(!sameType(v,first[x]!))invalidVisual('combine',`Column ${x+1} has different types in the inputs.`);});}
        columns=first.map((v,x)=>({...v,nullable:parents.some(p=>p.schema.columns[x]!.nullable)}));
        parts=parents.map((p,k)=>`SELECT ${p.schema.columns.map((v,x)=>`${quoteVisual(v.name)} AS ${quoteVisual(columns[x]!.name)}`).join(',')} FROM (${p.sql}) AS in_${k}`);
      }else{
        // By name (Union by name): missing column in an entry turns NULL only with Allow missing columns.
        const all=new Map<string,LogicalColumn>();
        for(const p of parents)for(const v of p.schema.columns){const seen=all.get(v.name);if(seen&&!sameType(seen,v))invalidVisual('combine',`Column ${v.name} has different types in the inputs.`);if(!seen)all.set(v.name,v);}
        const missing=(name:string)=>parents.some(p=>!p.schema.columns.some(v=>v.name===name));
        if(!c.allowMissing&&[...all.keys()].some(missing))invalidVisual('combine','Every input must have the same columns. Turn on Allow missing columns to fill the others with nulls.');
        columns=[...all.values()].map(v=>({...v,nullable:missing(v.name)||parents.some(p=>p.schema.columns.find(x=>x.name===v.name)?.nullable)}));
        parts=parents.map((p,k)=>`SELECT ${columns.map(v=>p.schema.columns.some(x=>x.name===v.name)?quoteVisual(v.name):`CAST(NULL AS ${duckType(v)}) AS ${quoteVisual(v.name)}`).join(',')} FROM (${p.sql}) AS in_${k}`);
      }
      sql=`SELECT * FROM (${parts.join(` ${op} `)}) AS combined`;
    }
    else if(n.type==='sql'){
      const aliases=parents.map(p=>codeAlias(p.node.name));
      if(aliases.some(a=>!a)||new Set(aliases).size!==aliases.length)invalidVisual('code.inputs','Give each input of the Code operator a different name that starts with a letter.');
      const body=codeBody(c.sql,aliases),ctes=parents.map((p,k)=>`${quoteVisual(aliases[k]!)} AS (${p.sql})`).join(', ');
      // Columns detected in Preview: the result is converted to them (name that is missing or type that does not convert execution failure).
      rawSql=`WITH ${ctes} SELECT * FROM (${body}\n) AS code`;
      if(Array.isArray(c.columns)){columns=c.columns.map((v:any)=>({name:v.name,type:v.type,nullable:true,...(v.type==='decimal'?{precision:v.precision,scale:v.scale}:{}),...(v.type==='timestamp'?{timezone:v.timezone??'UTC'}:{})}));sql=`WITH ${ctes} SELECT ${columns.map(v=>`CAST(${quoteVisual(v.name)} AS ${duckType(v)}) AS ${quoteVisual(v.name)}`).join(',')} FROM (${body}\n) AS code`;}
      else{columns=[];unresolved=true;sql=rawSql;}
    }
    else sql=`SELECT * FROM ${from}`;
    const result:VisualPlan={node:n,sql,schema:{schemaVersion:'v1',columns},...(unresolved?{unresolved}:{}),...(rawSql?{rawSql}:{})};memo.set(id,result);return result;
  }
  return (targets??doc.nodes.map(n=>n.id)).filter(id=>doc.nodes.some(n=>n.id===id)).map(run);
}
