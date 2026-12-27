// Reading semantic expressions: shared by the editor and the durable guard of previews.
import type { MetricViewDefinition } from '@datacube/contracts-ts';
import { tokenize } from './sqlnames.ts';
import {metricRankTokens} from './metric-rank.ts';
const tokenName = (t: ReturnType<typeof tokenize>[number]) => t.type === 'word' ? t.value.toLowerCase() : t.value;
const keywords = new Set(['AND', 'AS', 'ASC', 'BETWEEN', 'CASE', 'DATE', 'DESC', 'DISTINCT', 'ELSE', 'END', 'FALSE', 'FILTER', 'IN', 'IS', 'NOT', 'NULL', 'OR', 'THEN', 'TRUE', 'WHEN', 'WHERE', 'INTEGER', 'BIGINT', 'DECIMAL', 'DOUBLE', 'VARCHAR', 'BOOLEAN']);
const functions = new Set(['SUM', 'COUNT', 'MIN', 'MAX', 'AVG', 'MEDIAN', 'STDDEV', 'COUNT_IF', 'PERCENTILE', 'COALESCE', 'NULLIF', 'CAST', 'ABS', 'ROUND', 'LOWER', 'UPPER', 'DATE_TRUNC', 'YEAR', 'MONTH', 'DAY', 'MEASURE']);
function visibleExpression(expr: string, aliases: ReadonlyMap<string, ReadonlySet<string>>, defaultAlias: string, fields: Set<string>, allowRanking=false): boolean {
  const tokens = tokenize(expr); let ranking:Set<number>; try{ranking=metricRankTokens(tokens);}catch{return false;}if(ranking.size&&!allowRanking)return false;
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]!;if(ranking.has(at))continue;
    if (token.type === 'p' && token.value === ';') return false;
    if (token.type !== 'word' && token.type !== 'id') continue;
    const name = tokenName(token);
    if (tokens[at + 1]?.type === 'p' && tokens[at + 1]?.value === '.') {
      const column = tokens[at + 2];
      if (!column || !['word', 'id'].includes(column.type) || !aliases.get(name)?.has(tokenName(column))) return false;
      at += 2;
      continue;
    }
    if (token.type === 'word' && tokens[at + 1]?.value === '(' && functions.has(token.value.toUpperCase())) continue;
    if (token.type === 'word' && keywords.has(token.value.toUpperCase())) continue;
    if (!aliases.get(defaultAlias)?.has(name) && !fields.has(name)) return false;
  }
  return true;
}
export function metricDefinitionReadable(definition: MetricViewDefinition, aliases: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  const fields = new Set<string>((definition.parameters??[]).map(parameter=>parameter.name));
  for (const join of definition.joins ?? []) if (!visibleExpression(join.on, aliases, join.name.toLowerCase(), fields)) return false;
  if (definition.filter !== undefined && !visibleExpression(definition.filter, aliases, 'source', fields)) return false;
  for (const field of definition.dimensions) {
    if (!visibleExpression(field.expr, aliases, 'source', fields)) return false;
    fields.add(field.name.toLowerCase());
  }
  for (const measure of definition.measures) {
    if (!visibleExpression(measure.expr, aliases, 'source', fields,true)) return false;
    fields.add(measure.name.toLowerCase());
  }
  return true;
}
