import { obj,en,nullable,id,int } from './common.mjs';
export const certificationKinds=['catalog','schema','dataset','notebook','dashboard','function'];
const status=nullable(en('certified','deprecated'));
export const schemas={CertificationRequest:obj({certification:status}),ObjectCertification:obj({kind:en(...certificationKinds),id,certification:status,revision:int(1)})};
export const examples={CertificationRequest:{certification:'certified'},ObjectCertification:{kind:'notebook',id:'notebook-1',certification:'certified',revision:2}};
export const rejected=[{schema:'CertificationRequest',name:'certificação inválida',data:{certification:'approved'}},{schema:'ObjectCertification',name:'objeto obrigatório',data:{}}];
export const endpoints=[['get','/v1/certification/{kind}/{id}','fundacao','ObjectCertification'],['put','/v1/certification/{kind}/{id}','fundacao','ObjectCertification','CertificationRequest']];
export function decorateOperation(method,path,op){if(path!=='/v1/certification/{kind}/{id}')return;op.description='Certification ETag: WorkspaceAsset revision for notebook/dashboard; metadataRevision for catalog/schema/tabela; object tags revision for function (catalog.schema.fn). Application document review is independent.';const kind=op.parameters.find(p=>p.name==='kind');if(kind)kind.schema={type:'string',enum:certificationKinds};if(method==='put')for(const name of ['IfMatch','IdempotencyKey'])if(!op.parameters.some(p=>p.$ref?.endsWith('/'+name)))op.parameters.push({$ref:'#/components/parameters/'+name});}
export function extendCertificationSchemas(...families){for(const [family,names] of families)for(const name of names)family[name].properties.certification=status;}
