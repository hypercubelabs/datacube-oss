import { Refusal } from '@datacube/contracts-ts';

// Capture only the necessary filters; never retain the client's Thrift envelope.
export function metadataRequest(request: Record<string, unknown>) {
  const normalized: Record<string, unknown> = {};
  for (const field of ['catalogName', 'schemaName', 'tableName', 'columnName']) {
    const value = request[field];
    if (value == null) continue;
    if (typeof value !== 'string' || value.length > (field === 'catalogName' ? 63 : 256)) throw new Refusal(400, 'invalid_schema');
    normalized[field] = value;
  }
  if (request.tableTypes != null) {
    if (!Array.isArray(request.tableTypes) || request.tableTypes.length > 16 || request.tableTypes.some(value => typeof value !== 'string' || value.length > 32)) throw new Refusal(400, 'invalid_schema');
    normalized.tableTypes = [...new Set(request.tableTypes)];
  }
  return normalized;
}

// LIKE with dynamic programming: maximum 257 * (length + 1) steps.
export function metadataPattern(raw: unknown): (value: string) => boolean {
  if (raw == null) return () => true;
  if (typeof raw !== 'string' || raw.length > 256) throw new Refusal(400, 'invalid_schema');
  const tokens: Array<{ type: 'any' | 'one' | 'literal'; value?: string }> = [];
  const chars = [...raw];
  for (let n = 0; n < chars.length; n++) {
    const c = chars[n]!;
    if (c === '\\') {
      const literal = chars[++n];
      if (literal === undefined) throw new Refusal(400, 'invalid_schema');
      tokens.push({ type: 'literal', value: literal });
    } else tokens.push(c === '%' ? { type: 'any' } : c === '_' ? { type: 'one' } : { type: 'literal', value: c });
  }
  return value => {
    if (value.length > 1024) throw new Refusal(429, 'quota_exceeded');
    const chars = [...value];
    let previous = new Uint8Array(chars.length + 1); previous[0] = 1;
    for (const token of tokens) {
      const next = new Uint8Array(chars.length + 1);
      if (token.type === 'any') next[0] = previous[0]!;
      for (let n = 1; n <= chars.length; n++) next[n] = token.type === 'any' ? (previous[n]! | next[n - 1]!) : previous[n - 1]! && (token.type === 'one' || token.value === chars[n - 1]) ? 1 : 0;
      previous = next;
    }
    return previous[chars.length] === 1;
  };
}
