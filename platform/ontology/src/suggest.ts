// Tess ontology suggestions turn table profiles into object types and links on an ontology branch.
// This independent implementation follows the NVIDIA/auto-ontology method (Apache-2.0). Profile columns,
// choose keys and propose up to five links per column from foreign keys, names, saved queries and semantic similarity.
// Check candidate links against actual target key values. A keyless table with two links becomes a many-to-many junction.
// These functions are pure. The service measures data with the requester's permissions and passes AI selections via choices.
// Never use sensitive columns for keys or links or send their samples to AI. Require data evidence for every link.
import type { LogicalColumn, ObjectTypeRequest, ResourceRef } from '@datacube/contracts-ts';
import { propertyPattern, typeIdPattern } from './ids.ts';

export interface ColumnProfile {
  column: LogicalColumn;
  /** Lines with value (non-nil) and different values, measured in the whole table. */
  nonNull: number;
  distinct: number;
  /** Column classified as sensitive (PII etc.): never key, never link, never sample. */
  sensitive: boolean;
  /** Example values, just to give better names; discarded in sensitive column. */
  samples?: string[];
}
export interface ForeignKeyDeclaration { column: string; table: string; targetColumn: string }
export interface TableProfile {
  /** Full name catalog.schema.table; is the identity of the table throughout the engine. */
  table: string;
  dataset: ResourceRef;
  rows: number;
  columns: ColumnProfile[];
  declaredKey?: string;
  declaredForeignKeys?: ForeignKeyDeclaration[];
}
export interface ColumnRef { table: string; column: string }
/** Merge seen in saved queries (historical): how many different queries connect the two columns. */
export interface QueryJoin { left: ColumnRef; right: ColumnRef; queries: number }
export type CandidateReason = 'declared' | 'name' | 'query' | 'semantic';
export interface LinkCandidate { child: ColumnRef; parent: ColumnRef; score: number; nameScore: number; queries: number; semantic: number | null; reasons: CandidateReason[] }
/** Result of the test: from the values distinct from the daughter column, how many are in the target key. */
export interface Overlap { child: ColumnRef; parent: ColumnRef; childDistinct: number; matched: number }
/** The last three come from the service (permission, line filter, table too wide to measure); the engine only produces the first four. */
export type SkipReason = 'empty' | 'no_key' | 'technical_name' | 'unsupported_key_name' | 'no_access' | 'row_filter' | 'too_wide' | 'existing_type';
export interface SkippedTable { table: string; reason: SkipReason }
export interface KeyChoice { column: string; declared: boolean; distinct: number; rows: number }

export interface SuggestInput {
  tables: TableProfile[];
  queryJoins?: QueryJoin[];
  /** Semantic similarity (0..1) between two texts, for example cosine of embeddings; optional. */
  similarity?: (a: string, b: string) => number;
}
export interface ProbePlan {
  keys: Map<string, KeyChoice>;
  skipped: SkippedTable[];
  candidates: LinkCandidate[];
}

export type Confidence = 'high' | 'medium';
export interface SuggestedLink {
  id: string;
  kind: 'many-to-one' | 'one-to-one' | 'many-to-many';
  from: { typeId: string; table: string; column: string };
  to: { typeId: string; table: string; column: string };
  /** Junction table for many-to-many relationships only. */
  via: { table: string; sourceColumn: string; targetColumn: string } | null;
  relationName: string;
  confidence: Confidence;
  evidence: { matched: number; childDistinct: number; matchedPct: number; declared: boolean; queries: number; nameScore: number; semantic: number | null };
  /** Other tips that also passed the test and are type (new or already existing); IA or the person chooses. */
  alternatives: Array<ColumnRef & { typeId: string; matchedPct: number }>;
  /** Out of the draft: it forms a cycle with other new connections and the merge cannot create the types. */
  excluded: 'cycle' | null;
}
export interface SuggestedType {
  typeId: string;
  table: string;
  rows: number;
  key: KeyChoice;
  titleProperty: string;
  sensitiveColumns: string[];
  /** Columns that did not see property (unsupported type or name outside the default). */
  omittedColumns: string[];
  request: ObjectTypeRequest;
}
export interface Suggestion { types: SuggestedType[]; links: SuggestedLink[]; skipped: SkippedTable[] }
export interface BuildOptions {
  groups?: string[];
  /** Choice of IA or person: daughter column ("tabela.coluna" complete) → tip chosen among those who passed the test. */
  choices?: Map<string, ColumnRef>;
  /** Types that already exist in ontology, by source table: the link points to them rather than suggesting another. */
  existingTypes?: Map<string, { typeId: string; key: string }>;
}

