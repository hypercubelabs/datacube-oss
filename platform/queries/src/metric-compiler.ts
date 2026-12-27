// Restricted Metric Views Compiler (DAT-91). It uses the SQL product
// tokenizer, never regex about SQL: reviews and literals have not seen tokens.
// The deliberately small subset prevents semantic expressions from being
// rewritten ambiguously. Forms outside of it receive explicit refusal.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { Denied } from '@datacube/catalog';
import type { CatalogService } from '@datacube/catalog';
import { decideAndAudit } from '@datacube/policy';
import type { DecideOptions } from '@datacube/policy';
import { assertValid, digest, Refusal } from '@datacube/contracts-ts';
import type { ResourceRef, ParameterValues, LogicalSchema } from '@datacube/contracts-ts';
import { findTableReferences, tokenize } from './sqlnames.ts';
import type { MetricViewDefinition } from './metric-views.ts';
import type { MetricDependency } from './metric-guard.ts';

import {metricRankTokens} from './metric-rank.ts';
import {validateMetricLod,metricLodOuter} from './metric-lod.ts';
import {validateMetricWindows,metricWindowDateTrunc,metricWindowOrderType,validateMetricWindowAggregate,compileMetricWindow} from './metric-window.ts';
import {metricWeightedSql} from './metric-weighted.ts';
import {metricDecimalSql,metricAggregateType,metricDecimalType} from './metric-decimal.ts';
import {metricPercentileEnd} from './metric-percentile.ts';
import {metricParameterBindings,metricParameterValues} from './metric-parameters.ts';

type Token = ReturnType<typeof tokenize>[number];
export interface CompiledMetricSql { sql: string; datasets: ResourceRef[]; dependencies: MetricDependency[] }
export interface MetricCompilerContext { requestId: string; traceId?: string; datasetWorkspaceId?: string; catalog?: string; schema?: string }

const unsupported = (field = 'body.sql') => new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }]);
const hidden = () => new Refusal(404, 'not_found');
const word = (token: Token | undefined, value: string) => token?.type === 'word' && token.value.toUpperCase() === value;
const key = (token: Token | undefined) => token && (token.type === 'word' || token.type === 'id') ? (token.type === 'word' ? token.value.toLowerCase() : token.value) : null;
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

function splitTop(tokens: Token[]): Token[][] {
  const parts: Token[][] = [[]]; let depth = 0;
  for (const token of tokens) {
    if (token.type === 'p' && token.value === '(') depth += 1;
    if (token.type === 'p' && token.value === ')') depth -= 1;
    if (depth < 0) throw unsupported();
    if (depth === 0 && token.type === 'p' && token.value === ',') parts.push([]);
    else parts.at(-1)!.push(token);
  }
  if (depth !== 0 || parts.some(part => part.length === 0)) throw unsupported();
  return parts;
}

