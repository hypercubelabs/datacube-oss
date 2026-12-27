// Identity errors. All are Refusal of the contract: the client only sees status and code of Problem v1;
// `reason` exists for internal testing and diagnosis and is never serialized in response.
import { Refusal } from '@datacube/contracts-ts';

export type TokenRejection =
  | 'malformed' | 'alg' | 'kid' | 'unknown_kid' | 'signature' | 'issuer' | 'audience'
  | 'expired' | 'not_yet_valid' | 'claims' | 'lifetime' | 'revoked' | 'mfa_required';

/** Absent, malformed, invalid, expired or revoked token: 401 without telling why. */
export class TokenRejected extends Refusal {
  readonly reason: TokenRejection;
  constructor(reason: TokenRejection) {
    super(401, 'unauthenticated');
    this.name = 'TokenRejected';
    this.reason = reason;
  }
}

export type ForbiddenReason = 'scope' | 'delegation' | 'membership' | 'tenant' | 'caller_kind' | 'workspace';

/** Token valid, but without right to this rota/tenant/workspace: 403 uniform (does not distinguish "does not exist" from "does not belong to you"). */
export class AccessDenied extends Refusal {
  readonly reason: ForbiddenReason;
  constructor(reason: ForbiddenReason) {
    super(403, 'forbidden');
    this.name = 'AccessDenied';
    this.reason = reason;
  }
}

export type UnavailableReason = 'jwks_unavailable';

/** IdP or JWKS does not respond and there is no valid cache key: the protected operation closed fault (503). */
export class IdentityUnavailable extends Refusal {
  readonly reason: UnavailableReason;
  constructor(reason: UnavailableReason = 'jwks_unavailable') {
    super(503, 'dependency_unavailable');
    this.name = 'IdentityUnavailable';
    this.reason = reason;
  }
}

/** Bootstrap denied: unknown token, used, defeated or already existing membership. Never says which. */
export class BootstrapRefused extends Error {
  constructor() {
    super('bootstrap token refused');
    this.name = 'BootstrapRefused';
  }
}
