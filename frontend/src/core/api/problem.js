// Contract errors v1 (Problem, RFC 9457). Same codes and platform/contracts-ts/src/problem.ts titles.
const TITLES=Object.freeze({
 invalid_schema:'Requisição inválida',
 unauthenticated:'Sessão ausente ou inválida',
 forbidden:'Operação recusada',
 not_found:'Recurso não encontrado',
 revision_conflict:'Conflito de revisão',
 idempotency_conflict:'Conflito de idempotência',
 capability_unsupported:'Capacidade não suportada',
 approval_required:'Aprovação necessária',
 lease_expired:'Lease expirado',
 fence_stale:'Fencing token obsoleto',
 quota_exceeded:'Cota excedida',
 dependency_unavailable:'Dependência indisponível',
 policy_revoked:'Política revogada',
 snapshot_conflict:'Conflito de snapshot',
 invalid_transition:'Transição inválida',
 query_in_trash:'Consulta na lixeira',
 table_not_found:'Tabela não encontrada',
 workspace_default:'O workspace default não pode ser excluído',
 workspace_last:'Último workspace ativo da conta',
 workspace_not_empty:'Workspace com conteúdo',
 internal_error:'Erro interno',
});
const BASE='https://datacube.example.invalid/problems/';

/** @returns {import('./types.js').Problem} */
export function problem(status,code,requestId='demo',details=[]){
 return {type:BASE+code,title:TITLES[code],status,code,requestId,retryable:status===429||status===503,details:details.slice(0,100)};
}

/** Error released by the client when the server (or demo mode) refuses the call; `detail` is the text for the person. */
export class ApiProblem extends Error{
 constructor(body,detail=''){
  super(detail||body.title);
  this.name='ApiProblem';
  this.problem=body;this.status=body.status;this.code=body.code;this.details=body.details;this.requestId=body.requestId;this.retryable=body.retryable;this.detail=detail||body.title;
 }
}
export const refuse=(status,code,detail,details=[])=>new ApiProblem(problem(status,code,'demo',details),detail);
