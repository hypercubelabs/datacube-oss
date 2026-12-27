import {phrase} from '../core/i18n.js';
import {store,OWNER} from '../core/store.js';
import reference from '../data/catalog-reference.json' with {type:'json'};
import {workspaceAccess} from './workspace-access.js';
import {isWorkspaceRoot} from './workspace-structure.js';
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v),fold=v=>String(v).toLowerCase();
export const ingestionName=v=>typeof v==='string'&&/^[A-Za-z_][A-Za-z0-9_-]{0,127}$/.test(v)&&!['__proto__','constructor','prototype'].includes(v);
function fail(){throw Error(phrase('This local ingestion destination is unavailable or read-only.'));}
export function ingestionFlags(v){
 if(!plain(v))throw Error(phrase('Unsupported ingestion access format'));
 for(const k of ['private','hidden','accessible','canView','canEdit','readOnly','readonly','protected','canUpload','canCreateCatalog','canCreateSchema','canCreateTable','canCreateVolume','disableUploadDataUI'])if(Object.hasOwn(v,k)&&typeof v[k]!=='boolean')throw Error(phrase('Unsupported ingestion access field: ')+k);
 if(v.permissions!==undefined&&!plain(v.permissions)&&!Array.isArray(v.permissions))throw Error(phrase('Unsupported ingestion permissions format'));
 if(plain(v.permissions))for(const k of ['canView','canEdit','canUpload','canCreateCatalog','canCreateSchema','canCreateTable','canCreateVolume'])if(Object.hasOwn(v.permissions,k)&&typeof v.permissions[k]!=='boolean')throw Error(phrase('Unsupported ingestion permission field: ')+k);
 if(v.visibility!==undefined&&(typeof v.visibility!=='string'||!['public','private','hidden','restricted'].includes(v.visibility.toLowerCase())))throw Error(phrase('Unsupported ingestion visibility'));
 const hidden=v.private===true||v.hidden===true||v.accessible===false||v.canView===false||v.permissions?.canView===false||['private','hidden','restricted'].includes(v.visibility?.toLowerCase());
 return {hidden,editable:!v.readOnly&&!v.readonly&&v.canEdit!==false&&v.permissions?.canEdit!==false&&!v.protected&&v.state!=='Read-only',allows:key=>v[key]!==false&&v.permissions?.[key]!==false&&!v.disableUploadDataUI};
}
export function ingestionRoot(data,{write=false,capability='canUpload'}={}){
 if(store.error())throw store.error();if(!plain(data)||data.version!==1||!Array.isArray(data.resources)||!Array.isArray(data.tables)||!Array.isArray(data.catalogs))throw Error(phrase('Unsupported local ingestion data'));
 for(const k of ['schemas','volumes'])if(data[k]!==undefined&&!Array.isArray(data[k]))throw Error('Unsupported local '+k+' format');
 for(const value of [data,data.preferences??{}]){const f=ingestionFlags(value);if(f.hidden||write&&(!f.editable||!f.allows(capability)))fail();}return true;
}
function recordIdentity(kind,r){if(!plain(r))throw Error(phrase('Unsupported local catalog record'));const name=r.name??r.id;if(typeof name!=='string'||!name)throw Error(phrase('Local catalog identity is unavailable'));const id=r.id??r.fullName??(kind==='catalog'?name:kind==='schema'?r.catalog+'.'+name:[r.catalog,r.schema,name].join('.'));if(typeof id!=='string'||!id)throw Error(phrase('Local catalog identity is unavailable'));return {...r,id,name,raw:r,kind};}
export function ingestionRegistry(data){
 ingestionRoot(data);const resources=data.resources.filter(plain),catalogs=[...data.catalogs,...resources.filter(r=>r.type==='Catalog')].map(r=>recordIdentity('catalog',r));
 const nested=catalogs.flatMap(c=>{if(c.schemas!==undefined&&!Array.isArray(c.schemas))throw Error(phrase('Unsupported nested schemas'));return (c.schemas||[]).map(s=>typeof s==='string'?{id:c.id+'.'+s,name:s,catalog:c.id,owner:c.owner,local:c.local}:{...s,catalog:s.catalog??c.id});});
 const schemas=[...(data.schemas||[]),...resources.filter(r=>r.type==='Schema'),...nested].map(r=>recordIdentity('schema',r));
 const resourcesTables=data.resourceTables===undefined?[]:Array.isArray(data.resourceTables)?data.resourceTables:plain(data.resourceTables)?Object.values(data.resourceTables):null;if(!resourcesTables)throw Error(phrase('Unsupported local resource tables'));
 const tables=[...data.tables,...resourcesTables,...resources.filter(r=>r.type==='Table')].map(r=>recordIdentity('table',r)),volumes=[...(data.volumes||[]),...resources.filter(r=>r.type==='Volume')].map(r=>recordIdentity('volume',r));
 const canonicalCatalog=value=>{const matches=catalogs.filter(c=>[fold(c.id),fold(c.name)].includes(fold(value)));if(matches.length>1)throw Error(phrase('Catalog parent identity is ambiguous'));return matches[0]?.id||value;},canonicalSchema=r=>{const cat=canonicalCatalog(r.catalog),matches=schemas.filter(sc=>canonicalCatalog(sc.catalog)===cat&&[fold(sc.id),fold(sc.name)].includes(fold(r.schema)));if(matches.length>1)throw Error(phrase('Schema parent identity is ambiguous'));return matches[0]?.id||r.schema;};
 for(const [kind,rows] of Object.entries({catalog:catalogs,schema:schemas,table:tables,volume:volumes})){const ids=new Set(),names=new Set();for(const r of rows){const key=fold(r.id),nameKey=fold(kind==='catalog'?r.name:kind==='schema'?canonicalCatalog(r.catalog)+'.'+r.name:[canonicalCatalog(r.catalog),canonicalSchema(r),r.name].join('.'));if(ids.has(key)||names.has(nameKey))throw Error('Local '+kind+' identity is ambiguous');ids.add(key);names.add(nameKey);}}
 return {catalogs,schemas,tables,volumes};
}
function find(rows,id){const matches=rows.filter(r=>fold(r.id)===fold(id)||fold(r.fullName||'')===fold(id));if(matches.length!==1)fail();return matches[0];}
function parentCatalog(reg,r){const matches=reg.catalogs.filter(c=>[fold(c.id),fold(c.name)].includes(fold(r.catalog)));if(matches.length!==1)fail();return matches[0];}
function parentSchema(reg,r,c){const matches=reg.schemas.filter(s=>{let p;try{p=parentCatalog(reg,s);}catch{return false;}return p.id===c.id&&[fold(s.id),fold(s.name)].includes(fold(r.schema));});if(matches.length!==1)fail();return matches[0];}
export function assertIngestionWorkspace(data,row,{write=false,capability='canUpload',allowDeleted=false}={}){
 const matches=data.resources.filter(value=>value.id===row.id);if(matches.length>1||matches.length&&matches[0]!==row)fail();
 const audit=allowDeleted&&row.deletedAt?{...data,resources:data.resources.map(value=>value===row?{...value,deletedAt:null}:value)}:data;if(matches.length)workspaceAccess(audit,row.id,{write});else if(row.folder!==undefined&&row.folder!==null){if(typeof row.folder!=='string'||!row.folder)fail();workspaceAccess(data,row.folder,{write,types:['Folder']});}
 let current=row;const seen=new Set();while(current&&!isWorkspaceRoot(current.id)){if(seen.has(current.id)||current.deletedAt&&!(allowDeleted&&current===row))fail();seen.add(current.id);const f=ingestionFlags(current);if(f.hidden||write&&(!f.editable||!f.allows(capability)))fail();current=current.folder?data.resources.find(value=>value.id===current.folder):null;}
}
// Structural identity only. Permission checks stay at each consuming service boundary.
export function resolveIngestionTarget(data,value,reg=ingestionRegistry(data)){
 const catalogFor=label=>{const rows=reg.catalogs.filter(row=>[row.id,row.name].some(alias=>fold(alias)===fold(label)));if(rows.length>1)throw Error(phrase('Catalog parent identity is ambiguous'));return rows[0];};
 if(typeof value.catalog!=='string'||typeof (value.schema??value.schemaId)!=='string')throw Error(phrase('Catalog object identity is unavailable'));
 const catalog=catalogFor(value.catalog),catalogId=catalog?.id||value.catalog,aliases=[value.catalog,catalog?.id,catalog?.name].filter(Boolean),schemaLabel=value.schema??value.schemaId;
 const schemas=reg.schemas.filter(row=>fold(catalogFor(row.catalog)?.id||row.catalog)===fold(catalogId)&&[row.id,row.name,...aliases.map(alias=>alias+'.'+row.name)].some(alias=>fold(alias)===fold(schemaLabel)));
 if(schemas.length>1)throw Error(phrase('Schema parent identity is ambiguous'));const schema=schemas[0],prefix=aliases.find(alias=>fold(schemaLabel).startsWith(fold(alias)+'.')),leaf=prefix?schemaLabel.slice(prefix.length+1):schemaLabel;
 return {registry:reg,catalog,schema,catalogId,schemaId:schema?.id||catalogId+'.'+leaf};
}
export function ingestionObjectKey(data,value,reg){if(typeof value.name!=='string'||!value.name)throw Error(phrase('Catalog object identity is unavailable'));const target=resolveIngestionTarget(data,value,reg);return fold(JSON.stringify([target.catalogId,target.schemaId,value.name]));}
export function ingestionAccess(data,kind,id,{write=false,allowDeleted=false,capability='canUpload'}={}){
 ingestionRoot(data,{write,capability});const reg=ingestionRegistry(data),key={catalog:'catalogs',schema:'schemas',table:'tables',volume:'volumes'}[kind];if(!key)throw Error(phrase('Unsupported ingestion destination'));const row=find(reg[key],id),catalog=kind==='catalog'?row:parentCatalog(reg,row),schema=['table','volume'].includes(kind)?parentSchema(reg,row,catalog):kind==='schema'?row:null,chain=[catalog,...(schema?[schema]:[]),...(['table','volume'].includes(kind)?[row]:[])];
 for(const r of chain){const f=ingestionFlags(r);if(f.hidden||r.local===false||r.source==='sample'||r.source==='reference'||fold(r.name)==='samples'&&r.kind==='catalog'||r.owner!==undefined&&r.owner!==OWNER||r.creator!==undefined&&r.creator!==OWNER||r.createdBy!==undefined&&r.createdBy!==OWNER)fail();if(r.deletedAt&&!(r===row&&allowDeleted))fail();if(write&&(!f.editable||!f.allows(capability)||r.kind==='catalog'&&r.catalogType&&r.catalogType!=='Standard'))fail();assertIngestionWorkspace(data,r.raw,{write,capability,allowDeleted:r===row&&allowDeleted});}
 return {row:row.raw,catalog:catalog.raw,schema:schema?.raw,registry:reg,identity:row};
}
export function assertNewIngestionName(data,kind,fields){
 ingestionRoot(data,{write:true,capability:{catalog:'canCreateCatalog',schema:'canCreateSchema',table:'canCreateTable',volume:'canCreateVolume'}[kind]});
 if(!ingestionName(fields.name))throw Error('Enter a valid name using letters, numbers, underscores or hyphens.');const reg=ingestionRegistry(data),rows=reg[{catalog:'catalogs',schema:'schemas',table:'tables',volume:'volumes'}[kind]],id=kind==='catalog'?fields.name:kind==='schema'?fields.catalog+'.'+fields.name:[fields.catalog,fields.schema,fields.name].join('.');
 if(kind==='catalog'&&['samples',...(reference.observedCatalogs||[])].some(x=>fold(x)===fold(fields.name)))throw Error('This catalog name is reserved.');
 const targetCatalog=kind==='catalog'?null:find(reg.catalogs,fields.catalog),targetSchema=['table','volume'].includes(kind)?parentSchema(reg,fields,targetCatalog):null;
 if(rows.some(r=>fold(r.id)===fold(id)||fold(r.name)===fold(fields.name)&&(kind==='catalog'||parentCatalog(reg,r).id===targetCatalog.id&&(kind==='schema'||parentSchema(reg,r,targetCatalog).id===targetSchema.id))))throw Error('An object with this name already exists, including recoverable Trash.');
 return id;
}
