// Secret writing before any recording (log, span, attribute). SEC-11.
// Three layers, from the strongest to the weakest:
//   1. known secret values of the process (registerSecret): literal exchange, in any context;
//   2. sensitive key (password, token, authorization...): the whole value goes away, whatever the format;
//   3. recognizable forms in text (Bearer, JWT, URL with password, key=value, provider key prefixes).
// Assured limit: a random secret, no keyname around and that the process has never registered, is
// not detectable by default. So the code never writes entire headers/bodys: only what is in a list of allowed.

export const REDACTED = '[REDACTED]';
const maxText = 4096;
const streamChunk = 16_384;
const maxDepth = 6;

// Comparison of normalized name (lowcase, letters and digits only): "X-Api-Key", "api_key" and "apiKey" have seen "xapikey"/"apikey".
const sensitiveKeyParts = [
  'password', 'passwd', 'passphrase', 'pwd', 'secret', 'token', 'apikey', 'accesskey', 'privatekey', 'secretkey', 'signingkey',
  'encryptionkey', 'authorization', 'proxyauthorization', 'authtoken', 'cookie', 'credential', 'signature', 'bearer', 'csrf', 'jwt',
  'sessionid', 'connectionstring', 'databaseurl', 'dsn',
];

// Keys completed in KEY (DATACUBE_POLICY_KEY, DATACUBE_CURSOR_KEY, policyKey, cursor-key): "key" alone or stuck to
// a tiny word (monkey) is not, not to hide common fields; SECRET, TOKEN and PASSWORD at the end already enter the list above.
const keyAfterSeparator = /[^A-Za-z0-9]key$/i;
const keyInCamelCase = /[a-z0-9]Key$/;

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalized === 'pass' || sensitiveKeyParts.some(part => normalized.includes(part))) return true;
  return keyAfterSeparator.test(key) || keyInCamelCase.test(key);
}

// ---- 1. known secrets of the case --------------------------------------------------------------------

// Two sets: the secrets of the process (environment and files; stay to the end) and the TEMPORARY (access token, STS credentials), which
// arrive all the time and have validity: they leave alone when they win (ttlMs). Secret VALID AINDA is never discarded to make space: o
// record grows up to a hard limit and above it, the record is RECUSADO (registerSecret returns false) and who emits the closed failure secret,
// instead of delivering a value that the writing would not recognize. Each log line scans all values (measured: ~12 ms per line with 40 thousand).
const known = new Set<string>();
const temporary = new Map<string, number>();
let sortedKnown: string[] | undefined;
let nextExpiry = Infinity;
const minSecretLength = 6;
/** Hard limit of temporary variants recorded at the same time (each secret occupies up to 3). The losers do not count. */
export const maxTemporarySecrets = 40_000;

function pruneTemporary(now: number): void {
  nextExpiry = Infinity;
  for (const [value, expiresAt] of temporary) {
    if (expiresAt <= now) {
      temporary.delete(value);
      sortedKnown = undefined;
    } else if (expiresAt < nextExpiry) nextExpiry = expiresAt;
  }
}

function knownByLength(): string[] {
  if (nextExpiry <= Date.now()) pruneTemporary(Date.now());
  sortedKnown ??= [...new Set([...known, ...temporary.keys()])].sort((a, b) => b.length - a.length);
  return sortedKnown;
}

/** The forms in which a value can appear in a text: literal, URL-encoded and escaped in JSON. */
function variantsOf(value: string): string[] {
  const out = [value];
  const encoded = encodeURIComponent(value);
  if (encoded !== value) out.push(encoded);
  const json = JSON.stringify(value).slice(1, -1);
  if (json !== value) out.push(json);
  return out;
}

/** The value and what most of it needs to be written: the password of a URL with credentials (postgres://user:passenha@host/db), also decoded. */
function secretForms(trimmed: string): string[] {
  const forms = variantsOf(trimmed);
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:([^\s@/]+)@/i.exec(trimmed);
  if (match) {
    const password = match[1]!;
    if (password.length >= minSecretLength) {
      forms.push(...variantsOf(password));
      try {
        forms.push(...variantsOf(decodeURIComponent(password)));
      } catch {
        // password with % that is not escape: already registered as came.
      }
    }
  }
  return forms;
}

