// Encryption of values (AES-256-GCM) and capacity signature (HMAC-SHA256). AAD holds the encrypted text to the reference
// (tenant, workspace, provider, id, revision): moving the line to another reference makes the decipherment fail.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { KeyEntry } from './keys.ts';

export interface SealedRef {
  tenantId: string;
  workspaceId: string;
  provider: string;
  id: string;
  revision: string;
}

const aad = (ref: SealedRef): Buffer => Buffer.from(['datacube.secret.v1', ref.tenantId, ref.workspaceId, ref.provider, ref.id, ref.revision].join('\n'), 'utf8');

export interface Sealed {
  nonce: Buffer;
  /** Encrypted text followed by authentication tag (16 bytes). */
  ciphertext: Buffer;
}

export function seal(key: KeyEntry, ref: SealedRef, value: Uint8Array): Sealed {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key.data, nonce);
  cipher.setAAD(aad(ref));
  const body = Buffer.concat([cipher.update(value), cipher.final()]);
  return { nonce, ciphertext: Buffer.concat([body, cipher.getAuthTag()]) };
}

/** Decipher or returns null (miskey, exchanged reference, tampered data): never distinguishes the reason. */
export function open(key: KeyEntry, ref: SealedRef, sealed: Sealed): Buffer | null {
  if (sealed.nonce.length !== 12 || sealed.ciphertext.length < 17) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key.data, sealed.nonce);
    decipher.setAAD(aad(ref));
    decipher.setAuthTag(sealed.ciphertext.subarray(sealed.ciphertext.length - 16));
    return Buffer.concat([decipher.update(sealed.ciphertext.subarray(0, sealed.ciphertext.length - 16)), decipher.final()]);
  } catch {
    return null;
  }
}

export const sign = (key: KeyEntry, text: string): Buffer => createHmac('sha256', key.mac).update(text).digest();

export function verifySignature(key: KeyEntry, text: string, signature: Buffer): boolean {
  const expected = sign(key, text);
  return signature.length === expected.length && timingSafeEqual(signature, expected);
}
