// Problem Details (RFC 9457) conforme o contrato v1 `Problem`.
import { assertValid } from './validate.ts';
import { uid } from './canonical.ts';
import {requestIdPattern} from './patterns.ts';
export {requestIdPattern} from './patterns.ts';
import type { Problem } from './generated/types.ts';

export type ProblemStatus = Problem['status'];
export type ProblemCode = Problem['code'];
export type ProblemDetail = Problem['details'][number];

// Reserved domain (.invalid) up to the public domain decision on error documentation.
export const problemTypeBase = 'https://datacube.example.invalid/problems/';

const titles: Record<ProblemCode, string> = {
  function_error: 'Erro na função',
  invalid_schema: 'Requisição inválida',
  unauthenticated: 'Sessão ausente ou inválida',
  forbidden: 'Operação recusada',
  not_found: 'Recurso não encontrado',
  revision_conflict: 'Conflito de revisão',
  idempotency_conflict: 'Conflito de idempotência',
  capability_unsupported: 'Capacidade não suportada',
  approval_required: 'Aprovação necessária',
  lease_expired: 'Lease expirado',
  fence_stale: 'Fencing token obsoleto',
  quota_exceeded: 'Cota excedida',
  dependency_unavailable: 'Dependência indisponível',
  policy_revoked: 'Política revogada',
  snapshot_conflict: 'Conflito de snapshot',
  invalid_transition: 'Transição inválida',
  query_in_trash: 'Consulta na lixeira',
  table_not_found: 'Tabela não encontrada',
  workspace_default: 'O workspace default não pode ser excluído',
  workspace_last: 'Último workspace ativo da conta',
  workspace_not_empty: 'Workspace com conteúdo',
  credential_missing: 'Credencial ausente',
  oauth_exchange_failed: 'Troca do código OAuth recusada',
  internal_error: 'Erro interno',
};

export function sanitizeRequestId(candidate: unknown): string {
  return typeof candidate === 'string' && requestIdPattern.test(candidate) ? candidate : uid();
}

export type ProblemExtras = Pick<Problem, 'errorClass' | 'message' | 'objects'>;

export function problem(status: ProblemStatus, code: ProblemCode, requestId: string, details: ProblemDetail[] = [], extras?: ProblemExtras): Problem {
  return assertValid('Problem', {
    type: `${problemTypeBase}${code}`,
    title: titles[code],
    status,
    code,
    requestId: sanitizeRequestId(requestId),
    retryable: status === 429 || status === 503,
    details: details.slice(0, 100),
    ...(extras?.errorClass !== undefined ? { errorClass: extras.errorClass } : {}),
    ...(extras?.message !== undefined ? { message: extras.message } : {}),
    ...(extras?.objects?.length ? { objects: extras.objects.slice(0, 100) } : {}),
  });
}

// Deliberate refusal: only carries contract status and code, never free text for the client.
export class Refusal extends Error {
  readonly status: ProblemStatus;
  readonly code: ProblemCode;
  readonly details: ProblemDetail[];
  /** Safe engine or catalog error class and summary for Problem, plus objects that fail the submission criteria. Exclude protected data. */
  readonly extras: ProblemExtras | undefined;
  /** Only in 429 seconds until the limit window is finished (Retry-After header). Without value, the header is 1. */
  retryAfterSeconds: number | undefined;
  constructor(status: ProblemStatus, code: ProblemCode, details: ProblemDetail[] = [], extras?: ProblemExtras) {
    super(code);
    this.name = 'Refusal';
    this.status = status;
    this.code = code;
    this.details = details;
    this.extras = extras;
  }
}