export const MAX_CANDIDATES_PER_COLUMN = 5;
export const ACCEPT_RATIO = 0.8;
export const HIGH_RATIO = 0.98;

const keyTypes = new Set(['string', 'integer']);
const propertyTypes = new Set(['string', 'integer', 'decimal', 'double', 'boolean', 'date', 'timestamp']);
const technical = /^(log|logs|tmp|temp|stg|staging|bkp|backup|audit|aud|etl|raw|dbg|debug)_|_(log|logs|tmp|temp|bkp|backup|old|audit|staging|stg)$/;
const keyWords = new Set(['id', 'cod', 'codigo', 'code', 'key', 'fk', 'pk', 'sk', 'num', 'numero', 'nr', 'no', 'nro', 'ref']);
const titleWords = ['nome', 'name', 'titulo', 'title', 'razao_social', 'descricao', 'description', 'label', 'apelido', 'nickname'];

/** Standard tokens of a name: tiny, without accent, separated by _ - . space and camelCase. */
export function tokens(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** Singular approximate of a word in Portuguese or English; enough to compare table and column names. */
export function singular(word: string): string {
  if (word.length <= 3) return word;
  const rules: Array<[RegExp, string]> = [
    [/oes$/, 'ao'], [/aes$/, 'ao'], [/ais$/, 'al'], [/eis$/, 'el'], [/ois$/, 'ol'], [/uis$/, 'ul'], [/ns$/, 'm'], [/res$/, 'r'], [/zes$/, 'z'], [/ses$/, 's'],
    [/ies$/, 'y'], [/(ch|sh|x)es$/, '$1'], [/ss$/, 'ss'], [/us$/, 'us'], [/is$/, 'is'], [/s$/, ''],
  ];
  for (const [pattern, replacement] of rules) if (pattern.test(word)) return word.replace(pattern, replacement);
  return word;
}

const tableName = (full: string) => full.split('.').at(-1) ?? full;
const entityTokens = (full: string) => tokens(tableName(full)).map(singular);
const meaningTokens = (column: string) => tokens(column).filter(t => !keyWords.has(t)).map(singular);
const refKey = (ref: ColumnRef) => `${ref.table}\u0000${ref.column}`;

/** As the name of the daughter column points to the table and key of the target (0..1). `id_cliente` → `clientes.id` = 1. */
export function nameScore(child: ColumnRef, parent: ColumnRef): number {
  const childAll = tokens(child.column), parentKey = tokens(parent.column);
  if (childAll.join('_') === parentKey.join('_') && parentKey.some(t => !keyWords.has(t))) return 1;
  const c = meaningTokens(child.column), e = entityTokens(parent.table);
  if (c.length === 0 || e.length === 0) return 0;
  const set = new Set(c), both = e.filter(t => set.has(t)).length;
  if (both === e.length && both === c.length) return 1;
  if (both === e.length) return 0.8;
  const union = new Set([...c, ...e]).size;
  return both / union;
}

/** Ontology requires the same type in the foreign key and target key (definition.ts): string with string, integer. */
const compatible = (a: LogicalColumn, b: LogicalColumn): boolean => a.type === b.type && keyTypes.has(a.type);

/** The table key: full and unique column, string or whole, never sensitive. Preferences: declared, then key name. */
export function chooseKey(t: TableProfile): KeyChoice | null {
  const unique = t.columns.filter(c => !c.sensitive && keyTypes.has(c.column.type) && c.nonNull === t.rows && c.distinct === t.rows && t.rows > 0);
  if (unique.length === 0) return null;
  const own = entityTokens(t.table);
  const rank = (c: ColumnProfile) => {
    if (c.column.name === t.declaredKey) return 100;
    const all = tokens(c.column.name), meaning = meaningTokens(c.column.name);
    let score = 0;
    if (all.some(x => keyWords.has(x))) score += 10;
    if (meaning.length === 0 || meaning.every(x => own.includes(x))) score += 5;
    if (c.column.type === 'integer') score += 1;
    return score;
  };
  const best = [...unique].sort((a, b) => rank(b) - rank(a) || t.columns.indexOf(a) - t.columns.indexOf(b))[0]!;
  return { column: best.column.name, declared: best.column.name === t.declaredKey, distinct: best.distinct, rows: t.rows };
}

/** Phase 1: keys, tables left out and the link candidates to prove (up to 5 per column). */
export function planProbes(input: SuggestInput): ProbePlan {
  const keys = new Map<string, KeyChoice>(), skipped: SkippedTable[] = [];
  for (const t of input.tables) {
    if (t.rows === 0) { skipped.push({ table: t.table, reason: 'empty' }); continue; }
    if (technical.test(tokens(tableName(t.table)).join('_'))) { skipped.push({ table: t.table, reason: 'technical_name' }); continue; }
    const key = chooseKey(t);
    if (key && !propertyPattern.test(key.column)) { skipped.push({ table: t.table, reason: 'unsupported_key_name' }); continue; }
    if (key) keys.set(t.table, key);
  }
  const byTable = new Map(input.tables.map(t => [t.table, t]));
  const skippedSet = new Set(skipped.map(s => s.table));
  const joins = new Map<string, number>();
  for (const j of input.queryJoins ?? []) {
    for (const [a, b] of [[j.left, j.right], [j.right, j.left]] as const) joins.set(`${refKey(a)}\u0001${refKey(b)}`, (joins.get(`${refKey(a)}\u0001${refKey(b)}`) ?? 0) + j.queries);
  }
  const candidates: LinkCandidate[] = [];
  for (const child of input.tables) {
    if (skippedSet.has(child.table)) continue;
    const childKey = keys.get(child.table)?.column;
    const declared = new Map((child.declaredForeignKeys ?? []).map(f => [f.column, f]));
    for (const col of child.columns) {
      if (col.sensitive || col.column.name === childKey || !keyTypes.has(col.column.type)) continue;
      if (col.nonNull === 0) continue;
      const found: LinkCandidate[] = [];
      for (const [parentTable, key] of keys) {
        const parent = byTable.get(parentTable)!;
        const parentCol = parent.columns.find(c => c.column.name === key.column)!;
        if (!compatible(col.column, parentCol.column)) continue;
        // At most `key.distinct` values of the column exist in the target key: if it does not reach the minimum test, it does not measure.
        if (key.distinct < col.distinct * ACCEPT_RATIO) continue;
        const childRef = { table: child.table, column: col.column.name }, parentRef = { table: parentTable, column: key.column };
        if (parentTable === child.table && childRef.column === parentRef.column) continue;
        const decl = declared.get(col.column.name);
        const isDeclared = !!decl && decl.table === parentTable && decl.targetColumn === key.column;
        const queries = joins.get(`${refKey(childRef)}\u0001${refKey(parentRef)}`) ?? 0;
        const ns = nameScore(childRef, parentRef);
        const semantic = input.similarity ? input.similarity(`${tableName(child.table)} ${col.column.name}`, `${tableName(parentTable)} ${key.column}`) : null;
        const reasons: CandidateReason[] = [];
        if (isDeclared) reasons.push('declared');
        if (ns >= 0.5) reasons.push('name');
        if (queries > 0) reasons.push('query');
        if (semantic !== null && semantic >= 0.6) reasons.push('semantic');
        if (reasons.length === 0) continue;
        const score = (isDeclared ? 2 : 0) + ns + Math.min(queries, 5) * 0.2 + (semantic ?? 0) * 0.5;
        found.push({ child: childRef, parent: parentRef, score, nameScore: ns, queries, semantic, reasons });
      }
      found.sort((a, b) => b.score - a.score || a.parent.table.localeCompare(b.parent.table));
      candidates.push(...found.slice(0, MAX_CANDIDATES_PER_COLUMN));
    }
  }
  return { keys, skipped, candidates };
}

/** Type identifier from the table: `itens_pedido` → `item_pedido`; unique and within the pattern of ontology. */
export function typeIdFor(table: string, taken: Set<string>): string {
  let base = entityTokens(table).join('_').replace(/^[^a-z]+/, '').slice(0, 28) || 'type';
  if (!typeIdPattern.test(base)) base = 'type';
  let id = base, n = 2;
  while (taken.has(id)) id = `${base}_${n++}`;
  taken.add(id);
  return id;
}

const words = (list: string[]) => list.map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
const icons: Array<[string[], NonNullable<ObjectTypeRequest['icon']>]> = [
  [['cliente', 'customer', 'client', 'pessoa', 'person', 'usuario', 'user', 'paciente', 'patient'], 'user'],
  [['funcionario', 'employee', 'colaborador', 'vendedor', 'seller', 'equipe', 'team'], 'users'],
  [['pedido', 'order', 'venda', 'sale', 'compra', 'purchase'], 'shopping-cart'],
  [['produto', 'product', 'item', 'sku', 'material'], 'package'],
  [['fornecedor', 'supplier', 'vendor', 'transportadora', 'carrier', 'entrega', 'shipment'], 'truck'],
  [['empresa', 'company', 'filial', 'branch', 'loja', 'store', 'unidade'], 'building'],
  [['endereco', 'address', 'cidade', 'city', 'local', 'location', 'regiao', 'region'], 'map-pin'],
  [['contrato', 'contract', 'documento', 'document', 'nota', 'invoice', 'fatura'], 'file'],
];
const iconFor = (table: string): NonNullable<ObjectTypeRequest['icon']> => icons.find(([w]) => entityTokens(table).some(t => w.includes(t)))?.[1] ?? 'cube';

function titleFor(t: TableProfile, key: string): string {
  const usable = t.columns.filter(c => !c.sensitive && c.column.type === 'string' && c.column.name !== key && propertyPattern.test(c.column.name));
  for (const w of titleWords) {
    const hit = usable.find(c => tokens(c.column.name).join('_') === w || tokens(c.column.name).includes(w));
    if (hit) return hit.column.name;
  }
  const best = [...usable].sort((a, b) => b.distinct - a.distinct)[0];
  return best && best.distinct >= t.rows * 0.9 ? best.column.name : key;
}

function relationNameFor(column: string, targetTypeId: string, used: Set<string>): string {
  let base = meaningTokens(column).join('_') || targetTypeId;
  if (!/^[a-z]/.test(base)) base = `link_${base}`;
  base = base.slice(0, 56);
  let name = base, n = 2;
  while (used.has(name)) name = `${base}_${n++}`;
  used.add(name);
  return name;
}

/** Samples that can go to IA: only non-sensitive columns, maximum `limit` per column. */
export function samplesForAi(t: TableProfile, limit = 5): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const c of t.columns) if (!c.sensitive && c.samples?.length) out[c.column.name] = c.samples.slice(0, limit);
  return out;
}

