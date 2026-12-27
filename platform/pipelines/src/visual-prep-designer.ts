// DAT-281 (VDP-01): Import file › As visual data prep with .designer.ipynb recorded by the reference product itself (Data Flows Designer).
// The file is a Jupiter 4 notebook; each operator is a code cell that starts with a YAML header between "" (id, template, name, position,
// config and input) followed by the Python code generated. The generated code is the reference of each template: here each
// operator turns the equivalent operator of Datacube (Source, Filter, Sort, Aggregate, Join, Select, Output) when the configuration fits
// into it without changing the result, and the Code operator (a SELECT of DuckDB on the inputs) when the configuration is SQL expression.
// Spark SQL expressions pass to DuckDB only in form (crash double quotes, double quote text turns text); what DuckDB
// doesn't know appears in Preview. What Datacube doesn't have (Python, graphics, IA functions, file as source, parameters)
// is refused with 422, with the list of operators and the reason; it is never imported by half or exchanged for anything else.
import {Refusal} from '@datacube/contracts-ts';
import {createHash} from 'node:crypto';
import type {LogicalColumn,LogicalSchema} from '@datacube/contracts-ts';
import {codeAlias,codeBody,quoteVisual,sampleSql} from './visual-prep-model.ts';
import type {VisualDocument,VisualNode} from './visual-prep-model.ts';
import {parseDesignerYaml,DesignerYamlError,formatDesignerYaml} from './designer-yaml.ts';

interface Input { node:string; input_port:string; output_port:string }
interface Operator { id:string; template:string; version:string; name:string; position:{x:number;y:number}; config:Record<string,any>; input:Input[]; code:string }
/** The Datacube node produced for an exit port of a reference operator, with the entries in the order of edges. */
interface Produced { node:VisualNode; parents:VisualNode[] }
const HEADER=/^\s*"""\r?\n([\s\S]*?)\r?\n"""/;
const IDENT=/^[A-Za-z_][A-Za-z0-9_]*$/;
// Column name that Datacube operators accept (up to 64 characters).
const DC_IDENT=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v);
const TABLE_PART=/^[a-z0-9][a-z0-9_]{0,62}$/;
const MAX_NODES=40,MAX_EDGES=64,MAX_SQL=8000;

const unsupported=(message:string):never=>{throw new Refusal(422,'capability_unsupported',[{field:'content',reason:'unsupported'}],{message:message.slice(0,2000)});};
const text=(v:unknown)=>typeof v==='string'?v:'';
const plainObject=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const sourceOf=(cell:any)=>Array.isArray(cell?.source)?cell.source.filter((s:unknown)=>typeof s==='string').join(''):typeof cell?.source==='string'?cell.source:'';

/** Notebook recorded by the reference Designer: some code cell with operator header (or the empty Designer notebook). */
export function isDatabricksDesigner(nb:any):boolean{
 const cells=Array.isArray(nb?.cells)?nb.cells:[];
 if(cells.some((c:any)=>c?.cell_type==='code'&&HEADER.test(sourceOf(c))&&/^template:/m.test(HEADER.exec(sourceOf(c))![1]!)))return true;
 return plainObject(nb?.metadata?.['application/vnd.databricks.v1+notebook'])&&cells.every((c:any)=>!sourceOf(c).trim());
}

// -------- Spark SQL -> DuckDB (form) ----------
const SPARK_ESCAPES:Record<string,string>={'0':'\0','b':'\b','n':'\n','r':'\r','t':'\t','Z':'\x1a','\\':'\\',"'":"'",'"':'"','%':'\\%','_':'\\_'};
/** Converts the form of an expression or query from Spark SQL to DuckDB: `x` -> "x", 'a\'b' or "a" -> 'a'b', and the names in
 * qualifiers (left, right) before a point are in quotes. It also returns the parameters :name, which Datacube does not have. */
export function sparkSql(sql:string,qualifiers:string[]=[]):{sql:string;parameters:string[]}{
 let out='',k=0;const parameters:string[]=[];
 while(k<sql.length){
  const c=sql[k]!;
  if(c==='-'&&sql[k+1]==='-'){const end=sql.indexOf('\n',k);const stop=end<0?sql.length:end;out+=sql.slice(k,stop);k=stop;continue;}
  if(c==='/'&&sql[k+1]==='*'){const end=sql.indexOf('*/',k+2);const stop=end<0?sql.length:end+2;out+=sql.slice(k,stop);k=stop;continue;}
  if(c==="'"||c==='"'){
   // Spark text: inverted bar escapes; two pasted texts ('a''b') are a single text ("ab"), as in Spark.
   let value='',j=k;
   while(j<sql.length&&(sql[j]==="'"||sql[j]==='"')){
    const q=sql[j]!;j++;
    while(j<sql.length&&sql[j]!==q){
     if(sql[j]==='\\'&&j+1<sql.length){const e=sql[j+1]!;
      if(e==='u'&&/^[0-9A-Fa-f]{4}$/.test(sql.slice(j+2,j+6))){value+=String.fromCharCode(parseInt(sql.slice(j+2,j+6),16));j+=6;continue;}
      if(/[0-7]/.test(e)&&/^[0-7]{3}$/.test(sql.slice(j+1,j+4))){value+=String.fromCharCode(parseInt(sql.slice(j+1,j+4),8));j+=4;continue;}
      value+=SPARK_ESCAPES[e]??e;j+=2;continue;}
     value+=sql[j];j++;
    }
    if(j>=sql.length)return {sql:out+sql.slice(k),parameters};
    j++;
   }
   out+="'"+value.replaceAll("'","''")+"'";k=j;continue;
  }
  if(c==='`'){
   let value='',j=k+1;
   while(j<sql.length){if(sql[j]==='`'){if(sql[j+1]==='`'){value+='`';j+=2;continue;}break;}value+=sql[j];j++;}
   if(j>=sql.length)return {sql:out+sql.slice(k),parameters};
   out+=quoteVisual(value);k=j+1;continue;
  }
  if(c===':'&&sql[k-1]!==':'&&sql[k+1]!==':'&&/[A-Za-z_]/.test(sql[k+1]??'')){const m=/^[A-Za-z_]\w*/.exec(sql.slice(k+1))!;parameters.push(m[0]);out+=c+m[0];k+=1+m[0].length;continue;}
  if(/[A-Za-z_]/.test(c)&&!/[A-Za-z0-9_$]/.test(sql[k-1]??'')){
   const m=/^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(k))!,word=m[0];
   out+=qualifiers.includes(word.toLowerCase())&&/^\s*\./.test(sql.slice(k+word.length))?quoteVisual(word.toLowerCase()):word;k+=word.length;continue;
  }
  out+=c;k++;
 }
 return {sql:out,parameters};
}

