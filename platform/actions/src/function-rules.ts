// DAT-126. Rule calculated by Function: the rule fixes a published version; Function receives the parameters/objects and returns ontology editions. Here are (1)
// the arguments that the rule mounts, (2) the start and reading of executions (Function runs in the sandbox of owner Functions, never here),
// (3) the conference that the execution presented is of this person, of this fixed version and of these arguments, and (4) the translation of the editions into the
// format of actions. Actions only ask for execution and keep the result in the proposal; the invocation remakes the same plan with the result saved.
import { Denied, hidden } from '@datacube/catalog';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { ActionEdit, ActionInputs, ActionRule, FunctionParameter, ObjectRecord, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { objectIdOf, relationIdOf, typeOfObjectId } from '@datacube/ontology';
import type { FunctionEdit, ActionsContext, Runtime } from './runtime.ts';
import { trail } from './runtime.ts';
import type { StoredFunctionRun } from './model.ts';
import type { RulesSpec } from './rules-model.ts';

export type FunctionRule = Extract<ActionRule, { kind: 'function' }>;
export const isFunctionRule = (rule: ActionRule): rule is FunctionRule => rule.kind === 'function';
/** Key to execution in tender: lot entry and rule position. */
export const runKey = (entry: number, rule: number): string => `${entry}:${rule}`;
/** Older execution than this is not worth proposing: the result would reflect old data. */
export const maxRunAgeMs = 10 * 60_000;

const problem = (message: string, field = 'function'): Refusal => new Refusal(422, 'invalid_schema', [{ field, reason: 'invalid' }], { message });
const ports = (rt: Runtime) => { if (!rt.functions) throw new Refusal(422, 'capability_unsupported', [{ field: 'rules', reason: 'unsupported' }]); return rt.functions; };

/** Function arguments from the input: Action parameter (value, object or list of objects) or fixed value. */
export function functionArguments(rule: FunctionRule, parameters: readonly FunctionParameter[], input: ActionInputs): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const parameter of parameters) {
    const source = rule.arguments[parameter.name];
    if (!source) throw problem('The Function needs an argument that this Action does not provide.', `arguments.${parameter.name}`);
    if ('static' in source) { out[parameter.name] = source.static; continue; }
    const value = input[source.parameter];
    if (!value) throw problem('A required parameter of the Action is empty.', `arguments.${parameter.name}`);
    out[parameter.name] = 'object' in value ? { type: 'object', objectId: value.object.objectId } : 'objects' in value ? { type: 'objectList', objectIds: value.objects.map(o => o.objectId) } : value;
  }
  return out;
}

const functionRulesOf = (spec: RulesSpec) => spec.rules.flatMap((rule, index) => isFunctionRule(rule) ? [{ rule, index }] : []);

/** Asks Function (fixed version) to calculate each rule by function and each batch entry. Returns `entry:rule` -> execution id. */
export async function startFunctionRuns(rt: Runtime, s: TenantSession, who: ResolvedIdentity, spec: RulesSpec, inputs: ActionInputs[], key: string, ctx: ActionsContext): Promise<Record<string, string>> {
  const runs: Record<string, string> = {};
  const wanted = functionRulesOf(spec);
  if (!wanted.length) return runs;
  const port = ports(rt);
  for (const { rule, index } of wanted) {
    const signature = await port.inspect(s, who, rule.functionId, rule.version, ctx);
    if (!signature) throw hidden().refusal;
    for (let entry = 0; entry < inputs.length; entry++) {
      const args = functionArguments(rule, signature.parameters, inputs[entry]!);
      runs[runKey(entry, index)] = await port.start(s, who, rule.functionId, rule.version, args, `act${digest({ key, entry, rule: index }).slice(7, 39)}`, ctx);
    }
  }
  return runs;
}

export type FunctionRunsState = { state: 'running' } | { state: 'ready' } | { state: 'failed'; message: string };
const failureText: Record<string, string> = {
  function_error: 'The Function stopped with an error, so nothing was proposed. Fix the Function and try again.',
  invalid_output: 'The Function returned something other than a list of changes, so nothing was proposed.',
  quota_exceeded: 'The Function used more time or memory than it is allowed, so nothing was proposed.',
};

/** Status of the requested executions (for the route to wait without holding transaction). */
export async function functionRunsState(rt: Runtime, s: TenantSession, who: ResolvedIdentity, runs: Record<string, string>, ctx: ActionsContext): Promise<FunctionRunsState> {
  const port = ports(rt);
  let running = false;
  for (const id of Object.values(runs)) {
    const found = await port.result(s, who, id, ctx);
    if (!found) throw hidden().refusal;
    if (found.execution.state === 'running') running = true;
    else if (found.execution.state === 'failed') return { state: 'failed', message: failureText[found.execution.failure?.code ?? ''] ?? 'The Function could not run, so nothing was proposed. Try again in a moment.' };
  }
  return running ? { state: 'running' } : { state: 'ready' };
}

