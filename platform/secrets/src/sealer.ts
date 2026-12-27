// Encryption of a small value stored outside the secret table (e.g. the secret of the local MFA authenticator, DAT-272 SET-06), with the
// same installation key and the same AES-256-GCM as the vault. AAD takes provider, subject and revision: move the line to another account or
// another factor makes the deciphering fail. No master key returns undefined and who uses closed failure.
import { open, seal } from './crypto.ts';
import { findKey } from './keys.ts';
import type { Keyring } from './keys.ts';

export interface Sealer {
  seal(ref: { subjectId: string; factorId: string }, value: Buffer): { keyId: string; nonce: Buffer; ciphertext: Buffer };
  open(ref: { subjectId: string; factorId: string }, sealed: { keyId: string; nonce: Buffer; ciphertext: Buffer }): Buffer | null;
}

export function sealerOf(keyring: Keyring | null, scope: { tenantId: string; workspaceId: string; provider: string }): Sealer | undefined {
  if (!keyring) return undefined;
  const refOf = (ref: { subjectId: string; factorId: string }) => ({ ...scope, id: ref.subjectId, revision: ref.factorId });
  return {
    seal(ref, value) { const sealed = seal(keyring.current, refOf(ref), value); return { keyId: keyring.current.id, ...sealed }; },
    open(ref, sealed) { const key = findKey(keyring, sealed.keyId); return key ? open(key, refOf(ref), { nonce: sealed.nonce, ciphertext: sealed.ciphertext }) : null; },
  };
}