type Source = { alias: string; datasetId: string; columns: Set<string>; columnTypes:Map<string,string>; resource: ResourceRef };
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Only allows functions/aggregations and references to columns that have already passed through the source policy. */
function sourceExpression(expression: string, sources: Map<string, Source>, fields = new Map<string, string>(), measures?: Map<string, string>, parameters=new Map<string,string>()): { sql: string; required: string[] } {
  const tokens = tokenize(expression), ranking = metricRankTokens(tokens);if(ranking.size&&measures===undefined)throw unsupported('body.definition.measures'); const required = new Set<string>(); const replacements: Array<{ start: number; end: number; value: string }> = [];
  const functions = new Set(['SUM', 'COUNT', 'MIN', 'MAX', 'AVG', 'MEDIAN', 'STDDEV', 'COUNT_IF', 'PERCENTILE', 'ROUND', 'ABS', 'LOWER', 'UPPER', 'DATE_TRUNC', 'YEAR', 'MONTH', 'DAY', 'COALESCE', 'NULLIF', 'CAST', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'DISTINCT', 'FILTER', 'WHERE', 'AND', 'OR', 'NOT', 'BETWEEN', 'IN', 'IS', 'NULL', 'TRUE', 'FALSE', 'AS', 'DATE', 'CURRENT_DATE', 'INTEGER', 'BIGINT', 'DECIMAL', 'DOUBLE', 'VARCHAR', 'BOOLEAN']);
  const closing = (open: number): number => { let depth=0; for(let at=open;at<tokens.length;at++){const part=tokens[at]!;if(part.type!=='p')continue;if(part.value==='(')depth++;else if(part.value===')'&&--depth===0)return at;}throw unsupported(); };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const name = key(token);
    if (ranking.has(index)) continue;
    if (name === null || token.type === 'str' || token.type === 'num' || tokens[index - 1]?.value === '.') continue;
    // MEASURE(x) within the definition of a measure: it only accepts a measure declared before.
    if (measures && word(token, 'MEASURE') && tokens[index + 1]?.value === '(' && tokens[index + 3]?.value === ')') {
      const referenced = key(tokens[index + 2]);
      if (!referenced || !measures.has(referenced)) throw hidden();
      replacements.push({ start: token.start, end: tokens[index + 3]!.end, value: `(${measures.get(referenced)!})` });
      index += 3; continue;
    }
    // The native binder requires BOOLEAN; CASE WHEN would accept numerical coercous.
    // Standardize HUGEINT/NULL for BIGINT/zero also involving FILTER.
    if(name.toUpperCase()==='COUNT_IF'&&tokens[index+1]?.type==='p'&&tokens[index+1]?.value==='('){
      if(word(tokens[index+2],'DISTINCT'))throw unsupported('body.definition.measures');
      let end=closing(index+1);
      if(word(tokens[end+1],'FILTER')&&tokens[end+2]?.type==='p'&&tokens[end+2]?.value==='(')end=closing(end+2);
      replacements.push({start:token.start,end:token.start,value:'COALESCE(CAST('},{start:tokens[end]!.end,end:tokens[end]!.end,value:' AS BIGINT), 0)'});
      continue;
    }
    // Exact climb percentage: QUANTILE_CONT has the same interpolation, but
    // preserves DECIMAL; the reference numeric contract returns DOUBLE.
    if(name.toUpperCase()==='PERCENTILE'&&tokens[index+1]?.type==='p'&&tokens[index+1]?.value==='('){
      let end=metricPercentileEnd(tokens,index);
      if(word(tokens[end+1],'FILTER')&&tokens[end+2]?.type==='p'&&tokens[end+2]?.value==='(')end=closing(end+2);
      replacements.push({start:token.start,end:token.end,value:'CAST(QUANTILE_CONT'},{start:tokens[end]!.end,end:tokens[end]!.end,value:' AS DOUBLE)'});
      continue;
    }
    // the reference product returns DOUBLE to number median; DuckDB preserves DECIMAL.
    // The cast involves the aggregation and its FILTER, without changing argumentos/colunas.
    if (name.toUpperCase() === 'MEDIAN' && tokens[index + 1]?.type === 'p' && tokens[index + 1]?.value === '(') {
      let end=closing(index+1);
      if(word(tokens[end+1],'FILTER')&&tokens[end+2]?.type==='p'&&tokens[end+2]?.value==='(')end=closing(end+2);
      replacements.push({start:token.start,end:token.start,value:'CAST('},{start:tokens[end]!.end,end:tokens[end]!.end,value:' AS DOUBLE)'});
      continue;
    }
    const qualified = tokens[index + 1]?.value === '.' ? key(tokens[index + 2]) : null;
    if (qualified !== null) {
      const source = sources.get(name);
      if (!source || !source.columns.has(qualified)) throw hidden();
      replacements.push({ start: token.start, end: tokens[index + 2]!.end, value: `${quoted(source.alias)}.${quoted(qualified)}` });
      required.add(`${source.alias}.${qualified}`); index += 2; continue;
    }
    if(parameters.has(name)&&tokens[index+1]?.value!=='('){replacements.push({start:token.start,end:token.end,value:'('+parameters.get(name)!+')'});continue;}
    if (fields.has(name)) { replacements.push({ start: token.start, end: token.end, value: `(${fields.get(name)!})` }); continue; }
    const source = sources.get('source');
    if (source?.columns.has(name)) { replacements.push({ start: token.start, end: token.end, value: `${quoted(source.alias)}.${quoted(name)}` }); required.add(`source.${name}`); continue; }
    if (functions.has(name.toUpperCase())) continue;
    throw hidden();
  }
  let sql = expression;
  for (const entry of replacements.sort((a, b) => b.start - a.start || b.end - a.end)) sql = `${sql.slice(0, entry.start)}${entry.value}${sql.slice(entry.end)}`;
  return { sql: metricDecimalSql(metricWeightedSql(sql),new Map([...sources].map(([name,source])=>[name,source.columnTypes]))), required: [...required].sort() };
}