/** Checks each execution presented in the proposal and returns the result to be saved. */
export async function resolveFunctionRuns(rt: Runtime, s: TenantSession, who: ResolvedIdentity, spec: RulesSpec, inputs: ActionInputs[], given: Record<string, string> | undefined, ctx: ActionsContext): Promise<Record<string, StoredFunctionRun>> {
  const stored: Record<string, StoredFunctionRun> = {};
  const wanted = functionRulesOf(spec);
  if (!wanted.length) { if (given && Object.keys(given).length) throw new Refusal(400, 'invalid_schema', [{ field: 'functionRuns', reason: 'invalid' }]); return stored; }
  const port = ports(rt);
  const expectedKeys = new Set(wanted.flatMap(({ index }) => inputs.map((_, entry) => runKey(entry, index))));
  if (!given || Object.keys(given).length !== expectedKeys.size || Object.keys(given).some(k => !expectedKeys.has(k))) throw problem('The Function results are missing. Propose again from the form.', 'functionRuns');
  const now = rt.now().getTime();
  for (const { rule, index } of wanted) {
    const signature = await port.inspect(s, who, rule.functionId, rule.version, ctx);
    if (!signature) throw hidden().refusal;
    for (let entry = 0; entry < inputs.length; entry++) {
      const found = await port.result(s, who, given[runKey(entry, index)]!, ctx);
      if (!found) throw hidden().refusal;
      const { execution } = found;
      // The execution is of this person (the port only returns its), of this Function and of this version FIXADA, called with exactly the arguments of the rule.
      if (execution.functionId !== rule.functionId || execution.mode !== 'call' || execution.version !== rule.version) throw problem('The Function result does not match the version pinned in the Action.', 'functionRuns');
      if (digest(found.arguments) !== digest(functionArguments(rule, signature.parameters, inputs[entry]!))) throw problem('The Function result was calculated for different values. Propose again.', 'functionRuns');
      if (execution.state !== 'succeeded' || execution.result?.type !== 'ontologyEdits') throw problem('The Function has not produced a list of changes.', 'functionRuns');
      if (now - Date.parse(execution.createdAt) > maxRunAgeMs) throw new Refusal(409, 'revision_conflict', [{ field: 'functionRuns', reason: 'conflict' }], { message: 'The Function result is too old. Propose again.' });
      stored[runKey(entry, index)] = { executionId: execution.id, functionId: rule.functionId, version: rule.version, edits: (execution.result.edits ?? []) as FunctionEdit[] };
    }
  }
  return stored;
}

export interface TranslateEnv {
  entry: number;
  rule: number;
  records: Map<string, ObjectRecord>;
  created: Set<string>;
  deleted: Set<string>;
  add(edit: Omit<ActionEdit, 'entry' | 'rule'>): void;
  /** Shuts down links from the deleted object (the same path as the delete rule). */
  dropLinks(objectId: string): Promise<Denied | void>;
}

/** Function Editions -> Action Editions. It only moves objects that Action received (readSet) or that Function itself creates. */
export async function translateFunctionEdits(rt: Runtime, s: TenantSession, who: ResolvedIdentity, run: StoredFunctionRun, env: TranslateEnv, ctx: ActionsContext): Promise<Denied | void> {
  const { records, created, deleted } = env;
  const known = (id: string | undefined): string => {
    if (!id || (!records.has(id) && !created.has(id))) throw problem('The Function changed an object that was not passed to the Action.');
    if (deleted.has(id)) throw problem('The Function used an object it also deletes.');
    return id;
  };
  const existing = (id: string | undefined, typeId: string): string => {
    if (!id || !records.has(id) || created.has(id) || deleted.has(id) || typeOfObjectId(id) !== typeId) throw problem('The Function changed an object that was not passed to the Action.');
    return id;
  };
  for (const edit of run.edits) {
    if (edit.op === 'createObject') {
      if (!edit.objectId || !edit.properties) throw problem('The Function created an object without an id or properties.');
      const type = await rt.ontology.getTypeVersion(s, who, edit.typeId, 'current', trail(ctx));
      if (type instanceof Denied) return hidden();
      const prefix = `${edit.typeId}:`;
      const key: TypedValue | undefined = edit.properties[type.identifierProperty] ?? (edit.objectId.startsWith(prefix) && !edit.objectId.startsWith(prefix + ':') ? { type: 'string', value: edit.objectId.slice(prefix.length) } : undefined);
      if (!key || (key.type !== 'string' && key.type !== 'integer') || objectIdOf(edit.typeId, key.value) !== edit.objectId) throw problem('The new object id does not match its primary key.');
      if (created.has(edit.objectId) || records.has(edit.objectId) || deleted.has(edit.objectId)) throw problem('The Function creates the same object twice.');
      created.add(edit.objectId);
      env.add({ kind: 'createObject', typeId: edit.typeId, objectId: edit.objectId, properties: { ...edit.properties, [type.identifierProperty]: key } });
    } else if (edit.op === 'modifyObject') {
      const objectId = existing(edit.objectId, edit.typeId);
      if (!edit.properties || !Object.keys(edit.properties).length) throw problem('The Function modified an object without any property.');
      env.add({ kind: 'modifyObject', typeId: edit.typeId, objectId, properties: edit.properties });
    } else if (edit.op === 'deleteObject') {
      const objectId = existing(edit.objectId, edit.typeId);
      deleted.add(objectId);
      const dropped = await env.dropLinks(objectId);
      if (dropped instanceof Denied) return dropped;
      env.add({ kind: 'deleteObject', typeId: edit.typeId, objectId, properties: {} });
    } else {
      const source = known(edit.objectId), target = known(edit.targetObjectId);
      if (!edit.relation) throw problem('The Function changed a link without naming the relation.');
      const both = records.has(source) && records.has(target);
      const rel = both ? await rt.ontology.getRelation(s, who, relationIdOf(edit.relation, source, target), trail(ctx)) : null;
      env.add({ kind: edit.op === 'addLink' ? 'createLink' : 'deleteLink', typeId: typeOfObjectId(source)!, objectId: source, targetId: target, relation: edit.relation, relationRevision: !rel || rel instanceof Denied || rel.tombstone ? null : rel.revision, properties: {} });
    }
  }
}
