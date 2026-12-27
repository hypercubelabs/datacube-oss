import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { Refusal } from '@datacube/contracts-ts';

// Encrypted cursor: neither id nor moment of a hidden line is in the client.
export function cursorCodec(secret: Uint8Array) {
  if (secret.byteLength < 32) throw new Error('queryhistory_cursor_key_too_short');
  const key = Buffer.from(hkdfSync('sha256', secret, '', 'datacube/queryhistory/cursor/v1', 32));
  return {
    encode(position: string, binding: string): string {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(Buffer.from(binding));
      const data = Buffer.concat([cipher.update(position, 'utf8'), cipher.final()]);
      return `qh1.${Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url')}`;
    },
    decode(cursor: string, binding: string): string {
      try {
        if (cursor.length > 2048 || !/^qh1\.[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
        const data = Buffer.from(cursor.slice(4), 'base64url');
        if (data.length < 29 || data.toString('base64url') !== cursor.slice(4)) throw new Error();
        const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
        decipher.setAAD(Buffer.from(binding));
        decipher.setAuthTag(data.subarray(12, 28));
        return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
      } catch {
        throw new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
      }
    },
  };
}