function selectItems(tokens: Token[], dimensions: Map<string, string>, measures: Map<string, string>): { dimensions: string[]; measures: string[]; order: Array<{ kind: 'dimension' | 'measure'; name: string }>; aliases: Map<string, string> } {
  const parsed = { dimensions: [] as string[], measures: [] as string[], order: [] as Array<{ kind: 'dimension' | 'measure'; name: string }>, aliases: new Map<string, string>() };
  for (const item of splitTop(tokens)) {
    const name = key(item[0]);
    if (name && item.length === 1 && dimensions.has(name)) { parsed.dimensions.push(name); parsed.order.push({ kind: 'dimension', name }); continue; }
    // MEASURE(m) or MEASURE(m) aliases (as in reference); without alias the column is `measure(m)`.
    const aliased = item.length === 6 && word(item[4], 'AS') ? key(item[5]) : null;
    if (word(item[0], 'MEASURE') && item[1]?.value === '(' && item[2] && item[3]?.value === ')' && (item.length === 4 || aliased)) {
      const measure = key(item[2]);
      if (measure && measures.has(measure)) {
        parsed.measures.push(measure); parsed.order.push({ kind: 'measure', name: measure });
        if (aliased) parsed.aliases.set(measure, aliased);
        continue;
      }
    }
    throw unsupported();
  }
  if (new Set([...parsed.dimensions, ...parsed.measures]).size !== parsed.dimensions.length + parsed.measures.length) throw unsupported();
  // In fact, it does not repeat another column of the result or the name of another measure (ORDER BY solves it by name).
  const columns = [...parsed.dimensions, ...parsed.measures.map(name => parsed.aliases.get(name) ?? `measure(${name})`)];
  if (new Set(columns).size !== columns.length || [...parsed.aliases].some(([measure, alias]) => alias !== measure && (measures.has(alias) || dimensions.has(alias)))) throw unsupported();
  return parsed;
}

function groupDimensions(tokens: Token[], expected: string[]): void {
  if (expected.length === 0) { if (tokens.length) throw unsupported(); return; }
  if (word(tokens[0], 'GROUP') && word(tokens[1], 'BY') && word(tokens[2], 'ALL') && tokens.length === 3) return;
  if (!word(tokens[0], 'GROUP') || !word(tokens[1], 'BY')) throw unsupported();
  const values = splitTop(tokens.slice(2)).map(part => key(part[0]) && part.length === 1 ? key(part[0])! : '');
  if (values.length !== expected.length || values.some((value, index) => value !== expected[index])) throw unsupported();
}

function indexOfClause(tokens: Token[], start: number): number {
  return tokens.findIndex((token, index) => index >= start && (word(token, 'WHERE') || word(token, 'GROUP') || word(token, 'HAVING') || word(token, 'ORDER') || word(token, 'LIMIT')));
}

/** Parse the admissible tail without rebuilding SQL from free text. */
function queryTail(tokens: Token[], selected: { dimensions: string[]; measures: string[]; aliases?: Map<string, string> }): { where?: Token[]; group: Token[]; order?: Array<{ name: string; direction: 'ASC' | 'DESC' }>; limit?: number } {
  let cursor = 0; let where: Token[] | undefined; let group: Token[] = []; let order: Array<{ name: string; direction: 'ASC' | 'DESC' }> | undefined; let limit: number | undefined;
  const untilClause = () => { const end = indexOfClause(tokens, cursor); const value = tokens.slice(cursor, end < 0 ? tokens.length : end); cursor = end < 0 ? tokens.length : end; return value; };
  if (word(tokens[cursor], 'WHERE')) { cursor += 1; where = untilClause(); if (where.length === 0) throw unsupported(); }
  if (word(tokens[cursor], 'GROUP')) { const start = cursor; cursor += 2; if (!word(tokens[start + 1], 'BY')) throw unsupported(); const dimensions = untilClause(); group = [tokens[start]!, tokens[start + 1]!, ...dimensions]; }
  if (word(tokens[cursor], 'HAVING')) throw unsupported();
  if (word(tokens[cursor], 'ORDER')) {
    if (!word(tokens[cursor + 1], 'BY')) throw unsupported(); cursor += 2;
    const terms = splitTop(untilClause());
    order = terms.map(term => {
      const written = key(term[0]); const name = written === null ? null : ([...(selected.aliases ?? new Map<string, string>())].find(([, alias]) => alias === written)?.[0] ?? written); const direction = word(term[1], 'DESC') ? 'DESC' : 'ASC';
      if (!name || term.length > 2 || (term.length === 2 && !word(term[1], 'ASC') && !word(term[1], 'DESC')) || ![...selected.dimensions, ...selected.measures].includes(name)) throw unsupported();
      return { name, direction };
    });
  }
  if (word(tokens[cursor], 'LIMIT')) {
    const value = tokens[cursor + 1];
    if (!value || value.type !== 'num' || cursor + 2 !== tokens.length || !/^[1-9][0-9]{0,5}$/.test(value.value)) throw unsupported();
    limit = Number(value.value); cursor += 2;
  }
  if (cursor !== tokens.length) throw unsupported();
  groupDimensions(group, selected.dimensions);
  return { ...(where ? { where } : {}), group, ...(order ? { order } : {}), ...(limit === undefined ? {} : { limit }) };
}

