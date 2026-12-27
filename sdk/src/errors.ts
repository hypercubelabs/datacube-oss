import {sdkText} from './strings.ts';
// Errors typed from the server's refusal body (Problem, application/problem+json).
import { redact } from './mask.ts';

export interface ProblemBody {
  type?: string;
  title?: string;
  status?: number;
  code?: string;
  requestId?: string;
  retryable?: boolean;
  details?: { field: string; reason: string }[];
  errorClass?: string;
  message?: string;
}

export interface DatacubeErrorInit {
  status: number;
  code: string;
  requestId?: string | undefined;
  message: string;
  details?: { field: string; reason: string }[] | undefined;
  retryable?: boolean | undefined;
  retryAfterSeconds?: number | undefined;
  method?: string | undefined;
  path?: string | undefined;
}

/** Base of all error returned by the server. */
export class DatacubeError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | undefined;
  readonly details: { field: string; reason: string }[];
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | undefined;
  readonly method: string | undefined;
  readonly path: string | undefined;
  constructor(init: DatacubeErrorInit) {
    super(init.message);
    this.name = new.target.name;
    this.status = init.status;
    this.code = init.code;
    this.requestId = init.requestId;
    this.details = init.details ?? [];
    this.retryable = init.retryable ?? false;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.method = init.method;
    this.path = init.path;
  }
}

/** 400 and 422: entrance denied. */
export class InvalidArgument extends DatacubeError {}
/** 401: missing, invalid, expired or revoked credentials. */
export class Unauthenticated extends DatacubeError {}
/** 403: valid credentials without permission. */
export class PermissionDenied extends DatacubeError {}
/** 404: there is no such thing as a caller or a caller cannot know that it exists. */
export class NotFound extends DatacubeError {}
/** 409: divergent review, idempotence key reused with another body, name already used. */
export class Conflict extends DatacubeError {}
/** 412: Precondition (If-Match) not met. */
export class PreconditionFailed extends DatacubeError {}
/** 429: quota or rate limit. */
export class QuotaExceeded extends DatacubeError {}
/** 503: Unavailable dependency. */
export class Unavailable extends DatacubeError {}

/** The waiter has blown time; it is not a server error. */
export class WaitTimeout extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`${sdkText.timedOutAfter}${timeoutMs}${sdkText.waitingFinalState}`);
    this.name = 'WaitTimeout';
    this.timeoutMs = timeoutMs;
  }
}

/** Invalid or missing configuration (host, token, profile, file). */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const byStatus: Record<number, new (init: DatacubeErrorInit) => DatacubeError> = {
  400: InvalidArgument,
  401: Unauthenticated,
  403: PermissionDenied,
  404: NotFound,
  409: Conflict,
  412: PreconditionFailed,
  422: InvalidArgument,
  429: QuotaExceeded,
  503: Unavailable,
};

/** Mount the typed error from the HTTP response. `secrets` are removed from any text that goes to the message. */
export function errorFromResponse(
  status: number,
  body: unknown,
  ctx: { method?: string; path?: string; retryAfter?: string | null; requestIdHeader?: string | null; secrets?: readonly string[] },
): DatacubeError {
  const p: ProblemBody = body && typeof body === 'object' ? (body as ProblemBody) : {};
  const code = typeof p.code === 'string' ? p.code : 'unknown';
  const requestId = (typeof p.requestId === 'string' ? p.requestId : undefined) ?? ctx.requestIdHeader ?? undefined;
  const text = typeof p.message === 'string' ? p.message : typeof p.title === 'string' ? p.title : `HTTP ${status}`;
  const retryAfter = ctx.retryAfter !== null && ctx.retryAfter !== undefined ? Number(ctx.retryAfter) : NaN;
  const detail = Array.isArray(p.details) && p.details.length ? ` [${p.details.map(d => `${d.field}: ${d.reason}`).join(', ')}]` : '';
  const message = redact(`${text} (${code}${requestId ? `${sdkText.request}${requestId}` : ''})${detail}`, ctx.secrets ?? []);
  const Cls = byStatus[status] ?? DatacubeError;
  return new Cls({
    status, code, requestId, message,
    details: Array.isArray(p.details) ? p.details : undefined,
    retryable: p.retryable,
    retryAfterSeconds: Number.isFinite(retryAfter) ? retryAfter : undefined,
    method: ctx.method, path: ctx.path,
  });
}
