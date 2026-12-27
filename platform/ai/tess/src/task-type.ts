// Auto routing (ADR-27): Job type classifier. PURA function, no model call and no database access: only the signals that Tess already has.
// The router uses the type to choose the model level (fast or strong); the classifier never chooses a model or reads given from the person beyond the question text.
import type { TaskType } from '@datacube/ai-router';

/** Step of the Tess loop where the call to the model happens. */
export type Stage = 'question' | 'sql' | 'read_result' | 'repair' | 'propose' | 'final' | 'typed' | 'memory' | 'summary';

export interface TaskSignals {
  /** Origin: the operation of the context envelope (chat, sql.generate, sql.fix, sql.explain, catalog.describe, notebook.generate, dashboard.widget, automation.describe...). */
  operation?: string | undefined;
  mode: 'ask' | 'explain' | 'act';
  stage: Stage;
  /** Fonts or tables in the context of this call. */
  sources: number;
  promptChars: number;
  contextChars: number;
  /** Text of the person's question. */
  prompt: string;
  /** Type of previous answer in the conversation (continuity of short questions). */
  previous?: TaskType | undefined;
}

/** Above this (estimated tokens, 4 characters each) the request needs the largest window. */
export const longContextTokens = 24_000;
const actionWords = /\b(crie|criar|cria|agende|agendar|proponha|propor|configure|configurar|create|schedule|propose|set up)\b/i;
const dataWords = /\b(sql|query|consulta|select|join|group by|tabela|tabelas|table|tables|quantos|quantas|how many|total|m[eé]dia|average|soma|sum|count|ranking|top \d+|por m[eê]s|per month|per day|por dia)\b/i;
const complexWords = /\b(join|cruz\w*|compar\w*|cohort|coorte|janela|window|cte|percentil\w*|percentile|reten[cç][aã]o|retention|year over year|yoy|funil|funnel|subquery|subconsulta|pivot|correla\w*)\b/i;

const sqlKind = (s: TaskSignals): TaskType => s.sources >= 3 || s.promptChars > 800 || complexWords.test(s.prompt) ? 'sql_complex' : 'sql_simple';

export function classifyTask(s: TaskSignals): TaskType {
  if (s.stage === 'memory' || s.stage === 'summary') return 'internal';
  if ((s.promptChars + s.contextChars) / 4 > longContextTokens) return 'long_context';
  switch (s.stage) {
    case 'repair': return 'sql_fix';
    case 'read_result': return s.mode === 'act' ? 'act' : 'explain';
    case 'propose': return 'act';
    case 'final': return s.mode === 'act' ? 'act' : 'explain';
    case 'sql': return s.mode === 'act' ? 'act' : sqlKind(s);
    default: break;
  }
  switch (s.operation) {
    case 'sql.fix': return 'sql_fix';
    case 'sql.explain': return 'explain';
    case 'sql.generate': return sqlKind(s);
    case 'notebook.generate': return 'sql_complex';
    case 'dashboard.widget': return sqlKind(s);
    case 'catalog.describe': case 'automation.describe': return 'describe';
    case 'catalog.ask': return 'chat';
    default: break;
  }
  if (s.mode === 'act' || actionWords.test(s.prompt)) return 'act';
  if (s.mode === 'explain') return 'explain';
  // Short question after an SQL or action response ("and per month?", "now for 2025"): follows the previous type.
  if (s.previous !== undefined && ['sql_simple', 'sql_complex', 'sql_fix', 'act'].includes(s.previous) && s.promptChars < 80) return s.previous === 'sql_fix' ? 'sql_complex' : s.previous;
  if (dataWords.test(s.prompt)) return sqlKind(s);
  return 'chat';
}
