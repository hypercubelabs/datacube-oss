// Tables cited by NOME in SQL (DAT-55), as in the reference: `catalog.schema.tabela`, `schema.tabela` or `tabela` (relative to the editor's context).
// The server finds the references (after FROM and JOIN, including comma separated lists), solves each by catalog and rewrites the name for the internal identifier
// dataset (`"<id>"`) only in the text you run; the saved and displayed text to the user continues with the names. It is not a full SQL parser: it is a token analyzer that ignores
// literal, comments, CTE names, table functions (`read_csv(...)`), `EXTRACT(x FROM y)`/`SUBSTRING(x FROM n)` and subconsultations (whose tables he finds while going through everything).

interface Token { type: 'word' | 'id' | 'str' | 'num' | 'p'; value: string; start: number; end: number }

export interface TableReference {
  /** Parts of the name: without quotation marks they have become tiny; in quotes they are as they are. */
  parts: string[];
  /** Only one part, in quotation marks (may be an already declared internal identifier). */
  quotedSingle: boolean;
  start: number;
  end: number;
  /** Only in the explicit mode of the metric compiler. */
  call?: { start:number; end:number };
}

export function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i += 1; continue; }
    if (c === '/' && sql[i + 1] === '*') {
      let depth=1;i+=2;
      while(i<sql.length&&depth){if(sql[i]==='/'&&sql[i+1]==='*'){depth++;i+=2;}else if(sql[i]==='*'&&sql[i+1]==='/'){depth--;i+=2;}else i++;}
      continue;
    }
    if(c==='$'){
      const delimiter=/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))?.[0];
      if(delimiter){const end=sql.indexOf(delimiter,i+delimiter.length),next=end<0?sql.length:end+delimiter.length;tokens.push({type:'str',value:sql.slice(i+delimiter.length,end<0?sql.length:end),start:i,end:next});i=next;continue;}
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      let value = '';
      while (j < sql.length) {
        // DuckDB E'...' allows escapes; escaped quotation marks do not close the literal.
        if(c==="'"&&i>0&&/[eE]/.test(sql[i-1]!)&&(i<2||!/[A-Za-z0-9_$]/.test(sql[i-2]!))&&sql[j]==='\\'){value+=sql.slice(j,j+2);j+=2;continue;}
        if (sql[j] === c) {
          if (sql[j + 1] === c) { value += c; j += 2; continue; }
          break;
        }
        value += sql[j]; j += 1;
      }
      tokens.push({ type: c === "'" ? 'str' : 'id', value, start: i, end: Math.min(j + 1, sql.length) });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_$]/.test(sql[j]!)) j += 1;
      tokens.push({ type: 'word', value: sql.slice(i, j), start: i, end: j });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < sql.length && /[0-9A-Za-z_.]/.test(sql[j]!)) j += 1;
      tokens.push({ type: 'num', value: sql.slice(i, j), start: i, end: j });
      i = j;
      continue;
    }
    tokens.push({ type: 'p', value: c, start: i, end: i + 1 });
    i += 1;
  }
  return tokens;
}

const notAlias = new Set(['WHERE', 'GROUP', 'ORDER', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'ON', 'USING', 'LIMIT', 'UNION', 'EXCEPT', 'INTERSECT', 'HAVING', 'WINDOW', 'QUALIFY', 'NATURAL', 'OFFSET', 'FETCH', 'TABLESAMPLE', 'SELECT', 'WITH', 'LATERAL', 'PIVOT', 'UNPIVOT', 'ANTI', 'SEMI', 'ASOF', 'POSITIONAL', 'OUTER', 'FROM', 'AS']);
const subqueryStart = new Set(['SELECT', 'WITH', 'FROM', 'TABLE', 'VALUES']);
const upper = (token: Token | undefined): string => (token && token.type === 'word' ? token.value.toUpperCase() : '');

