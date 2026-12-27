// DAT-272 (SET-06): According to local login factor, such as the "Manage MFA" reference with authenticator application (TOTP, RFC 6238:
// HMAC-SHA1, 6 digits, 30 s step, one step tolerance for each side). The secret is born here, it goes encrypted to the database and only
// comes back in clear once, on the registration screen. Recovery codes (10, 80 bit each) are only as SHA-256 and are worth once each.
// Each code accepted saves the step used: the same code (or previous step) is never valid again. Five errors in a row lock the account
// for 15 minutes. None of this goes into log or audit: audit guard only the result and method.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { NO_POLICY, record } from '@datacube/audit';
import type { Database, TenantSession } from '@datacube/db';
import type { IdentityService, VerifiedToken } from '@datacube/identity';
import { AuthError } from './browser-store.ts';

/** Encrypt the authenticator's secret (the key to the installation safe); the reference enters the AAD and holds the text to the account and factor. */
export interface MfaCipher {
  seal(ref: { subjectId: string; factorId: string }, value: Buffer): { keyId: string; nonce: Buffer; ciphertext: Buffer };
  open(ref: { subjectId: string; factorId: string }, sealed: { keyId: string; nonce: Buffer; ciphertext: Buffer }): Buffer | null;
}

export const totpPeriod = 30;
export const totpDigits = 6;
export const maxFailures = 5;
export const lockMinutes = 15;
export const recoveryCodeCount = 10;
const issuer = 'Datacube';
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(bytes: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

/** One-step TOTP code (RFC 6238 over RFC 4226). */
export function totp(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  const binary = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(binary % 10 ** totpDigits).padStart(totpDigits, '0');
}

/** Step accepted (the youngest that beats, within ±1 and above the last used) or null. Compare without leaking time. */
export function matchTotp(secret: Buffer, code: string, nowMs: number, lastStep: number): number | null {
  const current = Math.floor(nowMs / 1000 / totpPeriod);
  let found: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    if (step <= lastStep) continue;
    if (timingSafeEqual(Buffer.from(totp(secret, step)), Buffer.from(code))) found = step;
  }
  return found;
}

const recoveryDigest = (code: string) => createHash('sha256').update(`datacube.mfa.recovery.v1\n${code}`).digest('hex');
/** xxxx-xxxx-xxxx-xxxx on tiny base32 (80 bits). */
export function newRecoveryCode(): string {
  return base32(randomBytes(10)).toLowerCase().match(/.{4}/g)!.join('-');
}
/** Accepts hyphens or spaces, capital or lowercase; returns null if it does not have the form of a recovery code. */
export function normalizeRecovery(input: string): string | null {
  const plain = input.replace(/[\s-]/g, '').toLowerCase();
  return /^[a-z2-7]{16}$/.test(plain) ? plain.match(/.{4}/g)!.join('-') : null;
}