/**
 * Compile `SELECT dimension, MEASURE(measure) FROM metric GROUP BY dimension`.
 * Return undefined for queries without a metric view so the caller can use ordinary table resolution.
 */
export async function compileMetricSql(session: TenantSession, identity: ResolvedIdentity, catalog: CatalogService, policy: DecideOptions, sql: string, context: MetricCompilerContext): Promise<CompiledMetricSql | undefined> {
  const references = findTableReferences(sql,{includeTableFunctions:true});
  if (references.length !== 1) return undefined;
  const reference = references[0]!;
  const requestedName = reference.parts.join('.');
  // A qualified identifier cannot fall into the short name of another metric:
  // the SQL catalog is deliberately explicit in this case. For the simple name
  // we also keep the id stable, used by automations and internal artifacts.
  const fullName = reference.parts.length === 1
    ? `${context.catalog ?? 'workspace'}.${context.schema ?? 'default'}.${requestedName}`
    : reference.parts.length === 2 ? `${context.catalog ?? 'workspace'}.${requestedName}` : requestedName;
  const candidates = reference.parts.length === 1 ? [...new Set([requestedName, fullName])] : [fullName];
  const { rows } = await session.query<{ metric_id: string; name: string; definition: MetricViewDefinition; published_version: number | null; state: string }>(
    `SELECT current.metric_id,current.name,versioned.definition,current.published_version,current.state
       FROM transformacao.metric_views current
       JOIN transformacao.metric_view_versions versioned
         ON versioned.tenant_id=current.tenant_id AND versioned.workspace_id=current.workspace_id
        AND versioned.metric_id=current.metric_id AND versioned.version_no=current.published_version
      WHERE current.tenant_id=$1 AND current.workspace_id=$2 AND current.state='published' AND current.published_version IS NOT NULL
        AND (current.metric_id=ANY($3::text[]) OR current.name=ANY($3::text[]))`,
    [session.tenantId, identity.principal.workspaceId, candidates],
  );
  if (rows.length === 0) return undefined;
  if (rows.length !== 1) throw hidden();
  const metric = rows[0]!;
  // Metric View's own authorization comes before analyzing dimensions or measures.
  // Thus a prohibited nome/medida is indistinguishable from nonexistent.
  const metricRef: ResourceRef = { tenantId: session.tenantId, workspaceId: identity.principal.workspaceId, kind: 'metric_view', id: metric.metric_id, version: String(metric.published_version) };
  const { decision } = await decideAndAudit(session, identity, { resource: metricRef, operation: 'read', purpose: identity.principal.purpose }, context.traceId ? { requestId: context.requestId, traceId: context.traceId } : { requestId: context.requestId }, policy);
  if (!decision.allow) throw hidden();
  const compiled = await compileDefinition(session, identity, catalog, metric.definition, sql, reference, context);
  return { sql: compiled.sql, datasets: compiled.datasets, dependencies: [{ resource: metricRef, digest: digest(metric.definition), requiredColumns: compiled.requiredColumns }] };
}


