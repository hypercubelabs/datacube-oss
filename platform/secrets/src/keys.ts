// The local vault derives separate encryption and capability signing keys with HKDF from one installation master
// key (DATACUBE_SECRET_KEY, at least 32 bytes encoded in base64). Each key has a distinct purpose.
// Without master key the vault is closed failure (nothing is recorded, nothing is solved).
import { createHash, hkdfSync } from 'node:crypto';

export class SecretsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretsConfigError';
  }
}

export interface KeyEntry {
  /** Public key identifier (16 SHA-256 hex from the master key); it is on the encrypted line to find the right key. */
  id: string;
  /** AES-256-GCM of the values. */
  data: Buffer;
  /** HMAC-SHA256 capabilities. */
  mac: Buffer;
}

export interface Keyring {
  /** Encrypt everything that's recorded and sign all the capabilities. */
  current: KeyEntry;
  /** Old keys, just to decipher what was recorded before rotation. */
  previous: KeyEntry[];
}

const derive = (master: Buffer, info: string): Buffer => Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), info, 32));

export function keyEntryOf(master: Uint8Array): KeyEntry {
  const key = Buffer.from(master);
  if (key.length < 32) throw new SecretsConfigError('a chave mestra dos segredos precisa ter ao menos 32 bytes');
  return { id: createHash('sha256').update(key).digest('hex').slice(0, 16), data: derive(key, 'datacube.secrets.data.v1'), mac: derive(key, 'datacube.secrets.capability.v1') };
}

function decode(name: string, text: string): Buffer {
  const bytes = Buffer.from(text.trim(), 'base64');
  if (bytes.length < 32) throw new SecretsConfigError(`${name} must be a base64-encoded installation secret of at least 32 bytes`);
  return bytes;
}

/**
 * * DATACUBE_SECRET_KEY (required to use the vault) and DATACUBE_SECRET_KEY_PREVIOUS (optional, comma-separated list, to
 * decipher after a rotation). Without the main one returns null: the vault is closed.
 */
export function keyringFromEnv(env: Record<string, string | undefined>): Keyring | null {
  const raw = env.DATACUBE_SECRET_KEY;
  if (!raw) return null;
  const current = keyEntryOf(decode('DATACUBE_SECRET_KEY', raw));
  const previous = (env.DATACUBE_SECRET_KEY_PREVIOUS ?? '').split(',').map(item => item.trim()).filter(Boolean).map(item => keyEntryOf(decode('DATACUBE_SECRET_KEY_PREVIOUS', item)));
  if (previous.some(entry => entry.id === current.id)) throw new SecretsConfigError('DATACUBE_SECRET_KEY_PREVIOUS repete a chave atual');
  return { current, previous };
}

export function findKey(keyring: Keyring, keyId: string): KeyEntry | null {
  return [keyring.current, ...keyring.previous].find(entry => entry.id === keyId) ?? null;
}