/** References to tables by name, in the order of text, without CTE (`WITH x AS (...)`) and without those that are called function. */
export function findTableReferences(sql: string, options:{includeTableFunctions?:boolean}={}): TableReference[] {
  const tokens = tokenize(sql);
  const ctes = new Set<string>();
  tokens.forEach((token, index) => {
    if ((token.type === 'word' || token.type === 'id') && upper(tokens[index + 1]) === 'AS' && tokens[index + 2]?.value === '(' && tokens[index + 2]?.type === 'p') ctes.add(token.type === 'word' ? token.value.toLowerCase() : token.value);
  });
  // Stack of parentheses: guard the index of the first token from within, to know if the parentheses is a subconsultation or function argument.
  const stack: number[] = [];
  const references: TableReference[] = [];
  /** Index after parenthesis that closes what opens in `at`. */
  const skipParens = (at: number): number => {
    let depth = 0;
    for (let k = at; k < tokens.length; k += 1) {
      if (tokens[k]!.type !== 'p') continue;
      if (tokens[k]!.value === '(') depth += 1;
      else if (tokens[k]!.value === ')' && --depth === 0) return k + 1;
    }
    return tokens.length;
  };
  const readReference = (from: number): { reference: TableReference | null; next: number } => {
    const first = tokens[from];
    if (!first || (first.type !== 'word' && first.type !== 'id') || notAlias.has(upper(first)) && first.type === 'word') return { reference: null, next: from };
    const parts = [first.type === 'word' ? first.value.toLowerCase() : first.value];
    let last = first;
    let at = from + 1;
    while (tokens[at]?.value === '.' && tokens[at]?.type === 'p' && (tokens[at + 1]?.type === 'word' || tokens[at + 1]?.type === 'id')) {
      const part = tokens[at + 1]!;
      parts.push(part.type === 'word' ? part.value.toLowerCase() : part.value);
      last = part;
      at += 2;
    }
    // Table function call (read_csv(...), generate_series(...)): is not catalogue table.
    if (tokens[at]?.value === '(' && tokens[at]?.type === 'p') {
      const next=skipParens(at),closing=tokens[next-1];
      if(options.includeTableFunctions&&closing?.value===')')return {reference:{parts,quotedSingle:parts.length===1&&first.type==='id',start:first.start,end:last.end,call:{start:tokens[at]!.start,end:closing.end}},next};
      return {reference:null,next};
    }
    if (parts.length === 1 && ctes.has(parts[0]!)) return { reference: null, next: at };
    return { reference: { parts, quotedSingle: parts.length === 1 && first.type === 'id', start: first.start, end: last.end }, next: at };
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.type === 'p' && token.value === '(') { stack.push(index + 1); continue; }
    if (token.type === 'p' && token.value === ')') { stack.pop(); continue; }
    const keyword = upper(token);
    if (keyword !== 'FROM' && keyword !== 'JOIN') continue;
    const inner = stack.length ? upper(tokens[stack[stack.length - 1]!]) : '';
    // FROM within function argument (EXTRACT(year FROM d)) is not data source.
    if (stack.length && !subqueryStart.has(inner)) continue;
    let at = index + 1;
    for (;;) {
      const { reference, next } = readReference(at);
      if (reference) references.push(reference);
      at = next;
      // By the way: `AS nome` or `nome`.
      if (upper(tokens[at]) === 'AS' && (tokens[at + 1]?.type === 'word' || tokens[at + 1]?.type === 'id')) at += 2;
      else if ((tokens[at]?.type === 'word' && !notAlias.has(upper(tokens[at]))) || tokens[at]?.type === 'id') at += 1;
      // List of alias columns: `AS g(x, y)`.
      if (tokens[at]?.value === '(' && tokens[at]?.type === 'p' && at > 0 && (tokens[at - 1]?.type === 'word' || tokens[at - 1]?.type === 'id')) at = skipParens(at);
      if (keyword === 'FROM' && tokens[at]?.value === ',' && tokens[at]?.type === 'p') { at += 1; continue; }
      break;
    }
  }
  return references;
}

/** Replace each stretch with `"<id>"`, backwards and forwards (the displacements continue to be valid). */
export function rewriteReferences(sql: string, replacements: Array<{ start: number; end: number; datasetId: string }>): string {
  let result = sql;
  for (const item of [...replacements].sort((a, b) => b.start - a.start)) result = `${result.slice(0, item.start)}"${item.datasetId}"${result.slice(item.end)}`;
  return result;
}
