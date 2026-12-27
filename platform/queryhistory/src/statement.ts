// Type of command (Query History, DAT-263) and source (Source filter).
// The type exits the first palavra-chave of SQL executed, after comments, spaces and opening brackets.
// Same reference list (contracts/src/queryhistory.mjs); what is not in it is OTHER.
export const queryHistoryStatementTypes = ['ALTER', 'ANALYZE', 'CALL', 'COPY', 'CREATE', 'DELETE', 'DESCRIBE', 'DROP', 'EXPLAIN', 'GRANT', 'INSERT', 'MERGE', 'OPTIMIZE', 'OTHER', 'REFRESH', 'REPLACE', 'REVOKE', 'SELECT', 'SET', 'SHOW', 'TRUNCATE', 'UPDATE', 'USE'] as const;
export type QueryHistoryStatementType = (typeof queryHistoryStatementTypes)[number];
/** query: Saved query (Workspace file); alert: evaluation or alert preview. */
export const queryHistorySources = ['query', 'alert'] as const;
export type QueryHistorySource = (typeof queryHistorySources)[number];

// Reading forms that DuckDB accepts besides SELECT (FROM first, VALUES, TABLE, SUMMARIZE, PIVOT) and WITH count as SELECT.
const AS_SELECT = new Set(['WITH', 'FROM', 'VALUES', 'TABLE', 'SUMMARIZE', 'PIVOT', 'UNPIVOT']);
const KNOWN = new Set<string>(queryHistoryStatementTypes);

export function statementType(sql: string): QueryHistoryStatementType {
  let text = String(sql);
  for (let guard = 0; guard < 1000; guard += 1) {
    text = text.replace(/^[\s(]+/, '');
    if (text.startsWith('--')) { const end = text.indexOf('\n'); text = end < 0 ? '' : text.slice(end + 1); continue; }
    if (text.startsWith('/*')) { const end = text.indexOf('*/'); text = end < 0 ? '' : text.slice(end + 2); continue; }
    break;
  }
  const word = /^[A-Za-z]+/.exec(text)?.[0]?.toUpperCase() ?? '';
  if (AS_SELECT.has(word)) return 'SELECT';
  if (word === 'DESC') return 'DESCRIBE';
  return KNOWN.has(word) ? word as QueryHistoryStatementType : 'OTHER';
}
