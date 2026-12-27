// HS2 metadata come exclusively from the authorized catalog, resulted to each page.
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { Refusal } from '@datacube/contracts-ts';
import type { LogicalColumn, TypedValue } from '@datacube/contracts-ts';
import type { IdentityScope } from './auth.ts';

const sqlType:Record<string,{name:string;code:number;size:number}>={string:{name:'STRING',code:12,size:100000},integer:{name:'BIGINT',code:-5,size:19},double:{name:'DOUBLE',code:8,size:15},boolean:{name:'BOOLEAN',code:16,size:1},decimal:{name:'DECIMAL',code:3,size:38},date:{name:'DATE',code:91,size:10},timestamp:{name:'TIMESTAMP',code:93,size:29},binary:{name:'BINARY',code:-2,size:100000},geometry:{name:'STRING',code:12,size:100000}};
const fields=(names:string,ints:string[]=[],bools:string[]=[]):LogicalColumn[]=>names.split(',').map(name=>({name,type:ints.includes(name)?'integer':bools.includes(name)?'boolean':'string',nullable:true}));
const typed=(v:unknown):TypedValue=>v===null||v===undefined?{type:'null',value:null}:typeof v==='number'?{type:'integer',value:String(v)}:typeof v==='boolean'?{type:'boolean',value:v}:{type:'string',value:String(v)};
import { metadataPattern as pattern, metadataRequest } from './sql-gateway/metadata-request.ts';
const unsupported=()=>new Refusal(422,'capability_unsupported');
export async function sqlMetadata(catalog:CatalogService,scope:IdentityScope,method:string,req:Record<string,unknown>,requestId:string) {
  req=metadataRequest(req);
  const {session:s,identity:i}=scope,ctx={requestId};
  let columns:LogicalColumn[],rows:unknown[][]=[];
  if(method==='GetTableTypes')return {columns:fields('TABLE_TYPE'),rows:[[{type:'string' as const,value:'TABLE'}]]};
  // DAT-279 (CMP-03): the types that the warehouse returns in the 18 columns of DatabaseMetaData.getTypeInfo (JDBC) and SQLGetTypeInfo
  // (ODBC), sorted by DATA_TYPE. Tableau and other JDBC/ODBC customers read this list when connecting; The names and codes are those of GetColumns.
  if(method==='GetTypeInfo'){
    const numeric=new Set(['integer','double','decimal']),quoted=new Set(['string','date','timestamp']);
    const rows=Object.entries(sqlType).filter(([logical])=>logical!=='geometry').sort(([,a],[,b])=>a.code-b.code).map(([logical,t])=>[
      t.name,t.code,t.size,quoted.has(logical)?"'":null,quoted.has(logical)?"'":null,logical==='decimal'?'precision,scale':null,1,logical==='string',3,numeric.has(logical)?false:null,false,false,t.name,
      logical==='decimal'||logical==='timestamp'?0:null,logical==='decimal'?38:logical==='timestamp'?9:null,null,null,numeric.has(logical)?10:null]);
    return {columns:fields('TYPE_NAME,DATA_TYPE,PRECISION,LITERAL_PREFIX,LITERAL_SUFFIX,CREATE_PARAMS,NULLABLE,CASE_SENSITIVE,SEARCHABLE,UNSIGNED_ATTRIBUTE,FIXED_PREC_SCALE,AUTO_INCREMENT,LOCAL_TYPE_NAME,MINIMUM_SCALE,MAXIMUM_SCALE,SQL_DATA_TYPE,SQL_DATETIME_SUB,NUM_PREC_RADIX',['DATA_TYPE','PRECISION','NULLABLE','SEARCHABLE','MINIMUM_SCALE','MAXIMUM_SCALE','SQL_DATA_TYPE','SQL_DATETIME_SUB','NUM_PREC_RADIX'],['CASE_SENSITIVE','UNSIGNED_ATTRIBUTE','FIXED_PREC_SCALE','AUTO_INCREMENT']),rows:rows.map(row=>row.map(typed))};
  }
  const matchSchema=pattern(req.schemaName),matchTable=pattern(req.tableName),matchColumn=pattern(req.columnName);
  if(req.catalogName!==undefined&&req.catalogName!==null&&(typeof req.catalogName!=='string'||req.catalogName.length>63))throw new Refusal(400,'invalid_schema');
  let reads=0;
  async function collect<T>(get:(cursor?:string)=>Promise<{items:T[];nextCursor:string|null}|Denied>):Promise<T[]> {
    const result:T[]=[];let cursor:string|undefined;
    do{if(++reads>50)throw new Refusal(429,'quota_exceeded');const value=await get(cursor);if(value instanceof Denied){if(value.refusal.status===404)return [];throw value.refusal;}result.push(...value.items);if(result.length>2000)throw new Refusal(429,'quota_exceeded');cursor=value.nextCursor??undefined;}while(cursor);
    return result;
  }
  const cats=await collect(cursor=>catalog.listCatalogs(s,i,{limit:200,...cursor?{cursor}:{}},ctx));
  if(method==='GetCatalogs')return {columns:fields('TABLE_CAT'),rows:cats.map(c=>[typed(c.name)])};
  if(method==='GetSchemas')columns=fields('TABLE_SCHEM,TABLE_CATALOG');
  else if(method==='GetTables')columns=fields('TABLE_CAT,TABLE_SCHEM,TABLE_NAME,TABLE_TYPE,REMARKS');
  else if(method==='GetColumns')columns=fields('TABLE_CAT,TABLE_SCHEM,TABLE_NAME,COLUMN_NAME,DATA_TYPE,TYPE_NAME,COLUMN_SIZE,BUFFER_LENGTH,DECIMAL_DIGITS,NUM_PREC_RADIX,NULLABLE,REMARKS,COLUMN_DEF,SQL_DATA_TYPE,SQL_DATETIME_SUB,CHAR_OCTET_LENGTH,ORDINAL_POSITION,IS_NULLABLE',['DATA_TYPE','COLUMN_SIZE','BUFFER_LENGTH','DECIMAL_DIGITS','NUM_PREC_RADIX','NULLABLE','SQL_DATA_TYPE','SQL_DATETIME_SUB','CHAR_OCTET_LENGTH','ORDINAL_POSITION']);
  else throw unsupported();
  if(req.tableTypes!==undefined&&(!Array.isArray(req.tableTypes)||req.tableTypes.some(t=>typeof t!=='string')))throw new Refusal(400,'invalid_schema');
  for(const cat of cats){
    if(req.catalogName!=null&&req.catalogName!==cat.name)continue;
    const schemas=await collect(cursor=>catalog.listSchemas(s,i,cat.name,{limit:200,...cursor?{cursor}:{}},ctx));
    for(const schema of schemas){
      if(!matchSchema(schema.name))continue;
      if(method==='GetSchemas'){rows.push([schema.name,cat.name]);if(rows.length>2000)throw new Refusal(429,'quota_exceeded');continue;}
      const tables=await collect(cursor=>catalog.listTables(s,i,cat.name,schema.name,{limit:200,...cursor?{cursor}:{}},ctx));
      for(const table of tables){
        if(!matchTable(table.name))continue;
        if(method==='GetTables'){if(!req.tableTypes||(req.tableTypes as string[]).length===0||(req.tableTypes as string[]).includes('TABLE'))rows.push([cat.name,schema.name,table.name,'TABLE',null]);if(rows.length>2000)throw new Refusal(429,'quota_exceeded');continue;}
        const access=await catalog.tableAccess(s,i,{catalog:cat.name,schema:schema.name,table:table.name},ctx);
        if(access instanceof Denied){if(access.refusal.status===404)continue;throw access.refusal;}
        const visible=access.access.schema.columns.filter(col=>access.access.decision.allowedColumns.includes(col.name));
        for(const [index,col] of visible.entries())if(matchColumn(col.name)){
          const t=sqlType[col.type]!;
          rows.push([cat.name,schema.name,table.name,col.name,t.code,t.name,col.precision??t.size,null,col.scale??null,['integer','double','decimal'].includes(col.type)?10:null,col.nullable?1:0,null,null,null,null,['string','binary'].includes(col.type)?100000:null,index+1,col.nullable?'YES':'NO']);
        }
        if(rows.length>2000)throw new Refusal(429,'quota_exceeded');
      }
    }
  }
  return {columns,rows:rows.map(row=>row.map(typed))};
}