/** Phase 2: with the evidence done, decides the connections and assembles the complete drafts of the types. */
export function buildSuggestion(input: SuggestInput, plan: ProbePlan, overlaps: Overlap[], options: BuildOptions = {}): Suggestion {
  const byTable = new Map(input.tables.map(t => [t.table, t]));
  const proven = new Map<string, Overlap>();
  for (const o of overlaps) proven.set(`${refKey(o.child)}\u0001${refKey(o.parent)}`, o);
  const ratioOf = (c: LinkCandidate) => { const o = proven.get(`${refKey(c.child)}\u0001${refKey(c.parent)}`); return o && o.childDistinct > 0 ? { o, ratio: o.matched / o.childDistinct } : null; };

  // A decision per daughter column: the chosen tip (IA/pessoa) passed in the test; if not the highest test and highest score.
  const byChild = new Map<string, LinkCandidate[]>();
  for (const c of plan.candidates) { const k = refKey(c.child); byChild.set(k, [...(byChild.get(k) ?? []), c]); }
  interface Decision { c: LinkCandidate; o: Overlap; ratio: number; alternatives: Array<ColumnRef & { ratio: number }>; confidence: Confidence; solo: boolean }
  const decisions: Decision[] = [];
  for (const [k, list] of byChild) {
    const passing = list.map(c => ({ c, r: ratioOf(c) })).filter((x): x is { c: LinkCandidate; r: { o: Overlap; ratio: number } } => !!x.r && x.r.ratio >= ACCEPT_RATIO);
    if (passing.length === 0) continue;
    passing.sort((a, b) => b.r.ratio - a.r.ratio || b.c.score - a.c.score);
    const wanted = options.choices?.get(k.replace('\u0000', '.'));
    const pick = (wanted && passing.find(p => p.c.parent.table === wanted.table && p.c.parent.column === wanted.column)) || passing[0]!;
    const rivals = passing.filter(p => p !== pick && p.r.ratio >= HIGH_RATIO);
    const strong = pick.c.reasons.includes('declared') || pick.c.queries > 0 || pick.c.nameScore >= 0.8;
    const confidence: Confidence = pick.r.ratio >= HIGH_RATIO && strong && (rivals.length === 0 || !!wanted) ? 'high' : 'medium';
    decisions.push({ c: pick.c, o: pick.r.o, ratio: pick.r.ratio, alternatives: passing.filter(p => p !== pick).map(p => ({ ...p.c.parent, ratio: p.r.ratio })), confidence, solo: pick.r.ratio >= HIGH_RATIO && strong });
  }

  // Use keyless tables as many-to-many bridges only when exactly two links are verified. Skip other keyless tables.
  const skipped = [...plan.skipped];
  const junctions = new Map<string, [Decision, Decision]>();
  for (const t of input.tables) {
    if (plan.keys.has(t.table) || skipped.some(s => s.table === t.table)) continue;
    const mine = decisions.filter(d => d.c.child.table === t.table && d.ratio >= HIGH_RATIO);
    const others = t.columns.length - mine.length;
    if (mine.length === 2 && others <= 3 && t.columns.every(c => propertyPattern.test(c.column.name))) junctions.set(t.table, [mine[0]!, mine[1]!]);
    else skipped.push({ table: t.table, reason: 'no_key' });
  }

  const taken = new Set<string>([...(options.existingTypes?.values() ?? [])].map(e => e.typeId));
  const typeOf = new Map<string, string>();
  for (const t of input.tables) if (plan.keys.has(t.table) && !options.existingTypes?.has(t.table)) typeOf.set(t.table, typeIdFor(t.table, taken));
  // A table that already has a type does not win another: only receives calls. The review says why it did not become new type.
  for (const t of input.tables) if (options.existingTypes?.has(t.table) && !skipped.some(x => x.table === t.table)) skipped.push({ table: t.table, reason: 'existing_type' });
  const targetOf = (table: string) => typeOf.get(table) ?? options.existingTypes?.get(table)?.typeId ?? null;

  const links: SuggestedLink[] = [];
  const relNames = new Map<string, Set<string>>();
  const usedFor = (typeId: string, t: TableProfile) => { if (!relNames.has(typeId)) relNames.set(typeId, new Set(t.columns.map(c => c.column.name))); return relNames.get(typeId)!; };
  for (const d of decisions) {
    if (junctions.has(d.c.child.table)) continue;
    const fromType = typeOf.get(d.c.child.table), toType = targetOf(d.c.parent.table);
    if (!fromType || !toType) continue;
    const child = byTable.get(d.c.child.table)!, col = child.columns.find(c => c.column.name === d.c.child.column)!;
    if (!propertyPattern.test(col.column.name)) continue;
    const oneToOne = col.distinct === col.nonNull && col.nonNull === child.rows;
    // It's just rival the tip that turns into: table without type cannot be targeted, and it doesn't leave the connection at conference.
    const alternatives = d.alternatives.flatMap(a => { const typeId = targetOf(a.table); return typeId && typeId !== fromType ? [{ table: a.table, column: a.column, typeId, matchedPct: Math.floor(a.ratio * 1000) / 10 }] : []; });
    const confidence: Confidence = d.confidence === 'high' || (d.solo && !d.alternatives.some(a => a.ratio >= HIGH_RATIO && alternatives.some(x => x.table === a.table && x.column === a.column))) ? 'high' : 'medium';
    links.push({
      id: `link-${links.length + 1}`, kind: oneToOne ? 'one-to-one' : 'many-to-one',
      from: { typeId: fromType, table: d.c.child.table, column: d.c.child.column }, to: { typeId: toType, table: d.c.parent.table, column: d.c.parent.column },
      via: null, relationName: relationNameFor(d.c.child.column, toType, usedFor(fromType, child)), confidence,
      evidence: { matched: d.o.matched, childDistinct: d.o.childDistinct, matchedPct: Math.floor(d.ratio * 1000) / 10, declared: d.c.reasons.includes('declared'), queries: d.c.queries, nameScore: Math.round(d.c.nameScore * 100) / 100, semantic: d.c.semantic },
      alternatives, excluded: null,
    });
  }
  for (const [table, [a, b]] of junctions) {
    // The relationship is in the new type (the draft only brings new types); between two new ones, in the smaller id.
    const [first, second] = ([a, b] as [Decision, Decision]).sort((x, y) => Number(typeOf.has(y.c.parent.table)) - Number(typeOf.has(x.c.parent.table)) || (targetOf(x.c.parent.table) ?? '').localeCompare(targetOf(y.c.parent.table) ?? '')) as [Decision, Decision];
    const fromType = targetOf(first.c.parent.table), toType = targetOf(second.c.parent.table);
    if (!fromType || !toType || !typeOf.has(first.c.parent.table)) continue;
    const owner = byTable.get(first.c.parent.table)!;
    links.push({
      id: `link-${links.length + 1}`, kind: 'many-to-many',
      from: { typeId: fromType, table: first.c.parent.table, column: first.c.parent.column }, to: { typeId: toType, table: second.c.parent.table, column: second.c.parent.column },
      via: { table, sourceColumn: first.c.child.column, targetColumn: second.c.child.column },
      relationName: relationNameFor(tableName(second.c.parent.table), toType, usedFor(fromType, owner)),
      confidence: first.confidence === 'high' && second.confidence === 'high' ? 'high' : 'medium',
      evidence: { matched: Math.min(first.o.matched, second.o.matched), childDistinct: Math.max(first.o.childDistinct, second.o.childDistinct), matchedPct: Math.floor(Math.min(first.ratio, second.ratio) * 1000) / 10, declared: first.c.reasons.includes('declared') && second.c.reasons.includes('declared'), queries: Math.min(first.c.queries, second.c.queries), nameScore: Math.round(Math.min(first.c.nameScore, second.c.nameScore) * 100) / 100, semantic: null },
      alternatives: [], excluded: null,
    });
  }
  excludeCycles(links, new Set(typeOf.values()));

  const types: SuggestedType[] = [];
  for (const t of input.tables) {
    const typeId = typeOf.get(t.table);
    if (!typeId) continue;
    const key = plan.keys.get(t.table)!;
    const titleProperty = titleFor(t, key.column);
    const included = t.columns.filter(c => propertyTypes.has(c.column.type) && propertyPattern.test(c.column.name));
    const properties = included.map(c => {
      const spec: ObjectTypeRequest['properties'][number] = { column: { ...c.column }, owner: 'source', derivation: null, displayName: words(tokens(c.column.name)) || c.column.name };
      if (c.sensitive) spec.sensitive = true;
      if (c.column.name === titleProperty && c.column.type === 'string') spec.searchable = true;
      return spec;
    });
    const relations: ObjectTypeRequest['relations'] = links.filter(l => l.from.typeId === typeId && !l.excluded).map(l => l.via
      ? { name: l.relationName, targetType: typeRef(t.dataset, l.to.typeId), cardinality: 'many' as const, onDelete: 'unlink' as const, backing: { kind: 'dataset' as const, dataset: byTable.get(l.via.table)!.dataset, sourceColumn: l.via.sourceColumn, targetColumn: l.via.targetColumn, properties: byTable.get(l.via.table)!.columns.filter(c => !c.sensitive && propertyTypes.has(c.column.type) && c.column.name !== l.via!.sourceColumn && c.column.name !== l.via!.targetColumn).map(c => ({ ...c.column })) } }
      : { name: l.relationName, targetType: typeRef(t.dataset, l.to.typeId), cardinality: 'one' as const, onDelete: 'unlink' as const, sourceProperty: l.from.column });
    const request: ObjectTypeRequest = {
      typeId, displayName: words(entityTokens(t.table)), pluralName: words(tokens(tableName(t.table))), description: `Suggested by Tess from ${t.table}.`,
      icon: iconFor(t.table), titleProperty, identifierProperty: key.column, properties, interfaces: [], relations,
      projection: { dataset: t.dataset, strategy: 'materialized' },
      ...(options.groups?.length ? { groups: [...options.groups] } : {}),
    };
    types.push({ typeId, table: t.table, rows: t.rows, key, titleProperty, sensitiveColumns: t.columns.filter(c => c.sensitive).map(c => c.column.name), omittedColumns: t.columns.filter(c => !included.includes(c)).map(c => c.column.name), request });
  }
  return { types, links, skipped };
}

