// Convert HiveQL backtick-quoted identifiers such as `schema`.`table` for the SQL gateway (DAT-279, CMP-02 and CMP-03).
// Apache Hive JDBC reports a backtick via getIdentifierQuoteString, which Tableau uses. PyHive sends USE `database`
// and dbt-hive macros quote schemas and tables this way. The warehouse uses double quotes.
// Convert `a``b` to "a`b" and double any embedded double quotes. Preserve string literals, double-quoted identifiers,
// comments and all other SQL for normal validation and execution.
export function hiveQuotedIdentifiers(sql: string): string {
  let out = '', n = 0;
  while (n < sql.length) {
    const c = sql[n]!;
    if (c === "'" || c === '"') {
      // Text or name already quoted: Copy until closing (the folded quote is the escape of SQL).
      let end = n + 1;
      for (;;) {
        if (end >= sql.length) { end = sql.length; break; }
        if (sql[end] === c) { if (sql[end + 1] === c) { end += 2; continue; } end += 1; break; }
        end += 1;
      }
      out += sql.slice(n, end); n = end; continue;
    }
    if (c === '-' && sql[n + 1] === '-') { const end = sql.indexOf('\n', n); const stop = end < 0 ? sql.length : end; out += sql.slice(n, stop); n = stop; continue; }
    if (c === '/' && sql[n + 1] === '*') { const end = sql.indexOf('*/', n + 2); const stop = end < 0 ? sql.length : end + 2; out += sql.slice(n, stop); n = stop; continue; }
    if (c === '`') {
      let name = '', end = n + 1, closed = false;
      while (end < sql.length) {
        if (sql[end] === '`') { if (sql[end + 1] === '`') { name += '`'; end += 2; continue; } closed = true; end += 1; break; }
        name += sql[end]; end += 1;
      }
      // Unclosed crease stays as it came: the engine refuses SQL, without rewriting guessed.
      if (!closed) { out += sql.slice(n); break; }
      out += '"' + name.replace(/"/g, '""') + '"'; n = end; continue;
    }
    out += c; n += 1;
  }
  return out;
}

// The SQL from the first word without the spaces and comments of the beginning (DAT-279, CMP-02): dbt opens each query with
// /* {"app": "dbt", ...} */ and BI tools mark theirs like this. It only serves to recognize the instruction (SELECT or WITH);
// SQL that runs follows with comments. Unclosed comment returns '' (the instruction is not recognized).
export function withoutLeadingComments(sql: string): string {
  let n = 0;
  for (;;) {
    while (n < sql.length && /\s/.test(sql[n]!)) n += 1;
    if (sql.startsWith('--', n)) { const end = sql.indexOf('\n', n); if (end < 0) return ''; n = end + 1; continue; }
    if (sql.startsWith('/*', n)) { const end = sql.indexOf('*/', n + 2); if (end < 0) return ''; n = end + 2; continue; }
    return sql.slice(n);
  }
}
