// DAT-266 (ONT-18): Function widget in the Workshop, such as "Use this function" from Foundry. The widget fixes a published version of Function; each
// parameter receives a fixed value (input) or a module variable (inputBindings): the selection becomes object or list of objects of the same type, the filter
// turns simple value of the same type. Who sees the Function wheel with its own identity through the owner Functions port (sandbox, budget, reading
// of the objects checked there) and reads the result by widget. The application appears in Function's "Used by" (shop consumer) while the draft or
// published version uses it.
import { Denied, beginIdempotent, finishIdempotent, hidden } from '@datacube/catalog';
import { Refusal, assertValid, digest, isValid } from '@datacube/contracts-ts';
import type { AppDraftRequest, AppWidgetReadRequest, FunctionParameter, OntologyFunctionExecution, ParameterValues, TypedValue, WorkshopFunctionRunRequest, WorkshopVariable, WorkshopWidget, WorkshopWidgetPage } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { invalid, requireRevision } from './model.ts';
import { access, audit } from './runtime.ts';
import type { AppFunctionsPort, Context, Runtime } from './runtime.ts';
import { selected } from './widgets.ts';
import { validateState } from './workshop-model.ts';

type FunctionWidget = Extract<WorkshopWidget, { kind: 'function' }>;
type Argument = TypedValue | { type: 'object'; objectId: string } | { type: 'objectList'; objectIds: string[] };
const SCALAR = new Set(['string', 'integer', 'double', 'decimal', 'boolean', 'date', 'timestamp']);
const refuse = (field: string, message: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }], { message });
const port = (rt: Runtime): AppFunctionsPort => { if (!rt.functions) throw new Refusal(503, 'dependency_unavailable'); return rt.functions; };

/** Functions (id -> version) that widgets of a document use. */
export function functionUses(document: unknown): Map<string, string> {
  const widgets = (document as { widgets?: Array<{ kind?: string; functionId?: unknown; version?: unknown }> } | null)?.widgets ?? [];
  const out = new Map<string, string>();
  for (const w of widgets) if (w.kind === 'function' && typeof w.functionId === 'string' && typeof w.version === 'string') out.set(w.functionId, w.version);
  return out;
}

/** Fixed value of the constructor according to the parameter: scale of the same type, object or list of objects of the declared type. */
function fits(parameter: FunctionParameter, value: Argument): boolean {
  if (parameter.type === 'object') return value.type === 'object' && value.objectId.startsWith(`${parameter.objectType}:`);
  if (parameter.type === 'objectList') return value.type === 'objectList' && value.objectIds.every(id => id.startsWith(`${parameter.objectType}:`));
  return value.type === parameter.type || value.type === 'null';
}
/** Variable that can fill the parameter: selection of the same type for object, filter of the same type of value to scale. */
function binds(parameter: FunctionParameter, variable: WorkshopVariable): boolean {
  if (parameter.type === 'object' || parameter.type === 'objectList') return variable.kind === 'selection' && variable.objectType.id === parameter.objectType;
  return variable.kind === 'filter' && SCALAR.has(parameter.type) && variable.valueType === parameter.type;
}

/**
 * * Admission of the Function widgets from a document (create, edit, publish): the version exists and anyone who saves can run it (404 without telling if it
 * exists), does not return ontology editions (these are Actions) and each parameter has exactly one compatible origin. One Function, one version per module. Discontinued
 * function only stays where it was already fixed in that version (`kept`); does not enter new widget (409 with the phrase).
 */
export async function admitAppFunctions(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, draft: AppDraftRequest, kept: Map<string, string>, ctx: Context): Promise<void> {
  const widgets = draft.widgets.filter((w): w is FunctionWidget => w.kind === 'function');
  if (!widgets.length) return;
  const functions = port(rt);
  const variables = new Map((draft.variables ?? []).map(v => [v.name, v]));
  const pinned = new Map<string, string>();
  for (const w of widgets) {
    if ((pinned.get(w.functionId) ?? w.version) !== w.version) throw refuse('widgets', 'Use one version of a Function in a module.');
    pinned.set(w.functionId, w.version);
    const signature = await functions.inspect(s, identity, w.functionId, w.version, ctx);
    if (!signature) throw hidden().refusal;
    if (signature.output.type === 'ontologyEdits') throw refuse('functionId', 'This Function returns ontology edits. Use it in an Action instead.');
    if (signature.deprecated && kept.get(w.functionId) !== w.version) throw new Refusal(409, 'invalid_transition', [{ field: 'functionId', reason: 'conflict' }], { message: 'This Function is deprecated. Choose another Function.' });
    const names = new Set(signature.parameters.map(p => p.name));
    const input = w.input ?? {}, bindings = w.inputBindings ?? [];
    for (const name of [...Object.keys(input), ...bindings.map(b => b.parameter)]) if (!names.has(name)) throw refuse('inputBindings', `The Function has no input named ${name}.`);
    for (const parameter of signature.parameters) {
      const fixed = Object.hasOwn(input, parameter.name) ? input[parameter.name] as Argument : undefined;
      const bound = bindings.filter(b => b.parameter === parameter.name);
      if ((fixed ? 1 : 0) + bound.length !== 1) throw refuse('inputBindings', `Give the input ${parameter.name} one value or one variable.`);
      if (fixed && !fits(parameter, fixed)) throw refuse('input', `The value of ${parameter.name} does not match its type.`);
      const variable = bound[0] ? variables.get(bound[0].variable) : undefined;
      if (bound[0] && (!variable || !binds(parameter, variable))) throw refuse('inputBindings', `The variable for ${parameter.name} does not match its type.`);
    }
  }
}