interface CompiledMetricDefinition { sql: string; datasets: ResourceRef[]; requiredColumns: string[] }
async function compileDefinition(session: TenantSession, identity: ResolvedIdentity, catalog: CatalogService, definition: MetricViewDefinition, sql: string, reference: ReturnType<typeof findTableReferences>[number], context: MetricCompilerContext, values?:ParameterValues): Promise<CompiledMetricDefinition> {
  validateMetricLod(definition);
  validateMetricWindows(definition);
  const call=reference.call,argumentTokens=call?tokenize(sql).filter(token=>token.start>call.start&&token.end<call.end):[];
  const parameters=values===undefined?metricParameterBindings(definition,argumentTokens):metricParameterValues(definition,values);
  const sourceParts = definition.source.split('.');
  if (sourceParts.length !== 3 || sourceParts.some(part => !part)) throw hidden();
  const table = await catalog.tableAccess(session, identity, { catalog: sourceParts[0]!, schema: sourceParts[1]!, table: sourceParts[2]! }, { requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), metadataOnly: true });
  if (table instanceof Denied) throw hidden();
  // This cast is restricted to the public format of Catalog; the decision continues
  // to be made by it and never by SQL of the metric.
  const access = table as unknown as { datasetId: string; access: { schema?:LogicalSchema; snapshot: { resource: ResourceRef }; decision: { allowedColumns: string[] } } };
  const columnTypes=(access:{schema?:LogicalSchema;decision:{allowedColumns:string[]}})=>new Map((access.schema?.columns??[]).filter(column=>access.decision.allowedColumns.includes(column.name)).map(column=>[column.name,column.type==='decimal'?'decimal('+column.precision+','+column.scale+')':column.type]));
  const sources = new Map<string, Source>([['source', { alias: 'source', datasetId: access.datasetId, columns: new Set(access.access.decision.allowedColumns), columnTypes:columnTypes(access.access), resource: { ...access.access.snapshot.resource, version: 'current' } }]]);
  const joins: string[] = [];
  const needed = new Set<string>();
  for (const join of definition.joins ?? []) {
    const parts = join.source.split('.');
    if (parts.length !== 3 || parts.some(part => !part) || !identifier.test(join.name) || sources.has(join.name)) throw hidden();
    const joined = await catalog.tableAccess(session, identity, { catalog: parts[0]!, schema: parts[1]!, table: parts[2]! }, { requestId: context.requestId, ...(context.traceId ? { traceId: context.traceId } : {}), metadataOnly: true });
    if (joined instanceof Denied) throw hidden();
    const joinedAccess = joined as unknown as { datasetId: string; access: { schema?:LogicalSchema; snapshot: { resource: ResourceRef }; decision: { allowedColumns: string[] } } };
    sources.set(join.name, { alias: join.name, datasetId: joinedAccess.datasetId, columns: new Set(joinedAccess.access.decision.allowedColumns), columnTypes:columnTypes(joinedAccess.access), resource: { ...joinedAccess.access.snapshot.resource, version: 'current' } });
    const compiledOn = sourceExpression(join.on, sources,undefined,undefined,parameters); compiledOn.required.forEach(column => needed.add(column));
    // LATERAL + LIMIT 1 maintains the many-to-one semantics without multiplying
    // the fact when a dimension contains more than one match.
    joins.push(` LEFT JOIN LATERAL (SELECT * FROM ${quoted(joinedAccess.datasetId)} AS ${quoted(join.name)} WHERE ${compiledOn.sql} LIMIT 1) AS ${quoted(join.name)} ON TRUE`);
  }
  const fields = new Map<string, string>();
  const dimensionSql = new Map<string, string>();
  const dimensionTypes=new Map<string,string>(),sourceTypes=new Map([...sources].map(([name,source])=>[name,source.columnTypes]));
  for (const dimension of definition.dimensions) {
    const value = sourceExpression(dimension.expr, sources, fields,undefined,parameters); value.required.forEach(column => needed.add(column));
    if(metricWindowDateTrunc(dimension.expr))value.sql='CAST('+value.sql+' AS TIMESTAMP)';
    fields.set(dimension.name, value.sql); dimensionSql.set(dimension.name, value.sql);
    const type=metricWindowOrderType(dimension.expr,sourceTypes,dimensionTypes);if(type)dimensionTypes.set(dimension.name,type);
  }
  const definitionFilter = definition.filter ? sourceExpression(definition.filter, sources, fields,undefined,parameters) : null;
  definitionFilter?.required.forEach(column => needed.add(column));
  const measureSql = new Map<string, string>(),measureTypes=new Map<string,string>();
  for (const measure of definition.measures) {
    const value = sourceExpression(measure.expr, sources, fields, measureSql,parameters); value.required.forEach(column => needed.add(column));
    const type=metricAggregateType(measure.expr,sourceTypes,dimensionTypes);if(type)measureTypes.set(measure.name,type);
    if(measure.partition&&type&&(metricDecimalType(type)||type==='integer'))value.sql='CAST('+value.sql+' AS '+(type==='integer'?'BIGINT':type)+')';
    if(measure.window)validateMetricWindowAggregate(measure.expr,sourceTypes,dimensionTypes);
    measureSql.set(measure.name, value.sql);
    fields.set(measure.name, value.sql);
  }
  const tokens = tokenize(sql); const fromIndex = tokens.findIndex(token => word(token, 'FROM'));
  const selectIndex = tokens.findIndex(token => word(token, 'SELECT'));
  if (selectIndex !== 0 || fromIndex < 0) throw unsupported();
  const selected = selectItems(tokens.slice(selectIndex + 1, fromIndex), dimensionSql, measureSql);
  const tail = queryTail(tokens.slice(fromIndex + 1).filter(token => token.start < reference.start || token.start >= (reference.call?.end??reference.end)), selected);
  // The consumer WHERE can only mention declared dimensions. This avoids
  // turning an unpublished physical column into an ad hoc filter.
  const consumerExpression=tail.where?sql.slice(tail.where[0]!.start,tail.where.at(-1)!.end):undefined;
  const consumerFilter = consumerExpression ? sourceExpression(consumerExpression, new Map(), dimensionSql) : null;
  // As in the reference, MEASURE(m) without alias turns the column `measure(m)`.
  const measureAlias = (name: string) => selected.aliases.get(name) ?? `measure(${name})`;
  const projections = selected.order.map(item => item.kind === 'dimension' ? `${dimensionSql.get(item.name)!} AS ${quoted(item.name)}` : `${measureSql.get(item.name)!} AS ${quoted(measureAlias(item.name))}`);
  const source = `${quoted(access.datasetId)} AS ${quoted('source')}${joins.join('')}`;
  const filters = [definitionFilter?.sql, consumerFilter?.sql].filter((value): value is string => Boolean(value));
  const filter = filters.length ? ` WHERE ${filters.map(value => `(${value})`).join(' AND ')}` : '';
  const group = selected.dimensions.length ? ` GROUP BY ${selected.dimensions.map(name => dimensionSql.get(name)!).join(', ')}` : '';
  const order = tail.order?.length ? ` ORDER BY ${tail.order.map(item => `${quoted(selected.measures.includes(item.name) ? measureAlias(item.name) : item.name)} ${item.direction}`).join(', ')}` : '';
  const limit = tail.limit === undefined ? '' : ` LIMIT ${tail.limit}`;
  const datasets = [...new Map([...sources.values()].map(item => [`${item.resource.tenantId}\n${item.resource.workspaceId}\n${item.resource.kind}\n${item.resource.id}\n${item.resource.version}`, item.resource])).values()];
  const lod=definition.measures.filter(measure=>measure.partition&&selected.measures.includes(measure.name));
  const windows=definition.measures.filter(measure=>measure.window&&selected.measures.includes(measure.name));
  if(lod.length||windows.length){
    // Each LOD aggregates the authorized lines in the fine grain before external aggregation.
    // We did not add aggregates already calculated in the thick grain (AVG and DISTINCT would change).
    const names=new Set([...sources.values()].flatMap(item=>[item.datasetId,item.alias]));
    const internal=(label:string)=>{let name='__metric_'+label;while(names.has(name))name+='_';names.add(name);return quoted(name);};
    const current=internal('current'),ctes:string[]=[],joins:string[]=[],values=new Map<string,string>();
    const regular=selected.measures.filter(name=>!lod.some(measure=>measure.name===name)&&!windows.some(measure=>measure.name===name));
    const currentColumns=[...selected.dimensions.map(name=>`${dimensionSql.get(name)!} AS ${quoted(name)}`),...regular.map(name=>`${measureSql.get(name)!} AS ${quoted(measureAlias(name))}`)];
    if(!currentColumns.length)currentColumns.push('COUNT(*) AS "__anchor"');
    ctes.push(`${current} AS (SELECT ${currentColumns.join(', ')} FROM ${source}${filter}${group})`);
    for(const [index,measure] of lod.entries()){
      const fine=internal('fine_'+index),coarse=internal('coarse_'+index),grain=[...new Set([...selected.dimensions,...measure.partition!.include])];
      const key=(name:string)=>quoted('__d'+grain.indexOf(name));
      const columns=grain.map(name=>`${dimensionSql.get(name)!} AS ${key(name)}`);
      ctes.push(`${fine} AS (SELECT ${columns.join(', ')}, ${measureSql.get(measure.name)!} AS "__value" FROM ${source}${filter} GROUP BY ${grain.map(name=>dimensionSql.get(name)!).join(', ')})`);
      const keys=selected.dimensions.map(name=>key(name));
      ctes.push(`${coarse} AS (SELECT ${[...keys,metricLodOuter(measure.partition!.outer_aggregate,'"__value"',measureTypes.get(measure.name))+' AS "__value"'].join(', ')} FROM ${fine}${keys.length?' GROUP BY '+keys.join(', '):''})`);
      const on=selected.dimensions.map(name=>`${current}.${quoted(name)} IS NOT DISTINCT FROM ${coarse}.${key(name)}`).join(' AND ');
      joins.push(` LEFT JOIN ${coarse} ON ${on||'TRUE'}`);
      values.set(measure.name,`${coarse}."__value"`);
    }
    for(const [index,measure] of windows.entries()){
      const window=compileMetricWindow({definition,measure,selected:selected.dimensions,dimensionSql,dimensionTypes,measureSql:measureSql.get(measure.name)!,source,anchorFilter:filter,...(definitionFilter?{definitionFilter:definitionFilter.sql}:{}),...(consumerExpression?{consumerExpression}:{}),compileFilter:expression=>sourceExpression(expression,new Map(),dimensionSql).sql,bindings:parameters,internal,index});
      ctes.push(...window.ctes);
      const on=selected.dimensions.map(name=>`${current}.${quoted(name)} IS NOT DISTINCT FROM ${window.table}.${window.key(name)}`).join(' AND ');
      joins.push(` LEFT JOIN ${window.table} ON ${on||'TRUE'}`);
      values.set(measure.name,`${window.table}."__value"`);
    }
    const columns=selected.order.map(item=>item.kind==='dimension'?`${current}.${quoted(item.name)} AS ${quoted(item.name)}`:`${values.get(item.name)??current+'.'+quoted(measureAlias(item.name))} AS ${quoted(measureAlias(item.name))}`);
    return {sql:`WITH ${ctes.join(', ')} SELECT ${columns.join(', ')} FROM ${current}${joins.join('')}${order}${limit}`,datasets,requiredColumns:[...needed].sort()};
  }
  return { sql: `SELECT ${projections.join(', ')} FROM ${source}${filter}${group}${order}${limit}`, datasets, requiredColumns: [...needed].sort() };
}

