// Public placeholders of the query. This scan only changes the token itself;
// never interprets or changes identifiers, literals or table references.
import { Refusal } from '@datacube/contracts-ts';

const identifier = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const invalid = () => new Refusal(400, 'invalid_schema', [{ field: 'body.sql', reason: 'invalid' }]);

function quoted(sql: string, at: number, quote: string): number {
  let i = at + 1;
  while (i < sql.length) {
    if (sql[i] === quote) { if (sql[i + 1] === quote) { i += 2; continue; } return i + 1; }
    i += 1;
  }
  throw invalid();
}

function blockComment(sql: string, at: number): number {
  let i = at + 2; let depth = 1;
  while (i < sql.length) {
    if (sql[i] === '/' && sql[i + 1] === '*') { depth += 1; i += 2; continue; }
    if (sql[i] === '*' && sql[i + 1] === '/') { depth -= 1; i += 2; if (!depth) return i; continue; }
    i += 1;
  }
  throw invalid();
}

function dollarQuote(sql: string, at: number): string | null {
  const found = /^\$([A-Za-z_][A-Za-z0-9_]{0,63})?\$/.exec(sql.slice(at));
  return found?.[0] ?? null;
}

function nameAt(sql: string, at: number): string | null {
  const found = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(at));
  return found?.[0] ?? null;
}

/** Rewrites `{{name}}` and `:name` to DuckDB's named `$name` binding. `$name` stays unchanged. */
export function parameterizeSql(sql: string, declared: Iterable<string>): { sql: string; names: string[] } {
  const allowed = new Set(declared);
  const used = new Set<string>();
  let out = ''; let i = 0;
  const accept = (name: string) => { if (!allowed.has(name)) throw invalid(); used.add(name); };
  while (i < sql.length) {
    const c = sql[i]!;
    // And'...' has its own reverse bar rules. Refuse is preferable to sweeping its contents as SQL.
    if ((c === 'E' || c === 'e') && sql[i + 1] === "'") throw invalid();
    if (c === "'" || c === '"') { const end = quoted(sql, i, c); out += sql.slice(i, end); i = end; continue; }
    if (c === '-' && sql[i + 1] === '-') { const end = sql.indexOf('\n', i + 2); const next = end < 0 ? sql.length : end; out += sql.slice(i, next); i = next; continue; }
    if (c === '/' && sql[i + 1] === '*') { const end = blockComment(sql, i); out += sql.slice(i, end); i = end; continue; }
    if (c === '$') {
      const delimiter = dollarQuote(sql, i);
      if (delimiter) { const end = sql.indexOf(delimiter, i + delimiter.length); if (end < 0) throw invalid(); const next = end + delimiter.length; out += sql.slice(i, next); i = next; continue; }
      const name = nameAt(sql, i + 1);
      if (!name || !identifier.test(name)) throw invalid();
      accept(name); out += `$${name}`; i += name.length + 1; continue;
    }
    if (c === '{' && sql[i + 1] === '{') {
      const end = sql.indexOf('}}', i + 2); if (end < 0) throw invalid();
      const name = sql.slice(i + 2, end); if (!identifier.test(name)) throw invalid();
      accept(name); out += `$${name}`; i = end + 2; continue;
    }
    if (c === '}' && sql[i + 1] === '}') throw invalid();
    if (c === ':') {
      if (sql[i + 1] === ':') { out += '::'; i += 2; continue; }
      const name = nameAt(sql, i + 1);
      if (!name) { out += c; i += 1; continue; }
      if (!identifier.test(name)) throw invalid();
      accept(name); out += `$${name}`; i += name.length + 1; continue;
    }
    out += c; i += 1;
  }
  return { sql: out, names: [...used] };
}