/**
 * * Consumer workshop in the same transaction of the document: enters what the draft or published version came to use, comes out what neither one uses.
 * The same version of the same link is not remade (Function may have been discontinued later and continues to serve those who have already fixed it).
 */
export async function bindAppFunctions(rt: Runtime, s: TenantSession, workspaceId: string, appId: string, title: string, before: Map<string, string>, after: Map<string, string>): Promise<void> {
  if (!before.size && !after.size) return;
  const functions = port(rt);
  for (const [functionId, version] of after) if (before.get(functionId) !== version) await functions.bind(s, workspaceId, functionId, { id: appId, name: title, version });
  for (const functionId of before.keys()) if (!after.has(functionId)) await functions.unbind(s, workspaceId, functionId, appId);
}

/** Arguments of execution from widget and ephemeral state; `missing` are the parameters whose variable is empty. */
function argumentsOf(widget: FunctionWidget, parameters: readonly FunctionParameter[], state: ParameterValues): { args: Record<string, Argument>; missing: string[] } {
  const args: Record<string, Argument> = {}, missing: string[] = [];
  for (const parameter of parameters) {
    const input = widget.input ?? {};
    if (Object.hasOwn(input, parameter.name)) { args[parameter.name] = input[parameter.name] as Argument; continue; }
    const binding = (widget.inputBindings ?? []).find(b => b.parameter === parameter.name);
    const value = binding && Object.hasOwn(state, binding.variable) ? state[binding.variable] : undefined;
    if (!value || value.type === 'null') { missing.push(parameter.name); continue; }
    if (parameter.type === 'object' || parameter.type === 'objectList') {
      if (value.type !== 'string' || !value.value.startsWith(`${parameter.objectType}:`)) throw invalid('state');
      args[parameter.name] = parameter.type === 'object' ? { type: 'object', objectId: value.value } : { type: 'objectList', objectIds: [value.value] };
    } else {
      if (value.type !== parameter.type) throw invalid('state');
      args[parameter.name] = value;
    }
  }
  return { args, missing };
}

/** widget reading: signature of the fixed version, missing entries in the state and, with resultId, the execution requested by those who see. */
export async function readFunctionWidget(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, widget: FunctionWidget, request: AppWidgetReadRequest, ctx: Context): Promise<WorkshopWidgetPage | Denied> {
  if (request.cursor !== null) throw invalid('cursor');
  const functions = port(rt);
  const signature = await functions.inspect(s, identity, widget.functionId, widget.version, ctx);
  if (!signature) return hidden();
  const { missing } = argumentsOf(widget, signature.parameters, request.state ?? {});
  let execution: OntologyFunctionExecution | null = null;
  if (request.resultId !== null) {
    const found = await functions.execution(s, identity, request.resultId, ctx);
    if (found instanceof Denied) return found;
    // Only the execution of this Function and this fixed version, called by the person himself (the door only returns its).
    if (found.functionId !== widget.functionId || found.mode !== 'call' || found.version !== widget.version) return hidden();
    execution = found;
  }
  return assertValid('WorkshopWidgetPage', { kind: 'function', widgetId: widget.id, functionId: widget.functionId, version: widget.version, parameters: signature.parameters, output: signature.output, deprecated: signature.deprecated, missing, execution });
}

/** POST /v1/apps/{id}/widgets/{widgetId}/executions: rotates the Function of the widget with the identity of the one who sees. 202 with running in progress. */
export async function runFunctionWidget(rt: Runtime, s: TenantSession, identity: ResolvedIdentity, id: string, widgetId: string, body: unknown, expected: number, key: string, ctx: Context): Promise<OntologyFunctionExecution | Denied> {
  if (!isValid('WorkshopFunctionRunRequest', body)) throw invalid('body');
  const functions = port(rt);
  const request = body as WorkshopFunctionRunRequest;
  const allowed = await access(rt, s, identity, id, 'read', ctx);
  if (allowed instanceof Denied) return allowed;
  const operation = 'apps.widget.function';
  const payload = digest({ ws: identity.principal.workspaceId, id, widgetId, request, expected });
  // The receipt only saves the reference; in the replay the owner Functions returns the execution if it is still from the person who asks.
  const replay = await beginIdempotent<{ executionId: string }>(s, identity.principal.subjectId, operation, key, payload);
  if (replay.replay) return functions.execution(s, identity, replay.replay.executionId, ctx);
  const found = await selected(rt, s, identity, id, widgetId, request.version, ctx, true);
  if (found instanceof Denied) return found;
  const { doc, widget, decision } = found;
  if (widget.kind !== 'function') throw invalid('widgetId');
  requireRevision(doc.application.revision, expected);
  const state = validateState(doc, request.state);
  const signature = await functions.inspect(s, identity, widget.functionId, widget.version, ctx);
  if (!signature) return hidden();
  const { args, missing } = argumentsOf(widget, signature.parameters, state);
  if (missing.length) throw new Refusal(422, 'invalid_schema', [{ field: 'state', reason: 'required' }], { message: `Choose a value for ${missing.join(', ')} first.` });
  const execution = await functions.start(s, identity, widget.functionId, widget.version, args, `wsf${digest({ operation, key, payload }).slice(7, 39)}`, ctx);
  if (execution instanceof Denied) return execution;
  await audit(s, identity, id, operation, decision.policyVersion, ctx, { widgetId, executionId: execution.id, functionId: widget.functionId, version: widget.version, document: doc.application.documentDigest });
  await finishIdempotent(s, identity.principal.subjectId, operation, key, payload, { executionId: execution.id });
  return execution;
}