function pruneIfDue(): void {
  const now = Date.now();
  if (nextExpiry <= now) pruneTemporary(now);
}

/**
 * * Is there room to register more `entries` temporary variants? Who issues a temporary secret question before (a secret of STS occupies up to
 * 6) and refuses the issue if there is not, so as not to spend the call to the source service.
 */
export function hasTemporaryRoom(entries = 6): boolean {
  pruneIfDue();
  return temporary.size + entries <= maxTemporarySecrets;
}

/** How many temporary variants are registered now (the expired ones don't count). For testing and diagnosis. */
export function temporarySecretCount(): number {
  pruneTemporary(Date.now());
  return temporary.size;
}

export interface RegisterOptions {
  /**
   * * Validity of the record, in ms. Secret that changes all the time (access token, temporary STS credentials) must pass the ttl: after it the
   * record leaves. Without ttl the secret stays until the end of the process.
   */
  ttlMs?: number;
}

/**
 * * Registers a secret value: any literal occurrence (also URL-encoded or escape in JSON) turns [REDACTED]. Return
 * false Only when it is a temporary secret and the record is on the hard limit (nothing is recorded or discarded): whoever issued the
 * value must refuse the issue (closed failure). Too short value to be registered account as recorded.
 */
export function registerSecret(value: string | undefined | null, options: RegisterOptions = {}): boolean {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (trimmed.length < minSecretLength) return true;
  const forms = [...new Set(secretForms(trimmed))];
  const ttlMs = options.ttlMs;
  if (ttlMs === undefined) {
    sortedKnown = undefined;
    for (const form of forms) known.add(form);
    return true;
  }
  pruneIfDue();
  const added = forms.filter(form => !known.has(form) && !temporary.has(form)).length;
  if (temporary.size + added > maxTemporarySecrets) return false;
  const expiresAt = Date.now() + ttlMs;
  sortedKnown = undefined;
  for (const form of forms) {
    if (known.has(form)) continue;
    temporary.set(form, Math.max(temporary.get(form) ?? 0, expiresAt)); // re-record only renews validity, never shortens it
  }
  nextExpiry = Math.min(nextExpiry, expiresAt);
  return true;
}

export function clearRegisteredSecrets(): void {
  sortedKnown = undefined;
  nextExpiry = Infinity;
  known.clear();
  temporary.clear();
}

/**
 * * Registers the environment secrets: variables with sensitive name and the contents of the files pointed by
 * `<NOME>_FILE`. Called once at process startup before any log.
 */
export function registerSecretsFromEnvironment(env: NodeJS.ProcessEnv, readFile: (path: string) => string | undefined): number {
  const before = known.size;
  for (const [name, value] of Object.entries(env)) {
    if (!value) continue;
    if (name.endsWith('_FILE')) {
      if (isSensitiveKey(name.slice(0, -5))) {
        try {
          registerSecret(readFile(value));
        } catch {
          // unreadable file: nothing to record; whoever needs it fails on their own.
        }
      }
    } else if (isSensitiveKey(name)) {
      registerSecret(value);
    }
  }
  return known.size - before;
}

// ---- 3. recognizable forms ---------------------------------------------------------------------------------
//
// All expressions have LIMITADAS repetitions and none have nested quantifiers on the same character class:
// text comes from outside (URLs, error messages) and an expression like /[a-z]*(pass)[a-z]*=/ takes minutes
// in a line "pass-pass-pass-...". So the key is captured with up to 64 characters and the decision "is sensitive?" is
// a function (isSensitiveKey), not part of the expression.

type Replacer = string | ((substring: string, ...groups: string[]) => string);

const keyedValue = /([A-Za-z0-9_.-]{1,64})(\s*[=:]\s*)(?!\[REDACTED\])(?:"[^"\n]{0,8192}"|'[^'\n]{0,8192}'|["']?[^\s&;,)"'\]}]{1,8192})/g;
const jsonPair = /("([A-Za-z0-9_.-]{1,64})"\s*:\s*)"(?:[^"\\]|\\.){0,8192}"/g;