/** Predictable pre-set of an already validated definition without solving a publication or creating a metric view. */
export async function compileMetricDraft(session: TenantSession, identity: ResolvedIdentity, catalog: CatalogService, definition: MetricViewDefinition, context: MetricCompilerContext, values:ParameterValues={}, groupBy?:string[]): Promise<CompiledMetricSql & {requiredColumns: string[]}> {
  definition = assertValid<MetricViewDefinition>('MetricViewDefinition', definition);
  const names = [...definition.dimensions, ...definition.measures].map(field => field.name);
  if (new Set(names).size !== names.length) throw unsupported('body.yaml');
  const groups=groupBy??definition.dimensions.map(field=>field.name);
  if(new Set(groups).size!==groups.length||groups.some(name=>!definition.dimensions.some(field=>field.name===name)))throw unsupported('body.groupBy');
  const columns = [...groups.map(name => quoted(name)), ...definition.measures.map(measure => 'MEASURE(' + quoted(measure.name) + ') AS ' + quoted(measure.name))];
  const sql = 'SELECT ' + columns.join(', ') + ' FROM "__metric_view_draft__"' + (groups.length ? ' GROUP BY ALL' : '') + ' LIMIT 100';
  const reference = findTableReferences(sql)[0]!;
  const compiled = await compileDefinition(session, identity, catalog, definition, sql, reference, context,values);
  return { sql: compiled.sql, datasets: compiled.datasets, dependencies: [], requiredColumns: compiled.requiredColumns };
}
