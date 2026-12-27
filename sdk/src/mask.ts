import {sdkText} from './strings.ts';
// Central mask of the secret. Nothing that comes out of SDK or CLI (log, --debug, error, describe, env) can contain the entire token.
// Show tokens as `dcpat.…<last four characters>`. Pass any text that may contain a secret through `redact`.

const TOKEN_SHAPE = /dcpat\.[A-Za-z0-9][A-Za-z0-9_.:\-~+/=]{6,}/g;

/** `dcpat.…abcd`. A value that does not look token gets only the last 4 (`…abcd`); empty turns `(vazio)`. */
export function maskToken(token: string | undefined | null): string {
  if (!token) return sdkText.empty;
  const tail = token.length > 8 ? token.slice(-4) : '';
  const prefix = token.startsWith('dcpat.') ? 'dcpat.' : '';
  return `${prefix}…${tail}`;
}

/** It exchanges, in any text, the known secrets and everything that is shaped like a `dcpat.` token for the masked version. */
export function redact(text: string, secrets: readonly (string | undefined | null)[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 8) out = out.split(secret).join(maskToken(secret));
  }
  return out.replace(TOKEN_SHAPE, m => maskToken(m));
}

/** Headers for log: `Authorization` never comes out with value. */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = k.toLowerCase() === 'authorization' ? redactAuthorization(v) : redact(v);
  }
  return out;
}

function redactAuthorization(value: string): string {
  const m = /^(\S+)\s+(.+)$/.exec(value);
  return m ? `${m[1]} ${maskToken(m[2])}` : maskToken(value);
}