const patterns: Array<[RegExp, Replacer]> = [
  // OpenSharing file capacity, including when it appears outside a ticket/url key.
  [/\bdcsf1\.[A-Za-z0-9_-]{1,3500}\.[A-Za-z0-9_-]{43}/g, REDACTED],
  [/\bdcsra1\.[A-Za-z0-9_-]{1,3500}\.[A-Za-z0-9_-]{43}/g, REDACTED],
  [/\bdcpat\.[A-Za-z0-9_-]{2,171}\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.[A-Za-z0-9_-]{43}/gi, REDACTED],
  // Private key PEM in one piece.
  [/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{0,16384}?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g, REDACTED],
  // Esensitive HTTP header line: the rest of the line disappears (scheme + token).
  [/\b((?:proxy-)?authorization|set-cookie|cookie|x-api-key|x-auth-token|x-amz-security-token)(\s*[:=]\s*)[^\r\n]*/gi, `$1$2${REDACTED}`],
  // JSON: "key": "value" with a sensitive name.
  [jsonPair, (match, prefix, key) => (isSensitiveKey(key) ? `${prefix}"${REDACTED}"` : match)],
  // key=value and key: value, with simples/duplas quotes or without quotation marks (up to space, &, ; , )).
  [keyedValue, (match, key, separator) => (isSensitiveKey(key) ? `${key}${separator}${REDACTED}` : match)],
  // URL with credentials: schema://user:senha@host.
  [/\b([a-z][a-z0-9+.-]{0,31}:\/\/[^\s/:@]{0,256}:)[^\s@/]{1,512}@/gi, `$1${REDACTED}@`],
  // HTTP authentication schemes.
  [/\b(Bearer|Basic|Digest|Negotiate)\s+[A-Za-z0-9._~+/=-]{8,4096}/gi, `$1 ${REDACTED}`],
  // JWT.
  [/\beyJ[A-Za-z0-9_-]{8,2048}\.[A-Za-z0-9_-]{8,2048}\.[A-Za-z0-9_-]{8,2048}/g, REDACTED],
  // Recognize common provider key prefixes.
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,256}|\bgithub_pat_[A-Za-z0-9_]{20,256}|\bxox[abprs]-[A-Za-z0-9-]{10,256}|\bAKIA[0-9A-Z]{16}\b|\bsk-[A-Za-z0-9_-]{20,256}|\bAIza[0-9A-Za-z_-]{35}/g, REDACTED],
];

function scrub(text: string): string {
  let out = text;
  // Known secrets, the longest first (a whole URL before the password it contains).
  for (const secret of knownByLength()) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED);
  }
  for (const [pattern, replacement] of patterns) out = out.replace(pattern, replacement as string);
  return out;
}

/** Redicates a short text (log field, span attribute): above 4 KiB the surplus is cut. */
export function redactText(text: string): string {
  return scrub(text.length > maxText ? `${text.slice(0, maxText)}...[truncado]` : text);
}

/** Content of the product limited by the contract, without truncation or sharing secrets at the border of Chunks. */
export function redactContent(text: string): string {
  if(text.length>131072)throw new RangeError('content above the writing limit');
  return scrub(text);
}

/**
 * * Redicates a text of any size (full log line, written in stdout) without cutting it. Processes it into
 * pieces to limit the cost of regular expressions; a secret exactly over the border of two pieces is not seen.
 */
export function redactStream(text: string): string {
  if (text.length <= streamChunk) return scrub(text);
  let out = '';
  for (let i = 0; i < text.length; i += streamChunk) out += scrub(text.slice(i, i + streamChunk));
  return out;
}

// ---- SQL ------------------------------------------------------------------------------------------------------

/**
 * * Remove all literals from an SQL text before it goes to a span or log: strings ('...', E'...', $$...$$), numbers
 * and comments have seen `?`/space. Placeholders ($1) and identifiers (including "in between quotes") remain.
 * Unclosed literal consumes until the end of the text (closed failure).
 */