function typeRef(dataset: ResourceRef, typeId: string): ResourceRef {
  return { tenantId: dataset.tenantId, workspaceId: dataset.workspaceId, kind: 'object-type', id: typeId, version: '1' };
}

/** The merge creates the types in order of dependency; new loop links (A→B→A) have no possible order. It takes the least reliable draft and proof of each cycle. */
function excludeCycles(links: SuggestedLink[], fresh: Set<string>): void {
  for (;;) {
    const active = links.filter(l => !l.excluded && l.from.typeId !== l.to.typeId && fresh.has(l.from.typeId) && fresh.has(l.to.typeId));
    const cycle = findCycle(active);
    if (!cycle) return;
    const weakest = [...cycle].sort((a, b) => (a.confidence === b.confidence ? 0 : a.confidence === 'medium' ? -1 : 1) || a.evidence.matchedPct - b.evidence.matchedPct || b.id.localeCompare(a.id))[0]!;
    weakest.excluded = 'cycle';
  }
}

function findCycle(links: SuggestedLink[]): SuggestedLink[] | null {
  const out = new Map<string, SuggestedLink[]>();
  for (const l of links) out.set(l.from.typeId, [...(out.get(l.from.typeId) ?? []), l]);
  const state = new Map<string, 1 | 2>(), path: SuggestedLink[] = [];
  const visit = (node: string): SuggestedLink[] | null => {
    state.set(node, 1);
    for (const l of out.get(node) ?? []) {
      path.push(l);
      if (state.get(l.to.typeId) === 1) { const start = path.findIndex(p => p.from.typeId === l.to.typeId); return path.slice(start); }
      if (!state.has(l.to.typeId)) { const found = visit(l.to.typeId); if (found) return found; }
      path.pop();
    }
    state.set(node, 2);
    return null;
  };
  for (const node of [...out.keys()].sort()) if (!state.has(node)) { const found = visit(node); if (found) return found; }
  return null;
}

/** Order of creation in the merge: the target of a relationship is born before those who point to it (relationship to themselves does not count). */
export function creationOrder<T>(items: T[], idOf: (item: T) => string, dependsOn: (item: T) => string[]): T[] {
  const ids = new Set(items.map(idOf)), done = new Set<string>(), out: T[] = [];
  const byId = new Map(items.map(item => [idOf(item), item]));
  const visiting = new Set<string>();
  const visit = (item: T) => {
    const id = idOf(item);
    if (done.has(id) || visiting.has(id)) return;
    visiting.add(id);
    for (const dep of [...new Set(dependsOn(item))].sort()) if (dep !== id && ids.has(dep)) visit(byId.get(dep)!);
    visiting.delete(id);
    done.add(id);
    out.push(item);
  };
  for (const item of items) visit(item);
  return out;
}