/** Reference column name in an expression of DuckDB: simple name in quotation marks; the rest passes through form conversion. */
function column(name:string):string{
 const v=name.trim();
 if(IDENT.test(v))return quoteVisual(v);
 if(/^`(?:[^`]|``)+`$/.test(v))return quoteVisual(v.slice(1,-1).replaceAll('``','`'));
 return sparkSql(v).sql;
}
/** catalog.schema.table of Datacube Catalog (with optional crash) in tiny like Datacube Catalog guard; null if not fit in Datacube. */
function tableName(parts:string[]):string|null{
 const clean=parts.map(p=>p.trim().replace(/^`(.*)`$/,'$1').replaceAll('``','`').toLowerCase());
 return clean.length===3&&clean.every(p=>TABLE_PART.test(p))?clean.join('.'):null;
}
function splitName(name:string):string[]{
 const parts:string[]=[];let cur='',quoted=false;
 for(const ch of name){if(ch==='`'){quoted=!quoted;cur+=ch;continue;}if(ch==='.'&&!quoted){parts.push(cur);cur='';continue;}cur+=ch;}
 parts.push(cur);return parts;
}
const SPARK_TYPES:Record<string,string>={int:'INTEGER',integer:'INTEGER',bigint:'BIGINT',long:'BIGINT',smallint:'SMALLINT',short:'SMALLINT',tinyint:'TINYINT',byte:'TINYINT',double:'DOUBLE',float:'FLOAT',real:'FLOAT',string:'VARCHAR',varchar:'VARCHAR',boolean:'BOOLEAN',bool:'BOOLEAN',date:'DATE',timestamp:'TIMESTAMPTZ',timestamp_ltz:'TIMESTAMPTZ',timestamp_ntz:'TIMESTAMP',binary:'BLOB'};
function duckType(spark:unknown):string|null{
 const t=text(spark).trim().toLowerCase();
 const d=/^decimal\s*\(\s*(\d{1,2})\s*,\s*(\d{1,2})\s*\)$/.exec(t);if(d&&Number(d[1])>=1&&Number(d[1])<=38&&Number(d[2])<=Number(d[1]))return `DECIMAL(${d[1]},${d[2]})`;
 if(t==='decimal')return 'DECIMAL(10,0)';
 return SPARK_TYPES[t]??null;
}
/** Spark Date Pattern (yyyy-MM-dd HH:mm:ss) for DuckDB strptime; null when there are letters that do not convert exact. */
function dateFormat(pattern:string):string|null{
 const map:Record<string,string>={yyyy:'%Y',MM:'%m',dd:'%d',HH:'%H',mm:'%M',ss:'%S'};let out='',k=0;
 while(k<pattern.length){const tok=Object.keys(map).find(t=>pattern.startsWith(t,k));if(tok){out+=map[tok];k+=tok.length;continue;}const c=pattern[k]!;if(/[A-Za-z']/.test(c))return null;out+=c==='%'?'%%':c;k++;}
 return out;
}
const literal=(v:unknown)=>"'"+String(v??'').replaceAll("'","''")+"'";

export function readDatabricksDesigner(nb:any,fileName:string):{name:string;document:VisualDocument}{
 const meta=plainObject(nb?.metadata?.['application/vnd.databricks.v1+notebook'])?nb.metadata['application/vnd.databricks.v1+notebook']:{};
 const name=(text(meta.notebookName).replace(/\.designer\.ipynb$/i,'').trim()||fileName.replace(/\.designer\.ipynb$/i,'').trim()).slice(0,128);
 // 1. Operators: one code cell per operator; code cell with other content is not Designer.
 const ops:Operator[]=[];
 (nb.cells as any[]).forEach((cell,index)=>{
  const src=sourceOf(cell);if(cell?.cell_type!=='code'||!src.trim())return;
  const head=HEADER.exec(src);if(!head)unsupported(`Cell ${index+1} of this file is not a visual data prep operator.`);
  let y:any;try{y=parseDesignerYaml(head![1]!);}catch(e){if(e instanceof DesignerYamlError)unsupported(`Cell ${index+1}: the operator description cannot be read (line ${e.line}: ${e.message})`);throw e;}
  if(!plainObject(y)||!text(y.id)||!text(y.template))unsupported(`Cell ${index+1}: the operator description has no id or template.`);
  const input=y.input==null?[]:y.input;
  if(!Array.isArray(input)||input.some((v:any)=>!plainObject(v)||!text(v.node)||!text(v.output_port)))unsupported(`Operator ${text(y.name)||y.id}: its inputs cannot be read.`);
  const pos=plainObject(y.position)?y.position:{};
  ops.push({id:y.id,template:y.template,version:text(y.templateVersion)||String(y.templateVersion??''),name:(text(y.name)||y.id).trim().slice(0,128)||y.id,position:{x:Number.isFinite(pos.x)?pos.x:0,y:Number.isFinite(pos.y)?pos.y:0},config:plainObject(y.config)?y.config:{},input:input.map((v:any)=>({node:v.node,input_port:text(v.input_port)||'data',output_port:v.output_port})),code:src.slice(head![0].length)});
 });
 const byId=new Map<string,Operator>();
 for(const o of ops){if(byId.has(o.id))unsupported(`Two operators have the id ${o.id}.`);byId.set(o.id,o);}
 for(const o of ops)for(const i of o.input)if(!byId.has(i.node))unsupported(`Operator ${o.name} reads ${i.node}, which is not in the file.`);
 // 2. Order: who comes first; cycle is refused.
 const order:Operator[]=[],state=new Map<string,number>();
 const visit=(o:Operator)=>{const s=state.get(o.id);if(s===2)return;if(s===1)unsupported('The operators of this file form a cycle.');state.set(o.id,1);for(const i of o.input)visit(byId.get(i.node)!);state.set(o.id,2);order.push(o);};
 ops.forEach(visit);
 const used=new Map<string,Set<string>>();for(const o of ops)for(const i of o.input){if(!used.has(i.node))used.set(i.node,new Set());used.get(i.node)!.add(i.output_port);}
 // 3. Names and ids of Datacube: the operator name stays; only changes when his nickname in Code would be empty or repeated.
 const aliases=new Set<string>(),ids=new Set<string>();
 const nodeName=(wanted:string)=>{let n=wanted.trim().slice(0,128)||'Operator';if(!codeAlias(n))n=('Operator '+n).slice(0,128);let candidate=n;for(let k=2;aliases.has(codeAlias(candidate))||!codeAlias(candidate);k++)candidate=`${n.slice(0,120)} ${k}`;aliases.add(codeAlias(candidate));return candidate;};
 const nodeId=(wanted:string)=>{let n=wanted.replace(/[^A-Za-z0-9_-]+/g,'_').replace(/^[^A-Za-z0-9]+/,'').slice(0,120)||'op';let candidate=n;for(let k=2;ids.has(candidate);k++)candidate=`${n}-${k}`;ids.add(candidate);return candidate;};
 const minX=Math.min(0,...ops.map(o=>o.position.x)),minY=Math.min(0,...ops.map(o=>o.position.y));
 const place=(o:Operator,dy=0)=>({x:Math.min(100000,Math.max(0,Math.round(o.position.x-minX+40))),y:Math.min(100000,Math.max(0,Math.round(o.position.y-minY+40+dy)))});
 const problems:string[]=[],produced=new Map<string,Produced>();
 const problem=(o:Operator,message:string)=>{problems.push(`${o.name} (${o.template}): ${message}`);};
 const make=(o:Operator,type:string,config:Record<string,unknown>,parents:VisualNode[],suffix='',dy=0):Produced=>({node:{id:nodeId(o.id+suffix),type,name:nodeName(o.name+(suffix?` ${suffix.replace(/^-/,'')}`:'')),position:place(o,dy),config},parents});
 const ref=(n:VisualNode)=>quoteVisual(codeAlias(n.name));
 /** Code Node: SELECT has to read only the entries (the same server rule in Preview and Run all). */
 const code=(o:Operator,sql:string,parents:VisualNode[],suffix='',dy=0):Produced|null=>{
  if(sql.length>MAX_SQL){problem(o,`the generated SQL is longer than ${MAX_SQL} characters.`);return null;}
  try{codeBody(sql,parents.map(p=>codeAlias(p.name)));}catch(e){if(e instanceof Refusal){problem(o,(e.extras?.message as string|undefined)??'its SQL cannot be read.');return null;}throw e;}
  return make(o,'sql',{sql},parents,suffix,dy);
 };
 const inputsOf=(o:Operator,port:string)=>o.input.filter(i=>i.input_port===port);
 /** Single entry of an operator (date port): the Datacube node producing the requested port. */
 const parentOf=(o:Operator,port='data'):VisualNode|null=>{
  const list=inputsOf(o,port);if(list.length!==1){problem(o,`it needs exactly one ${port} input.`);return null;}
  const p=produced.get(`${list[0]!.node}\u0000${list[0]!.output_port}`);return p?p.node:null;
 };
 const convert=(o:Operator,expr:string,qualifiers:string[]=[]):string|null=>{const r=sparkSql(expr,qualifiers);if(r.parameters.length){problem(o,`it uses the parameter :${r.parameters[0]}; Datacube visual data preps have no parameters.`);return null;}return r.sql;};

 // Operator who did not enter (refused, or because the one before did not enter): those who read from it do not generate any other reason.
 const skipped=new Set<string>();
 for(const o of order){
  if(o.input.some(i=>skipped.has(i.node))){skipped.add(o.id);continue;}
  const before=produced.size;
  translate(o);
  if(produced.size===before)skipped.add(o.id);
 }
 function translate(o:Operator){
  const ports=used.get(o.id)??new Set<string>();
  const out=(port:string,p:Produced|null)=>{if(p)produced.set(`${o.id}\u0000${port}`,p);};
  const c=o.config;
  switch(o.template){
   case 'source':{
    if(plainObject(c.file_source)){problem(o,`it reads the file ${text(c.file_source.path)||'(no path)'}. In Datacube a Source reads a catalog table: load the file with Import file › As source and use that table.`);break;}
    const table=plainObject(c.table_source)?text(c.table_source.tableName):'';
    if(!table){problem(o,'it has no table.');break;}
    const name=tableName(splitName(table));
    if(!name){problem(o,`the table ${table} is not a catalog.schema.table name that Datacube can read.`);break;}
    out('data',make(o,'source',{sample:name},[]));break;
   }
   case 'output':{
    const type=text(c.output_type)||'table',mode=text(c.write_mode)||'overwrite';
    if(type!=='table'){problem(o,`it writes a ${type}; Datacube writes the output to a table.`);break;}
    if(mode!=='overwrite'){problem(o,`its write mode is ${mode}; Datacube replaces the table on each run (Overwrite).`);break;}
    const name=tableName([text(c.catalog),text(c.schema),text(c.table_name)]);
    if(!name){problem(o,'its catalog, schema and table name are not a table name that Datacube can write.');break;}
    const parent=parentOf(o);if(!parent)break;
    produced.set(`${o.id}\u0000`,make(o,'output',{destination:name},[parent]));break;
   }
   case 'sql':{
    const query=text(c.query).trim();if(!query){problem(o,'it has no query.');break;}
    // R4D (VDP): Export records Datacube's Source example as an uninputed SQL with the same lines; it returns as the Source example.
    if(!o.input.length&&sparkSql(query).sql===sampleSql){out('result',make(o,'source',{sample:'local-sample'},[]));break;}
    if(!o.input.length){problem(o,'its query reads tables directly. In Datacube the Code operator reads only its inputs: add a Source for each table and connect it.');break;}
    const parents=o.input.map(i=>produced.get(`${i.node}\u0000${i.output_port}`)?.node??null);if(parents.some(p=>!p))break;
    const converted=convert(o,query);if(converted===null)break;
    // The query reads each entry by df_name that the reference gave (the name of the origin operator); when different from the nickname
    // of Datacube, a CTE with df_name points to the entry.
    const wraps:string[]=[];
    o.input.forEach((i,k)=>{
     const m=new RegExp(`"node": ${JSON.stringify(i.node).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')},\\s*"output_port": ${JSON.stringify(i.output_port).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')},\\s*"name": "(?:[^"\\\\]|\\\\.)*",\\s*"df_name": "((?:[^"\\\\]|\\\\.)*)"`).exec(o.code);
     const source=byId.get(i.node)!,df=m?JSON.parse(`"${m[1]}"`) as string:IDENT.test(source.name)?source.name:codeAlias(source.name);
     if(df.toLowerCase()!==codeAlias(parents[k]!.name))wraps.push(`${quoteVisual(df)} AS (SELECT * FROM ${ref(parents[k]!)})`);
    });
    let sql=converted;
    if(wraps.length){const w=/^\s*WITH\s+(RECURSIVE\s+)?/i.exec(sql);sql=w?`WITH ${w[1]??''}${wraps.join(', ')}, ${sql.slice(w[0].length)}`:`WITH ${wraps.join(', ')} ${sql}`;}
    out('result',code(o,sql,parents as VisualNode[]));break;
   }
   case 'filter':{
    const parent=parentOf(o);if(!parent)break;
    const condition=text(c.condition).trim(),cond=condition?convert(o,condition):'';if(cond===null)break;
    for(const port of ports.size?[...ports]:['filtered_data']){
     if(port==='filtered_data'){
      // Simple filter (column, =, <>, >, <, value) turns the Datacube Filter; the rest is Code with the same reference rule (no pass).
      const m=/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(=|!=|<>|>|<)\s*('(?:[^'\\]|'')*'|-?\d+(?:\.\d+)?|true|false)\s*$/i.exec(condition);
      if(m&&DC_IDENT(m[1])&&!/\\/.test(m[3]!)&&(!['>','<'].includes(m[2]!)||/^-?\d/.test(m[3]!))){const raw=m[3]!,value=raw.startsWith("'")?raw.slice(1,-1).replaceAll("''","'"):/^(true|false)$/i.test(raw)?raw.toLowerCase()==='true':Number(raw);
       out(port,make(o,'filter',{column:m[1],operator:({'=':'equals','!=':'notEquals','<>':'notEquals','>':'gt','<':'lt'} as Record<string,string>)[m[2]!],value},[parent]));continue;}
      out(port,code(o,cond?`SELECT * FROM ${ref(parent)} WHERE COALESCE((${cond}), FALSE)`:`SELECT * FROM ${ref(parent)}`,[parent]));
     }else if(port==='excluded_data')out(port,code(o,cond?`SELECT * FROM ${ref(parent)} WHERE NOT COALESCE((${cond}), FALSE)`:`SELECT * FROM ${ref(parent)} WHERE FALSE`,[parent],'-excluded',120));
     else problem(o,`its output ${port} is not supported.`);
    }
    break;
   }
   case 'sort':{
    const parent=parentOf(o);if(!parent)break;
    const list=Array.isArray(c.sort_expressions)?c.sort_expressions.filter((s:any)=>plainObject(s)&&text(s.columnExpr?.expr)):[];
    if(list.length===1&&DC_IDENT(text(list[0].columnExpr.expr).trim())&&list[0].sortBy==='DESC'){out('sorted_data',make(o,'sort',{column:text(list[0].columnExpr.expr).trim(),direction:'desc'},[parent]));break;}
    // As in Spark: ASC (and without direction) puts the nulls first; DESC, last.
    const by=list.map((s:any)=>`${column(text(s.columnExpr.expr))} ${s.sortBy==='DESC'?'DESC NULLS LAST':'ASC NULLS FIRST'}`);
    out('sorted_data',code(o,`SELECT * FROM ${ref(parent)}${by.length?` ORDER BY ${by.join(', ')}`:''}`,[parent]));break;
   }
   case 'aggregate':{
    const parent=parentOf(o);if(!parent)break;
    const groups=(Array.isArray(c.group_bys)?c.group_bys:[]).map((g:any)=>text(g?.expr).trim()).filter(Boolean) as string[];
    const aggs=(Array.isArray(c.aggregations)?c.aggregations:[]).filter((a:any)=>plainObject(a));
    const one=aggs.length===1?aggs[0]:null,fnOne=text(one?.fn).toUpperCase();
    if(one&&['SUM','AVG','MEAN'].includes(fnOne)&&one.columnExpr?.type==='column'&&DC_IDENT(text(one.columnExpr.expr))&&DC_IDENT(text(one.alias))&&groups.length<=64&&groups.every(g=>DC_IDENT(g))&&new Set(groups).size===groups.length&&!groups.includes(text(one.alias))){
     out('aggregated_data',make(o,'aggregate',{groupBy:groups,column:text(one.columnExpr.expr),operation:fnOne==='SUM'?'sum':'average',as:text(one.alias)},[parent]));break;
    }
    const FN:Record<string,string>={SUM:'sum',AVG:'avg',MEAN:'avg',COUNT:'count',MIN:'min',MAX:'max',MEDIAN:'median',STDDEV:'stddev',VARIANCE:'variance',FIRST:'first',LAST:'last'};
    const exprs:string[]=[];let failed=false;
    for(const a of aggs){
     const raw=text(a.columnExpr?.expr),isExpr=a.columnExpr?.type==='expr',fn=text(a.fn)||'-',alias=text(a.alias);
     if((fn==='-'||fn==='_')&&!alias&&groups.includes(raw))continue;
     const arg=isExpr?convert(o,raw):column(raw);if(arg===null){failed=true;break;}
     let e:string;
     if(FN[fn.toUpperCase()])e=`${FN[fn.toUpperCase()]}(${arg})`;
     else if(fn==='-'||fn==='_')e=arg;
     else if(fn.toUpperCase()==='PERCENTILE'){const p=typeof a.percentage==='number'&&Number.isFinite(a.percentage)?Math.max(0,Math.min(1,a.percentage)):0.5;const x=convert(o,raw);if(x===null){failed=true;break;}e=`quantile_cont(${x}, ${p})`;}
     else if(fn.toUpperCase()==='CONCAT')e=`string_agg(${arg}, ${literal(typeof a.separator==='string'?a.separator:', ')})`;
     else if(IDENT.test(fn)){const x=convert(o,`${fn}(${raw})`);if(x===null){failed=true;break;}e=x;}
     else{problem(o,`the aggregation ${fn} is not supported.`);failed=true;break;}
     exprs.push(alias?`${e} AS ${quoteVisual(alias)}`:e);
    }
    if(failed)break;
    const g=groups.map(column);
    const sql=!exprs.length?(g.length?`SELECT DISTINCT ${g.join(', ')} FROM ${ref(parent)}`:`SELECT * FROM ${ref(parent)}`):`SELECT ${[...g,...exprs].join(', ')} FROM ${ref(parent)}${g.length?` GROUP BY ${g.join(', ')}`:''}`;
    out('aggregated_data',code(o,sql,[parent]));break;
   }
   case 'join':{
    const left=parentOf(o,'left'),right=parentOf(o,'right');if(!left||!right)break;
    if([...ports].some(p=>p!=='joined_data')){problem(o,'its unmatched rows outputs are not supported.');break;}
    const type=text(c.join_type).replace(/ /g,'_').toLowerCase()||'inner';
    const JOIN:Record<string,string>={inner:'INNER JOIN',left:'LEFT JOIN',left_outer:'LEFT JOIN',leftouter:'LEFT JOIN',right:'RIGHT JOIN',right_outer:'RIGHT JOIN',rightouter:'RIGHT JOIN',full:'FULL OUTER JOIN',full_outer:'FULL OUTER JOIN',fullouter:'FULL OUTER JOIN',outer:'FULL OUTER JOIN',cross:'CROSS JOIN',semi:'SEMI JOIN',left_semi:'SEMI JOIN',leftsemi:'SEMI JOIN',anti:'ANTI JOIN',left_anti:'ANTI JOIN',leftanti:'ANTI JOIN'};
    const STRUCTURED:Record<string,string>={'INNER JOIN':'inner','LEFT JOIN':'left','RIGHT JOIN':'right','FULL OUTER JOIN':'full'};
    if(!JOIN[type]){problem(o,`the join type ${type} is not supported.`);break;}
    if(Array.isArray(c.join_keys)){
     // Key version: Datacube Join does the same (keys, Match case and right_ prefix in the repeated columns).
     const keys=c.join_keys.filter((k:any)=>plainObject(k));
     const edited=['left_columns','right_columns'].some(s=>plainObject(c[s])&&((c[s].edits??[]).length||(c[s].ordered??[]).length));
     if(text(c.join_conditions).trim()||edited||!keys.length||!STRUCTURED[JOIN[type]!]||keys.length>16||keys.some((k:any)=>!DC_IDENT(text(k.left))||!DC_IDENT(text(k.right)))||new Set(keys.map((k:any)=>k.left)).size!==keys.length||new Set(keys.map((k:any)=>k.right)).size!==keys.length){problem(o,'its join uses a condition besides the keys, renames or reorders columns, or has no keys; Datacube cannot import that join yet.');break;}
     out('joined_data',make(o,'join',{joinType:STRUCTURED[JOIN[type]!],leftKeys:keys.map((k:any)=>k.left),rightKeys:keys.map((k:any)=>k.right),matchCase:c.match_case===true},[left,right]));break;
    }
    // Version with condition and expressions: left and right are the nicknames of the entries, as in Spark.
    const condition=text(c.join_conditions).trim(),cond=condition?convert(o,condition,['left','right']):'';if(cond===null)break;
    const exprs:string[]=[];let bad=false;for(const e of Array.isArray(c.expressions)?c.expressions:[]){const x=convert(o,text(e),['left','right']);if(x===null){bad=true;break;}exprs.push(x);}
    if(bad)break;
    const join=JOIN[type]!,on=join==='CROSS JOIN'?'':` ON ${cond||'TRUE'}`;
    out('joined_data',code(o,`SELECT ${exprs.length?exprs.join(', '):'*'} FROM ${ref(left)} AS "left" ${!cond&&join==='INNER JOIN'?'CROSS JOIN':join} ${ref(right)} AS "right"${!cond&&join==='INNER JOIN'?'':on}`,[left,right]));break;
   }
   case 'prepare':{
    const parent=parentOf(o);if(!parent)break;
    let cur=ref(parent),step=0,failed=false;
    for(const a of Array.isArray(c.actions)?c.actions:[]){
     if(!plainObject(a)){problem(o,'one of its steps cannot be read.');failed=true;break;}
     if(a.enabled===false)continue;
     const col=text(a.column),q=column(col);let select:string|null=null;
     switch(a.type){
      case 'formula':{if(!text(a.target)||!text(a.expression).trim()){problem(o,'one of its formulas has no column or expression.');failed=true;break;}const x=convert(o,text(a.expression));if(x===null){failed=true;break;}select=`SELECT COLUMNS(c -> c <> ${literal(a.target)}), (${x}) AS ${quoteVisual(text(a.target))}`;break;}
      case 'cast':{const t=duckType(a.to);if(!t){problem(o,`the type ${text(a.to)} is not supported.`);failed=true;break;}select=`SELECT * REPLACE (${a.on_error==='error'?'CAST':'TRY_CAST'}(${q} AS ${t}) AS ${q})`;break;}
      case 'fill_null':select=`SELECT * REPLACE (COALESCE(${q}, ${literal(a.with)}) AS ${q})`;break;
      case 'text_case':{const f=({lower:'lower',upper:'upper'} as Record<string,string>)[text(a.case)];if(!f){problem(o,`the text case ${text(a.case)} is not supported.`);failed=true;break;}select=`SELECT * REPLACE (${f}(${q}) AS ${q})`;break;}
      case 'trim':{const f=({both:'trim',left:'ltrim',right:'rtrim'} as Record<string,string>)[text(a.side)||'both'];if(!f){problem(o,`the trim side ${text(a.side)} is not supported.`);failed=true;break;}select=`SELECT * REPLACE (${f}(${q}) AS ${q})`;break;}
      case 'regex_replace':select=`SELECT * REPLACE (regexp_replace(${q}, ${literal(a.pattern)}, ${literal(text(a.replacement).replace(/\$(\d)/g,'\\$1'))}, 'g') AS ${q})`;break;
      case 'extract':{const target=text(a.target)||col,g=Number(a.group??0);if(!Number.isInteger(g)||g<0){problem(o,'its extract group is not a number.');failed=true;break;}select=`SELECT COLUMNS(c -> c <> ${literal(target)}), regexp_extract(${q}, ${literal(a.pattern)}, ${g}) AS ${quoteVisual(target)}`;break;}
      case 'replace_value':{
       const mode=text(a.match_mode)||'exact',cs=!!a.case_sensitive,s=`CAST(${q} AS VARCHAR)`,l=(v:string)=>cs?v:`lower(${v})`,m=literal(a.match);
       const pred=({exact:`${l(s)} = ${l(m)}`,contains:`contains(${l(s)}, ${l(m)})`,prefix:`starts_with(${l(s)}, ${l(m)})`,suffix:`ends_with(${l(s)}, ${l(m)})`,regex:`regexp_matches(${s}, ${literal((cs?'':'(?i)')+text(a.match))})`} as Record<string,string>)[mode];
       if(!pred){problem(o,`the match mode ${mode} is not supported.`);failed=true;break;}
       select=`SELECT * REPLACE (CASE WHEN ${pred} THEN ${literal(a.with)} ELSE ${q} END AS ${q})`;break;
      }
      case 'parse_date':{
       const kind=text(a.kind)||'date',fmt=text(a.format);if(!['date','timestamp'].includes(kind)){problem(o,`the date kind ${kind} is not supported.`);failed=true;break;}
       const f=fmt?dateFormat(fmt):null;if(fmt&&f===null){problem(o,`the date format ${fmt} is not supported.`);failed=true;break;}
       const cast=kind==='date'?'DATE':'TIMESTAMPTZ',strict=a.on_error==='error';
       select=`SELECT * REPLACE (${f!==null?`${strict?'strptime':'try_strptime'}(CAST(${q} AS VARCHAR), ${literal(f)})::${cast}`:`${strict?'CAST':'TRY_CAST'}(${q} AS ${cast})`} AS ${q})`;break;
      }
      default:problem(o,`its step ${text(a.type)||'(no type)'} is not supported.`);failed=true;
     }
     if(failed||select===null){failed=true;break;}
     cur=`(${select} FROM ${cur} AS step_${step++})`;
    }
    if(failed)break;
    out('prepared_data',code(o,step?`SELECT * FROM ${cur} AS prepared`:`SELECT * FROM ${ref(parent)}`,[parent]));break;
   }
   case 'unique':{
    const parent=parentOf(o);if(!parent)break;
    const all=c.unique_by_all_columns!==false,cols=(Array.isArray(c.columns)?c.columns:[]).filter((v:unknown)=>typeof v==='string') as string[];
    if(all){out('unique_data',code(o,`SELECT DISTINCT * FROM ${ref(parent)}`,[parent]));break;}
    if(!cols.length){out('unique_data',code(o,`SELECT * FROM ${ref(parent)}`,[parent]));break;}
    const order:string[]=[];let failed=false;
    for(const s of Array.isArray(c.sort_expressions)?c.sort_expressions:[]){const raw=text(s?.columnExpr?.expr);if(!raw)continue;const x=s.columnExpr.type==='expr'?convert(o,raw):column(raw);if(x===null){failed=true;break;}order.push(`${x} ${s.sortBy==='DESC'?'DESC':'ASC'} NULLS LAST`);}
    if(failed)break;
    out('unique_data',code(o,`SELECT * FROM ${ref(parent)} QUALIFY row_number() OVER (PARTITION BY ${cols.map(column).join(', ')}${order.length?` ORDER BY ${order.join(', ')}`:''}) = 1`,[parent]));break;
   }
   case 'transform':{
    const parent=parentOf(o);if(!parent)break;
    const edits=(Array.isArray(c.edits)?c.edits:[]).filter((e:any)=>plainObject(e)&&text(e.column)),ordered=(Array.isArray(c.ordered)?c.ordered:[]).filter((v:unknown)=>typeof v==='string') as string[];
    const checked=(e:any)=>e.checked!==false,aliasOf=(e:any)=>text(e.alias);
    if((text(c.mode)||'passthrough')==='select'){
     const keep=edits.filter(checked);if(!keep.length){out('transformed_data',code(o,`SELECT * FROM ${ref(parent)}`,[parent]));break;}
     const index=new Map(ordered.map((n,k)=>[n,k]));const sorted=[...keep].sort((a,b)=>(index.get(a.column)??ordered.length)-(index.get(b.column)??ordered.length));
     if(sorted.length<=64&&sorted.every(e=>!aliasOf(e)&&DC_IDENT(e.column))&&new Set(sorted.map(e=>e.column)).size===sorted.length){out('transformed_data',make(o,'select',{columns:sorted.map(e=>e.column)},[parent]));break;}
     out('transformed_data',code(o,`SELECT ${sorted.map(e=>column(e.column)+(aliasOf(e)?` AS ${quoteVisual(aliasOf(e))}`:'')).join(', ')} FROM ${ref(parent)}`,[parent]));break;
    }
    const drop=[...new Set(edits.filter(e=>!checked(e)).map(e=>e.column as string))],rename=edits.filter(e=>checked(e)&&aliasOf(e));
    const first=[...new Set(ordered)].filter(n=>!drop.includes(n));
    const head=first.map(n=>{const e=rename.find(r=>r.column===n);return column(n)+(e?` AS ${quoteVisual(aliasOf(e))}`:'');});
    const restRename=rename.filter(e=>!first.includes(e.column));
    const rest=`*${[...first,...drop].length?` EXCLUDE (${[...new Set([...first,...drop])].map(column).join(', ')})`:''}${restRename.length?` RENAME (${restRename.map(e=>`${column(e.column)} AS ${quoteVisual(aliasOf(e))}`).join(', ')})`:''}`;
    out('transformed_data',code(o,`SELECT ${[...head,rest].join(', ')} FROM ${ref(parent)}`,[parent]));break;
   }
   case 'python':problem(o,'it runs Python code. The Datacube Code operator runs one SQL SELECT.');break;
   case 'visualization':problem(o,'it is a chart. Datacube visual data preps have no chart operator.');break;
   case 'ai_function':problem(o,'it calls an AI function, which Datacube visual data preps do not have.');break;
   default:problem(o,'Datacube has no operator like it.');
  }
 }
 // 4. Used output that the origin operator does not have in Datacube (the operator entered, but not with this port).
 for(const o of ops)if(!skipped.has(o.id))for(const i of o.input)if(!produced.has(`${i.node}\u0000${i.output_port}`))problems.push(`${o.name} (${o.template}): it reads the output ${i.output_port} of ${byId.get(i.node)!.name}, which is not supported.`);
 if(problems.length)unsupported(`Datacube cannot import ${problems.length===1?'one operator':`${problems.length} operators`} of this file. ${problems.slice(0,12).join(' ')}${problems.length>12?` And ${problems.length-12} more.`:''}`);
 const nodes:VisualNode[]=[],edges:VisualDocument['edges']=[];
 for(const p of produced.values()){if(nodes.includes(p.node))continue;nodes.push(p.node);p.parents.forEach(parent=>edges.push({id:`e${edges.length+1}`,source:parent.id,target:p.node.id}));}
 if(nodes.length>MAX_NODES||edges.length>MAX_EDGES)unsupported(`This file has ${nodes.length} operators and ${edges.length} connections; a Datacube visual data prep holds up to ${MAX_NODES} operators and ${MAX_EDGES} connections.`);
 return {name:name||'Visual data prep',document:{nodes,edges}};
}

// ---------- Export: Datacube -> .designer.ipynb reference (R4D) -------- The
// Reference Export saves <name>.designer.ipynb, the same file as Import file › The Visual Data Prep reads. Here each operator of the
// Datacube turns into a Designer cell with the YAML header that the above reader knows: Table Source, Filter, Descending Sort,
// Aggregate (Sum and Average), Key Join, Select (Transform) and Table Output by reference templates; which only has exact SQL shape
// (Code, Limit, Combine, Rename, Sort crescent with nulls at the end, Count of lines, Filter Contains and Source for example) becomes the SQL
// operator, who reads the entries by name. DuckDB SQL returns to Spark form (double quotes have gone crash; text with inverted bar).

/** DuckDB -> Spark SQL shape: "x" turns `x` and "a'b" turns 'a\'b' (turned bar folded). The inverse of sparkSql for what Code accepts. */
export function duckSql(sql:string):string{
 let out='',k=0;
 while(k<sql.length){
  const c=sql[k]!;
  if(c==='-'&&sql[k+1]==='-'){const end=sql.indexOf('\n',k);const stop=end<0?sql.length:end;out+=sql.slice(k,stop);k=stop;continue;}
  if(c==='/'&&sql[k+1]==='*'){const end=sql.indexOf('*/',k+2);const stop=end<0?sql.length:end+2;out+=sql.slice(k,stop);k=stop;continue;}
  if(c==="'"||c==='"'){
   let value='',j=k+1;
   while(j<sql.length){if(sql[j]===c){if(sql[j+1]===c){value+=c;j+=2;continue;}break;}value+=sql[j];j++;}
   if(j>=sql.length){out+=sql.slice(k);break;}
   out+=c==="'"?"'"+value.replaceAll('\\','\\\\').replaceAll("'","\\'")+"'":'`'+value.replaceAll('`','``')+'`';k=j+1;continue;
  }
  out+=c;k++;
 }
 return out;
}
const RESERVED=new Set(['all','and','as','between','by','case','cast','distinct','else','end','exists','false','from','group','having','in','is','join','like','limit','not','null','on','or','order','select','table','then','true','union','when','where']);
/** Column name in Spark's form: simple when you can, between creases when it's SQL's word. */
const sparkName=(name:string)=>/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)&&!RESERVED.has(name.toLowerCase())?name:'`'+name.replaceAll('`','``')+'`';
const sparkLiteral=(v:string|number|boolean)=>typeof v==='string'?"'"+v.replaceAll('\\','\\\\').replaceAll("'","\\'")+"'":String(v);
const sparkType=(c:LogicalColumn)=>c.type==='decimal'?`DECIMAL(${c.precision},${c.scale})`:({integer:'BIGINT',double:'DOUBLE',boolean:'BOOLEAN',string:'STRING',date:'DATE',timestamp:'TIMESTAMP',binary:'BINARY'} as Record<string,string>)[c.type]??'STRING';
const uuidOf=(text:string)=>{const h=createHash('sha256').update(text).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;};
const lines=(text:string)=>text.split(/(?<=\n)/);
const DATABRICKS_CELL='application/vnd.databricks.v1+cell',DATABRICKS_NOTEBOOK='application/vnd.databricks.v1+notebook';
interface Written { template:string; version:string; config:Record<string,unknown>; ports:Record<string,VisualNode[]>; out:string }

/**
 * * The .designer.ipynb of the reference for the preparation. combineSchemas: columns of the entries of each Combine by name (Spark SQL does not
 * have UNION BY NAME; the server compiles the entries to write the columns). Returns the notebook ready to download.
 */
export function writeDatabricksDesigner(recipe:{id:string;name:string;document:VisualDocument},combineSchemas:Map<string,LogicalSchema[]>=new Map()){
 const doc=recipe.document,byId=new Map(doc.nodes.map(n=>[n.id,n]));
 const parentsOf=(n:VisualNode)=>doc.edges.filter(e=>e.target===n.id).map(e=>byId.get(e.source)!).filter(Boolean);
 // Name in the reference: the operator's name; only changes when his nickname (as SQL reads the input) would be empty or repeated.
 const names=new Map<string,string>(),taken=new Set<string>();
 for(const n of doc.nodes){let base=n.name.trim().slice(0,128)||n.type;if(!codeAlias(base))base=('Operator '+base).slice(0,128);let name=base;for(let k=2;taken.has(codeAlias(name))||!codeAlias(name);k++)name=`${base.slice(0,120)} ${k}`;taken.add(codeAlias(name));names.set(n.id,name);}
 const df=(n:VisualNode)=>codeAlias(names.get(n.id)!);
 // Operator still no draft entry: SQL reads `input`, which the person calls in Designer.
 const from=(n:VisualNode|undefined)=>'`'+(n?df(n):'input')+'`';
 const sql=(query:string,parents:VisualNode[]):Written=>({template:'sql',version:'1.0.0',config:{query},ports:{data:parents},out:'result'});
 function write(n:VisualNode):Written{
  const c=n.config,parents=parentsOf(n),one=parents.slice(0,1),input=parents[0];
  switch(n.type){
   case 'source':
    if(c.sample==='local-sample')return sql(sampleSql,[]);
    return {template:'source',version:'2.0.0',config:{table_source:{tableName:String(c.sample)}},ports:{},out:'data'};
   case 'output':{const [catalog,schema,table]=String(c.destination).split('.');return {template:'output',version:'3.0.0',config:{output_type:'table',catalog,schema,table_name:table,write_mode:'overwrite'},ports:{data:one},out:''};}
   case 'filter':{
    const op=({equals:'=',notEquals:'!=',gt:'>',lt:'<'} as Record<string,string>)[c.operator];
    const condition=op?`${sparkName(c.column)} ${op} ${sparkLiteral(c.value)}`:`contains(lower(CAST(${sparkName(c.column)} AS STRING)), lower(${sparkLiteral(String(c.value))}))`;
    return {template:'filter',version:'2.0.0',config:{condition},ports:{data:one},out:'filtered_data'};
   }
   case 'select':return {template:'transform',version:'2.0.0',config:{mode:'select',edits:(c.columns as string[]).map(column=>({column})),ordered:[...c.columns]},ports:{data:one},out:'transformed_data'};
   case 'rename':return {template:'transform',version:'2.0.0',config:{mode:'passthrough',edits:[{column:c.from,alias:c.to}],ordered:[]},ports:{data:one},out:'transformed_data'};
   case 'sort':
    // The sort of reference is the decrease (nils at the end); increasing, in Datacube, also puts the nulls at the end, which Spark Sort does not do.
    if(c.direction==='desc')return {template:'sort',version:'1.0.0',config:{sort_expressions:[{columnExpr:{expr:c.column,type:'column'},sortBy:'DESC'}]},ports:{data:one},out:'sorted_data'};
    return sql(`SELECT * FROM ${from(input)} ORDER BY ${sparkName(c.column)} ASC NULLS LAST`,one);
   case 'limit':return sql(`SELECT * FROM ${from(input)} LIMIT ${c.count}`,one);
   case 'aggregate':{
    const groups=c.groupBy as string[];
    if(c.operation!=='count')return {template:'aggregate',version:'2.0.0',config:{group_bys:groups.map(expr=>({expr,type:'column'})),aggregations:[{columnExpr:{expr:c.column,type:'column'},fn:c.operation==='sum'?'SUM':'AVG',alias:c.as}]},ports:{data:one},out:'aggregated_data'};
    const g=groups.map(sparkName);
    return sql(`SELECT ${[...g,`count(*) AS ${sparkName(c.as)}`].join(', ')} FROM ${from(input)}${g.length?` GROUP BY ${g.join(', ')}`:''}`,one);
   }
   case 'join':return {template:'join',version:'2.0.0',config:{join_type:c.joinType,join_keys:(c.leftKeys as string[]).map((left,k)=>({left,right:c.rightKeys[k]})),match_case:c.matchCase===true},ports:{left:parents.slice(0,1),right:parents.slice(1,2)},out:'joined_data'};
   case 'combine':{
    const op=({union:'UNION',intersect:'INTERSECT',except:'EXCEPT'} as Record<string,string>)[c.operation]+(c.strategy==='all'?' ALL':'');
    if(!c.byName)return sql(parents.map(p=>`SELECT * FROM ${from(p)}`).join(` ${op} `),parents);
    // By name: the columns in the order in which they appear in the entries; the missing one in an entry turns NULL (Allow missing columns).
    const schemas=combineSchemas.get(n.id)??[],all=new Map<string,LogicalColumn>();
    for(const sc of schemas)for(const col of sc.columns)if(!all.has(col.name))all.set(col.name,col);
    return sql(parents.map((p,k)=>`SELECT ${[...all.values()].map(col=>schemas[k]?.columns.some(x=>x.name===col.name)?sparkName(col.name):`CAST(NULL AS ${sparkType(col)}) AS ${sparkName(col.name)}`).join(', ')} FROM ${from(p)}`).join(` ${op} `),parents);
   }
   case 'sql':return {template:'sql',version:'1.0.0',config:{query:duckSql(String(c.sql))},ports:{data:parents},out:'result'};
   default:throw new Error(`Shapeless operator in Designer: ${n.type}`);
  }
 }
 // Who comes first, as the reference records.
 const order:VisualNode[]=[],seen=new Set<string>();
 const visit=(n:VisualNode)=>{if(seen.has(n.id))return;seen.add(n.id);parentsOf(n).forEach(visit);order.push(n);};
 doc.nodes.forEach(visit);
 const written=new Map(order.map(n=>[n.id,write(n)]));
 const cells=order.map(n=>{
  const w=written.get(n.id)!,input=Object.entries(w.ports).flatMap(([port,list])=>list.map(p=>({node:p.id,input_port:port,output_port:written.get(p.id)!.out})));
  // The Datacube reader adds 40 to the positions (scans margin); Export takes the same 40 to go and return not to walk.
  const header=formatDesignerYaml({id:n.id,template:w.template,templateVersion:w.version,name:names.get(n.id)!,position:{x:n.position.x-40,y:n.position.y-40},config:w.config,input});
  // The code generated tells where each entry comes from and the name (df_name) by which SQL reads it. In the Code of Datacube is the surname of the origin
  // operator, which is how his SQL already reads the input.
  const ports=Object.entries(w.ports).filter(([,list])=>list.length);
  const inputs=Object.fromEntries(ports.flatMap(([port,list])=>[[port,list.map(p=>`ctx[${JSON.stringify(`${p.id}.${written.get(p.id)!.out}`)}]`)],[`${port}__sources`,list.map(p=>({node:p.id,output_port:written.get(p.id)!.out,name:names.get(p.id)!,df_name:n.type==='sql'?codeAlias(p.name)||df(p):df(p)}))]]));
  const code=ports.length?`# generated from the system\ninputs = ${JSON.stringify(inputs,null,4).replace(/"(ctx\[\\"[^\n]*?\\"\])"/g,(_,x:string)=>x.replaceAll('\\"','"'))}`:'# generated from the system';
  return {cell_type:'code',execution_count:null,metadata:{[DATABRICKS_CELL]:{cellMetadata:{byteLimit:2048000,rowLimit:10000},inputWidgets:{},nuid:uuidOf(`${recipe.id}/${n.id}`),showTitle:false,tableResultSettingsMap:{},title:''}},outputs:[],source:lines(`"""\n${header}\n"""\n\n${code}`)};
 });
 return {cells,metadata:{[DATABRICKS_NOTEBOOK]:{computePreferences:null,dashboards:[],inputWidgetPreferences:null,language:'python',notebookMetadata:{},notebookName:`${recipe.name}.designer.ipynb`,widgets:{}},language_info:{name:'python'}},nbformat:4,nbformat_minor:0};
}