export function redactSql(sql: string): string {
  const n = sql.length;
  let out = '';
  let i = 0;
  const isWord = (ch: string | undefined): boolean => ch !== undefined && /[\w$\u0080-￿]/.test(ch);
  while (i < n) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      while (i < n && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (c === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2; } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2; } else i++;
      }
      out += ' ';
      continue;
    }
    if (c === "'") {
      // And'...' accepts reverse bar as escape; in the others, only '' escapes the quote.
      const prev = sql[i - 1];
      const escapes = (prev === 'E' || prev === 'e') && !isWord(sql[i - 2]);
      i++;
      while (i < n) {
        if (escapes && sql[i] === '\\') { i += 2; continue; }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      out += '?';
      continue;
    }
    if (c === '$') {
      const tag = /^\$(?:[A-Za-z_\u0080-￿][\w\u0080-￿]*)?\$/.exec(sql.slice(i, i + 130));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end < 0 ? n : end + tag[0].length;
        out += '?';
        continue;
      }
      // Placeholder $1: Copy.
      out += c;
      i++;
      continue;
    }
    if (c === '"') {
      // Quote identifier: copy (with "exhaust").
      out += c;
      i++;
      while (i < n) {
        out += sql[i]!;
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') { out += '"'; i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (c >= '0' && c <= '9' && !isWord(sql[i - 1]) && sql[i - 1] !== '.') {
      i++;
      while (i < n && /[\w.]/.test(sql[i]!)) i++;
      out += '?';
      continue;
    }
    out += c;
    i++;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, maxText);
}

// ---- Structured values ------------------------------------------------------------------------------------

export function redactError(error: unknown): { name: string; message: string } {
  if (error instanceof Error) return { name: error.name, message: redactText(error.message) };
  if (typeof error === 'string') return { name: 'string', message: redactText(error) };
  return { name: typeof error, message: '' };
}

/** Redicates an arbitrary value (object, list, Error, text) with the optional key name hint where it is. */
export function redactValue(value: unknown, key?: string, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (key !== undefined && valueFreeContainers.has(key.toLowerCase()) && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.keys(value).slice(0, 50).map(name => [name.slice(0, 64), REDACTED]));
  }
  // An entire `headers` field is never recorded as it came: only the list of allowed (even pickSafeHeaders criterion).
  if (key !== undefined && headerContainers.has(key.toLowerCase()) && value !== null && typeof value === 'object' && !Array.isArray(value)) return pickSafeHeaders(value as Record<string, unknown>);
  if (key !== undefined && isSensitiveKey(key) && value !== null && value !== undefined && typeof value !== 'number' && typeof value !== 'boolean') return REDACTED;
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean' || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return '[omitido]';
  if (value instanceof Error) return redactError(value);
  if (value instanceof Uint8Array) return '[binário]';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    if (depth >= maxDepth) return '[profundo]';
    seen.add(value);
    if (Array.isArray(value)) return value.slice(0, 100).map(item => redactValue(item, key, depth + 1, seen));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value).slice(0, 100)) out[k] = redactValue(v, k, depth + 1, seen);
    return out;
  }
  return '[omitido]';
}

export function redactFields(fields: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields ?? {})) out[key] = redactValue(value, key);
  return out;
}

const headerContainers = new Set(['headers', 'requestheaders', 'responseheaders', 'rawheaders']);
// Query, parameters and body of a request: only the NOMES of the fields are recorded, never the values.
const valueFreeContainers = new Set(['query', 'querystring', 'params', 'body', 'payload']);

// Headers that can appear in log/span. Any other one is never recorded (nor written: simply missing).
const safeHeaders = new Set(['user-agent', 'content-type', 'content-length', 'accept', 'x-request-id', 'traceparent', 'host']);

export function pickSafeHeaders(headers: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of safeHeaders) {
    const raw = headers[name];
    const value = Array.isArray(raw) ? raw.join(',') : raw;
    if (typeof value === 'string') out[name] = redactText(value);
  }
  return out;
}

/**
 * * Names (never values) of the parameters of the query of a URL, without repetition, no more than 20, each with up to 64 characters and
 * written. It is all that telemetry records from the query.
 */
export function queryParameterNames(raw: string): string[] {
  const hash = raw.indexOf('#');
  const base = hash < 0 ? raw : raw.slice(0, hash);
  const q = base.indexOf('?');
  if (q < 0) return [];
  const names = new Set<string>();
  for (const pair of base.slice(q + 1, q + 1 + 4096).split('&')) {
    if (names.size >= 20) break;
    const eq = pair.indexOf('=');
    let name = eq < 0 ? pair : pair.slice(0, eq);
    if (!name) continue;
    try {
      name = decodeURIComponent(name);
    } catch {
      // invalid % name: use as it came.
    }
    names.add(redactText(name.slice(0, 64)));
  }
  return [...names];
}
