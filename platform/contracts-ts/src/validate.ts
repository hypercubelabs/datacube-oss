// AJV validators of v1 contracts. Adapted by copy of spikes/api/src/contracts.ts (without importing from spikes/).
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { ContractName } from './generated/types.ts';

const schema = JSON.parse(readFileSync(new URL('./generated/datacube.schema.json', import.meta.url), 'utf8'));

// strict:false because schema uses x-owner/x-concept notes; no coercion or silent removal.
const ajv = new Ajv2020({ strict: false, allErrors: false, coerceTypes: false, removeAdditional: false });
// ajv-formats is CommonJS: the callable function comes by export default.
(addFormats as unknown as (instance: Ajv2020) => void)(ajv);
ajv.addSchema(schema, 'contracts');

type Validator = ReturnType<Ajv2020['compile']>;
const validators = new Map<ContractName, Validator>();

function validatorFor(name: ContractName): Validator {
  let validator = validators.get(name);
  if (!validator) {
    validator = ajv.compile({ $ref: `contracts#/$defs/${name}` });
    validators.set(name, validator);
  }
  return validator;
}

export function isValid(name: ContractName, value: unknown): boolean {
  return Boolean(validatorFor(name)(value));
}

export class ContractViolation extends Error {
  readonly contract: ContractName;
  constructor(contract: ContractName) {
    // Never includes the value rejected in the message: it may contain sensitive data.
    super(`invalid_${contract}`);
    this.name = 'ContractViolation';
    this.contract = contract;
  }
}

export function assertValid<T>(name: ContractName, value: T): T {
  if (!isValid(name, value)) throw new ContractViolation(name);
  return value;
}

// JSON Schema australia (e.g. `parameters` of a capability catalogue tool).
const loose = new Ajv2020({ strict: false, allErrors: false, coerceTypes: false, removeAdditional: false });
(addFormats as unknown as (instance: Ajv2020) => void)(loose);
const compiled = new Map<string, Validator>();
export function isValidSchema(schema: Record<string, unknown>, value: unknown): boolean {
  const key = JSON.stringify(schema);
  let validator = compiled.get(key);
  if (!validator) {
    if (compiled.size >= 256) compiled.clear();
    validator = loose.compile(schema);
    compiled.set(key, validator);
  }
  return Boolean(validator(value));
}
