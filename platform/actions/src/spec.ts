// Registration of a definition: what the caller declares (`ActionSpecInput`) and PURA validation of this statement. The conference against the type of ontology (the
// property exists, is operational and has the parameter type) is the record, which consults the ontology; Here's all you decide by looking at the text.
import { Refusal, isValid } from '@datacube/contracts-ts';
import type { LogicalSchema } from '@datacube/contracts-ts';
import { actionIdPattern, limits } from './model.ts';
import type { ActionSpec, Invariant, Precondition, SetStep } from './model.ts';
import { parameterTypes } from './values.ts';

export interface ActionSpecInput {
  actionId: string;
  input: LogicalSchema;
  step: SetStep;
  /** Four eyes: the approver cannot be the person who originated the proposal (ADR-23). Pattern: no. */
  separationOfDuties?: boolean;
  proposalTtlSeconds?: number;
  approvalTtlSeconds?: number;
  timeoutSeconds?: number;
}

const propertyPattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const typeIdPattern = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const allowedKeys = ['actionId', 'input', 'step', 'separationOfDuties', 'proposalTtlSeconds', 'approvalTtlSeconds', 'timeoutSeconds'];

const invalid = (field: string): Refusal => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const unsupported = (field: string): Refusal => new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }]);

function ttl(name: string, value: unknown, range: { min: number; max: number; default: number }): number {
  if (value === undefined) return range.default;
  if (!Number.isInteger(value) || (value as number) < range.min || (value as number) > range.max) throw invalid(name);
  return value as number;
}

/**
 * * Validates the statement and returns the specification without the `typeVersion` field (which the record fills after consulting the ontology).
 * External effect, source property and steps beyond `set` do not exist in F2: they appear as unknown field (400) or unsupported capacity (422).
 */
export function checkSpecInput(value: unknown): { actionId: string; spec: Omit<ActionSpec, 'typeVersion'> } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid('definition');
  const input = value as Record<string, unknown>;
  // `writeback`, `externalEffects`, `compensation` and `approval` are requested for external effect or for approval without a person: closed on F2.
  for (const closed of ['writeback', 'externalEffects', 'compensation', 'approval', 'automation']) if (closed in input) throw unsupported(closed);
  for (const key of Object.keys(input)) if (!allowedKeys.includes(key)) throw invalid(key);
  const actionId = input.actionId;
  if (typeof actionId !== 'string' || !actionIdPattern.test(actionId)) throw invalid('actionId');
  if (!isValid('LogicalSchema', input.input)) throw invalid('input');
  const schema = input.input as LogicalSchema;
  if (schema.columns.length > limits.inputColumns || new Set(schema.columns.map(column => column.name)).size !== schema.columns.length) throw invalid('input');
  if (schema.columns.some(column => !(parameterTypes as readonly string[]).includes(column.type))) throw invalid('input');
  const step = input.step as Partial<SetStep> | null;
  if (typeof step !== 'object' || step === null || step.kind !== 'set') throw unsupported('step');
  if (Object.keys(step).some(key => !['kind', 'target', 'property', 'value'].includes(key))) throw invalid('step');
  const target = step.target as Partial<SetStep['target']> | undefined;
  const source = step.value as Partial<SetStep['value']> | undefined;
  if (typeof target !== 'object' || target === null || typeof target.parameter !== 'string' || typeof target.typeId !== 'string' || Object.keys(target).length !== 2) throw invalid('step.target');
  if (typeof source !== 'object' || source === null || typeof source.parameter !== 'string' || Object.keys(source).length !== 1) throw invalid('step.value');
  if (typeof step.property !== 'string' || !propertyPattern.test(step.property) || !typeIdPattern.test(target.typeId)) throw invalid('step');
  const targetColumn = schema.columns.find(column => column.name === target.parameter);
  const valueColumn = schema.columns.find(column => column.name === source.parameter);
  // The target object ID is a required text parameter. A separate parameter supplies the value.
  if (!targetColumn || targetColumn.type !== 'string' || targetColumn.nullable) throw invalid('step.target');
  if (!valueColumn || source.parameter === target.parameter) throw invalid('step.value');
  const separation = input.separationOfDuties;
  if (separation !== undefined && typeof separation !== 'boolean') throw invalid('separationOfDuties');
  const preconditions: Precondition[] = ['target-in-read-set', 'target-is-live'];
  const invariants: Invariant[] = ['operational-only', 'no-external-effects', 'single-object'];
  if (separation === true) invariants.push('separation-of-duties');
  return {
    actionId,
    spec: {
      input: schema,
      step: { kind: 'set', target: { parameter: target.parameter, typeId: target.typeId }, property: step.property, value: { parameter: source.parameter } },
      preconditions,
      invariants,
      proposalTtlSeconds: ttl('proposalTtlSeconds', input.proposalTtlSeconds, limits.proposalTtl),
      approvalTtlSeconds: ttl('approvalTtlSeconds', input.approvalTtlSeconds, limits.approvalTtl),
      timeoutSeconds: ttl('timeoutSeconds', input.timeoutSeconds, limits.timeout),
    },
  };
}
