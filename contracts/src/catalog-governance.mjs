import { en,nullable,id,obj } from './common.mjs';
export const schemas={},examples={},rejected=[];
export const endpoints=[['delete','/v1/catalogs/{catalog}','dados'],['delete','/v1/catalogs/{catalog}/schemas/{schema}','dados'],['get','/v1/catalogs/{catalog}/workspaces','dados','CatalogWorkspaces'],['put','/v1/catalogs/{catalog}/workspaces','dados','CatalogWorkspaces','CatalogWorkspacesRequest']];
export function decorateOperation(method,path,op){
 if(path.endsWith('/workspaces')&&path.startsWith('/v1/catalogs/')){
  op.parameters[0].schema={type:'string',pattern:'^(?:[a-z0-9][a-z0-9_]{0,62}|cat:[a-f0-9]{32})$'};
  if(method==='put')op.parameters.push({$ref:'#/components/parameters/IfMatch'},{$ref:'#/components/parameters/IdempotencyKey'});
  op.responses['200'].headers={ETag:{schema:{type:'string'}}};
  op.description='Link prevails over grants. Tenant is the initial metastore; data stays in canonical workspace. Sharing requires existing members in consumer and origin, with source groups. Sent names are ignored: directory provides presentation. Legacy catalogs remain isolated in the upgrade.';
  return;
 }
 if(method!=='delete'||!endpoints.some(e=>e[1]===path))return;
 op.summary=path.endsWith('{schema}')?'Apagar schema':'Delete catalog';
 op.parameters??=[];
 for(const p of op.parameters)if(p.in==='path')p.schema={type:'string',pattern:'^[a-z0-9][a-z0-9_]{0,62}$'};
 op.parameters.push({name:'force',in:'query',schema:{type:'boolean',default:false}},{name:'If-Match',in:'header',required:true,schema:{type:'string',pattern:'^"[1-9][0-9]*"$'}},{name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',minLength:1,maxLength:128}});
 delete op.responses['200'];op.responses['204']={description:'Deleted namespace; physical volume cleaning can continue in the persisted queue.'};
}
// S3 expands the existing PUT, maintaining CAS of metadataRevision.
export function extendCatalogSchemas(data){
 const certification=nullable(en('certified','deprecated'));
 for(const name of ['Catalog','CatalogSchema','TableDetail','TableSummary'])data[name].properties.certification=certification;
 for(const name of ['Catalog','CatalogSchema','TableDetail','TableSummary'])data[name].properties.catalogId=id;
 data.Catalog.properties.publicName=id;
 data.Catalog.properties.storageWorkspaceId=id;
 data.Catalog.properties.workspaceAccess=en('read_write','read_only','none');
 data.NamespaceMetadataRequest.properties.certification=certification;
 data.NamespaceMetadataRequest.required=[];data.NamespaceMetadataRequest.minProperties=1;
 data.TableMetadataRequest.properties.certification=certification;
 const owner={oneOf:[id,obj({kind:en('human','service','group'),id})]};
 data.NamespaceMetadataRequest.properties.owner=owner;data.TableMetadataRequest.properties.owner=owner;
 data.NamespaceMetadataRequest.properties.name=data.CatalogRequest.properties.name;
 for(const name of ['Catalog','CatalogSchema','TableDetail'])data[name].properties.warnings={type:'array',items:{type:'string'}};
}
