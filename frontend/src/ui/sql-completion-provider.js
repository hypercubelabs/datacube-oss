import {catalogCompletions,sqlCompletionContext} from '../services/sql-completion.js';
import {catalogApi} from '../services/catalog-api.js';
import {sessionInfo} from '../core/session-info.js';
import {SQL_COMPLETION as t} from '../core/sql-completion-strings.js';

const keywords = [
  'SELECT', 'DISTINCT', 'FROM', 'AS', 'WHERE', 'JOIN', 'LEFT JOIN', 'RIGHT JOIN',
  'INNER JOIN', 'CROSS JOIN', 'ON', 'AND', 'OR', 'IN', 'IS NULL', 'LIKE',
  'GROUP BY', 'HAVING', 'ORDER BY', 'ASC', 'DESC', 'LIMIT', 'OFFSET',
  'WITH', 'UNION ALL', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'OVER', 'PARTITION BY',
];
const functions = [
  'AVG', 'COALESCE', 'CONCAT', 'COUNT', 'DATE_PART', 'DATE_TRUNC', 'EXTRACT',
  'LENGTH', 'LOWER', 'MAX', 'MIN', 'NULLIF', 'REPLACE', 'ROUND', 'ROW_NUMBER',
  'STRING_AGG', 'SUBSTRING', 'SUM', 'TRIM', 'TRY_CAST', 'UPPER',
];
const afterSpace = new Set(['SELECT', 'DISTINCT', 'FROM', 'JOIN', 'WHERE', 'ON', 'AND', 'OR', 'BY', 'HAVING']);
const identity = () => {
  const s = sessionInfo.get();
  return s.subjectId && s.tenantId && s.workspaceId ? JSON.stringify([s.tenantId,s.workspaceId,s.subjectId,s.groups]) : '';
};
function bounded(read, signal, fallback) {
  if (signal.aborted) return Promise.resolve(fallback);
  return new Promise(resolve => {
    const abort = () => resolve(fallback);
    signal.addEventListener('abort', abort, {once:true});
    Promise.resolve().then(() => read(signal)).then(resolve, abort)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}

export function registerSqlCompletions(monaco,{resourceForModel,snippets,api=catalogApi}){
  const pending = new WeakMap();
  const kind = monaco.languages.CompletionItemKind;
  return monaco.languages.registerCompletionItemProvider('sql',{triggerCharacters:['.', ' '],async provideCompletionItems(model,position,trigger,token){
    pending.get(model)?.abort();
    const controller = new AbortController(), signal = controller.signal;
    pending.set(model,controller);
    const subscription = token?.onCancellationRequested?.(() => controller.abort());
    const sql = model.getValue(), offset = model.getOffsetAt(position), version = model.getVersionId();
    const resource = resourceForModel(model), scope = identity();
    const context = resource?.remote?.context, stamp = JSON.stringify(context);
    const valid = () => {
      const current = resourceForModel(model);
      return !signal.aborted && !token?.isCancellationRequested && !model.isDisposed?.() &&
        model.getVersionId() === version && identity() === scope && current?.id === resource?.id &&
        JSON.stringify(current?.remote?.context) === stamp;
    };
    try {
      const c = sqlCompletionContext(sql,offset);
      if (!c || (trigger?.triggerCharacter === ' ' && !afterSpace.has(c.previousKeyword))) return {suggestions:[]};

      const start = model.getPositionAt(c.start), end = model.getPositionAt(c.end);
      const range = {startLineNumber:start.lineNumber,startColumn:start.column,endLineNumber:end.lineNumber,endColumn:end.column};
      const local = c.qualifiers.length || c.quoted ? [] : [
        ...keywords.map(label => ({label,kind:kind.Keyword,insertText:label,range})),
        ...(!c.tablePosition ? functions.map(label => ({label,kind:kind.Function,insertText:label,range})) : []),
      ];
      if (!scope || resource?.type !== 'Query') return {suggestions:valid()?local:[]};

      const remote = new AbortController();
      const stop = () => remote.abort();
      signal.addEventListener('abort',stop,{once:true});
      const timeout = setTimeout(stop,2000);
      const prefix = model.getLineContent(position.lineNumber).slice(0,position.column-1);
      const snippetPrefix = prefix.match(/[^\s\u0000-\u001f\u007f]+$/u)?.[0] ?? '';
      const snippetRange = trigger => {
        for (let length = Math.min(trigger.length,prefix.length); length > 0; length--) {
          if (trigger.toLowerCase().startsWith(prefix.slice(-length).toLowerCase())) return {...range,startColumn:position.column-length};
        }
        return range;
      };
      try {
        const [catalog, saved] = await Promise.all([
          context ? bounded(readSignal => catalogCompletions({sql,offset,context,api,signal:readSignal}),remote.signal,{items:[]}) : {items:[]},
          bounded(readSignal => snippets({signal:readSignal,prefix:snippetPrefix}),remote.signal,[]),
        ]);
        if (!valid()) return {suggestions:[]};
        return {suggestions:[
          ...catalog.items.map(row => ({...row,kind:row.kind==='column'?kind.Field:row.kind==='table'?kind.Struct:kind.Module,range})),
          ...saved.map(row => ({label:row.trigger,detail:row.description||t.snippet,documentation:row.code,kind:kind.Snippet,insertText:row.code,insertTextRules:monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,range:snippetRange(row.trigger)})),
          ...local,
        ]};
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort',stop);
        stop();
      }
    } finally {
      subscription?.dispose();
      if (pending.get(model) === controller) pending.delete(model);
    }
  }});
}