export function otpauthUri(secret: string, email: string): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=${totpDigits}&period=${totpPeriod}`;
}

type Factor = { factor_id: string; state: 'pending' | 'active'; key_id: string; nonce: Buffer; ciphertext: Buffer; recovery_hashes: string[]; last_step: string; failed_count: number; locked_until: Date | null; activated_at: Date | null };
type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; code: string };
const tenant = 'installation';

export function createLocalMfa(db: Database, identity: IdentityService, cipher: MfaCipher | undefined, now: () => number = Date.now) {
  const tx = <T>(fn: (session: TenantSession) => Promise<T>) => db.withTenant(tenant, fn);
  const need = () => { if (!cipher) throw new AuthError(503, 'mfa_unavailable'); return cipher; };
  const principal = (subjectId: string, token: VerifiedToken) => ({ tenantId: tenant, workspaceId: 'default', subjectId, subjectKind: 'human' as const, groups: [], purpose: 'login', sessionExpiresAt: new Date(token.expiresAt * 1000).toISOString() });
  const audit = (s: TenantSession, token: VerifiedToken, operation: string, decision: 'allowed' | 'denied', payload: Record<string, unknown>) =>
    record(s, { principal: principal(token.subject, token), operation, resource: { kind: 'local-account', id: token.subject }, decision, policyVersion: NO_POLICY, requestId: 'local-mfa', payload });
  const factorOf = async (s: TenantSession, subject: string) =>
    (await s.query<Factor>('SELECT * FROM fundacao.local_mfa WHERE tenant_id=$1 AND subject_id=$2 FOR UPDATE', [tenant, subject])).rows[0];
  async function remember(s: TenantSession, token: VerifiedToken) {
    await s.query('DELETE FROM fundacao.mfa_verified_tokens WHERE tenant_id=$1 AND expires_at <= clock_timestamp()', [tenant]);
    await s.query('INSERT INTO fundacao.mfa_verified_tokens (tenant_id, fingerprint, subject_id, expires_at) VALUES ($1,$2,$3,to_timestamp($4)) ON CONFLICT (tenant_id, fingerprint) DO NOTHING',
      [tenant, token.fingerprint, token.subject, token.expiresAt]);
  }

  /**
   * * Checks a code (TOTP 6 digits or recovery code) against the factor locked in the transaction. Error counts for lock
   * and transaction ends normally (counter gets recorded); callers turn the result into refusal after commit.
   */
  async function check(s: TenantSession, token: VerifiedToken, factor: Factor, raw: string, operation: string): Promise<Outcome<{ method: 'totp' | 'recovery'; step?: number; recovery?: string }>> {
    if (factor.locked_until && factor.locked_until.getTime() > now()) {
      await audit(s, token, operation, 'denied', { reason: 'locked' });
      return { ok: false, status: 429, code: 'mfa_locked' };
    }
    let hit: { method: 'totp' | 'recovery'; step?: number; recovery?: string } | null = null;
    if (/^\d{6}$/.test(raw)) {
      const secret = need().open({ subjectId: token.subject, factorId: factor.factor_id }, { keyId: factor.key_id, nonce: factor.nonce, ciphertext: factor.ciphertext });
      if (!secret) throw new AuthError(503, 'mfa_unavailable');
      const step = matchTotp(secret, raw, now(), Number(factor.last_step));
      secret.fill(0);
      if (step !== null) hit = { method: 'totp', step };
    } else if (factor.state === 'active') {
      const code = normalizeRecovery(raw);
      const digest = code ? recoveryDigest(code) : null;
      if (digest && factor.recovery_hashes.includes(digest)) hit = { method: 'recovery', recovery: digest };
    }
    if (!hit) {
      const failures = factor.failed_count + 1, locks = failures >= maxFailures;
      // In the fifth failure then it locks for 15 minutes and zeros the counter (the next round starts from scratch when the lock wins).
      await s.query(`UPDATE fundacao.local_mfa SET failed_count=$3, locked_until=CASE WHEN $4 THEN clock_timestamp() + make_interval(mins => $5) ELSE NULL END WHERE tenant_id=$1 AND subject_id=$2`,
        [tenant, token.subject, locks ? 0 : failures, locks, lockMinutes]);
      await audit(s, token, operation, 'denied', { reason: locks ? 'locked' : 'invalid_code' });
      return { ok: false, status: locks ? 429 : 403, code: locks ? 'mfa_locked' : 'invalid_code' };
    }
    return { ok: true, value: hit };
  }
  const settle = <T>(outcome: Outcome<T>): T => { if (!outcome.ok) throw new AuthError(outcome.status, outcome.code); return outcome.value; };
  const verified = (s: TenantSession, token: VerifiedToken) => identity.resolve(s, token, { scope: 'read', callerKind: 'any', allowDelegation: false });

  return {
    get available() { return cipher !== undefined; },
    /** Does the account have the second active factor? (Used at the end of the login, before opening the session.) */
    async required(token: VerifiedToken): Promise<boolean> {
      return tx(async s => (await s.query("SELECT 1 FROM fundacao.local_mfa WHERE tenant_id=$1 AND subject_id=$2 AND state='active'", [tenant, token.subject])).rows.length > 0);
    },
    async status(token: VerifiedToken) {
      return tx(async s => {
        await verified(s, token);
        const f = (await s.query<{ state: string; activated_at: Date | null; remaining: number }>('SELECT state, activated_at, cardinality(recovery_hashes) AS remaining FROM fundacao.local_mfa WHERE tenant_id=$1 AND subject_id=$2', [tenant, token.subject])).rows[0];
        return { available: cipher !== undefined, enabled: f?.state === 'active', ...(f?.state === 'active' ? { enabledAt: f.activated_at!.toISOString(), recoveryCodesRemaining: Number(f.remaining) } : {}) };
      });
    },
    /** Start (or start again) the registration: the secret comes back clear only here. With active factor, refuses: first hang up with a code. */
    async enroll(token: VerifiedToken) {
      const c = need();
      return tx(async s => {
        await verified(s, token);
        const account = (await s.query<{ email: string }>('SELECT email FROM fundacao.local_accounts WHERE tenant_id=$1 AND subject_id=$2', [tenant, token.subject])).rows[0];
        if (!account) throw new AuthError(403, 'forbidden');
        const current = await factorOf(s, token.subject);
        if (current?.state === 'active') throw new AuthError(409, 'already_configured');
        const secret = randomBytes(20), factorId = randomUUID();
        const sealed = c.seal({ subjectId: token.subject, factorId }, secret);
        await s.query(`INSERT INTO fundacao.local_mfa (tenant_id, subject_id, factor_id, state, key_id, nonce, ciphertext) VALUES ($1,$2,$3,'pending',$4,$5,$6)
          ON CONFLICT (tenant_id, subject_id) DO UPDATE SET factor_id=excluded.factor_id, key_id=excluded.key_id, nonce=excluded.nonce, ciphertext=excluded.ciphertext, recovery_hashes='{}', last_step=0, failed_count=0, locked_until=NULL, created_at=clock_timestamp()
          WHERE local_mfa.state='pending'`, [tenant, token.subject, factorId, sealed.keyId, sealed.nonce, sealed.ciphertext]);
        const text = base32(secret); secret.fill(0);
        return { secret: text, uri: otpauthUri(text, account.email) };
      });
    },
    /** First application code: connects the factor, returns the recovery codes (once) and keeps the current session valid. */
    async confirm(token: VerifiedToken, code: string) {
      const outcome = await tx(async s => {
        await verified(s, token);
        const factor = await factorOf(s, token.subject);
        if (!factor || factor.state !== 'pending') throw new AuthError(409, 'invalid_transition');
        const result = await check(s, token, factor, code, 'identity.mfa.enable');
        if (!result.ok || result.value.method !== 'totp') return result.ok ? { ok: false as const, status: 403, code: 'invalid_code' } : result;
        const codes = Array.from({ length: recoveryCodeCount }, newRecoveryCode);
        await s.query("UPDATE fundacao.local_mfa SET state='active', activated_at=clock_timestamp(), last_step=$3, failed_count=0, locked_until=NULL, recovery_hashes=$4 WHERE tenant_id=$1 AND subject_id=$2",
          [tenant, token.subject, result.value.step, codes.map(recoveryDigest)]);
        await remember(s, token);
        await audit(s, token, 'identity.mfa.enable', 'allowed', { method: 'totp' });
        return { ok: true as const, value: { recoveryCodes: codes } };
      });
      return settle(outcome);
    },
    /** Log in step: Password token only goes true in the API after an accepted code. */
    async verify(token: VerifiedToken, code: string) {
      const outcome = await tx(async s => {
        await identity.resolve(s, token, { scope: 'read', callerKind: 'any', allowDelegation: false, secondFactor: 'pending' });
        const factor = await factorOf(s, token.subject);
        if (!factor || factor.state !== 'active') throw new AuthError(409, 'invalid_transition');
        const result = await check(s, token, factor, code, 'identity.mfa.verify');
        if (!result.ok) return result;
        if (result.value.method === 'totp') await s.query('UPDATE fundacao.local_mfa SET last_step=$3, failed_count=0, locked_until=NULL WHERE tenant_id=$1 AND subject_id=$2', [tenant, token.subject, result.value.step]);
        else await s.query('UPDATE fundacao.local_mfa SET recovery_hashes=array_remove(recovery_hashes,$3), failed_count=0, locked_until=NULL WHERE tenant_id=$1 AND subject_id=$2', [tenant, token.subject, result.value.recovery]);
        await remember(s, token);
        await audit(s, token, 'identity.mfa.verify', 'allowed', { method: result.value.method });
        return { ok: true as const, value: { method: result.value.method } };
      });
      return settle(outcome);
    },
    /** Off with a valid code (app or recovery), in a session that has already passed the second factor. */
    async disable(token: VerifiedToken, code: string) {
      const outcome = await tx(async s => {
        await verified(s, token);
        const factor = await factorOf(s, token.subject);
        if (!factor || factor.state !== 'active') throw new AuthError(409, 'invalid_transition');
        const result = await check(s, token, factor, code, 'identity.mfa.disable');
        if (!result.ok) return result;
        await s.query('DELETE FROM fundacao.local_mfa WHERE tenant_id=$1 AND subject_id=$2', [tenant, token.subject]);
        await s.query('DELETE FROM fundacao.mfa_verified_tokens WHERE tenant_id=$1 AND subject_id=$2', [tenant, token.subject]);
        await audit(s, token, 'identity.mfa.disable', 'allowed', { method: result.value.method });
        return { ok: true as const, value: null };
      });
      return settle(outcome);
    },
    /** Cancel a record that did not finish (the factor never protected the account, so does not ask for code). Active factor is not touched. */
    async cancel(token: VerifiedToken) {
      await tx(async s => {
        await verified(s, token);
        await s.query("DELETE FROM fundacao.local_mfa WHERE tenant_id=$1 AND subject_id=$2 AND state='pending'", [tenant, token.subject]);
      });
    },
  };
}
export type LocalMfa = ReturnType<typeof createLocalMfa>;
