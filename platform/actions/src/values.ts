// Validation of the entry of a tender against the definition entry contract. The rule is that of the operational writing of ontology (a column
// type value, content that PostgreSQL converts), applied in ENTRADA: proposal with invalid value never gets shown to those who approve.
import { Refusal } from '@datacube/contracts-ts';
import type { OntologyColumn, LogicalSchema, TypedValue } from '@datacube/contracts-ts';
import { acceptsValue as acceptsOntologyValue } from '@datacube/ontology';

/** Types that an action accepts as parameter (binary and geometry stay out). */
export const parameterTypes = ['string', 'integer', 'decimal', 'boolean', 'date', 'timestamp'] as const;

export const invalidParameter=(field:string,reason:'invalid'|'required'='invalid'):Refusal=>new Refusal(400,'invalid_schema',[{field,reason}],{message:reason==='required'?`Choose a value for ${field}.`:`Check ${field}. The value is not valid for this field.`});
const invalid = (field: string): Refusal => invalidParameter(field);
const required = (field: string): Refusal => invalidParameter(field,'required');

/** Larger text that an action entry accepts (the proposal is shown to the entire one who approves). */
export const maxStringLength = 2_000;

/**
 * * TypedValue is of the column type (or null, if the column accepts) and its content converts into PostgreSQL: it is the operating writing rule of ontology, the same
 * function (the proposal never shows who approves a value that writing would refuse), plus the text size limit and the exclusion of binary and geometry as parameter.
 */
export function acceptsValue(column: Pick<OntologyColumn, 'type' | 'nullable'>, value: unknown): value is TypedValue {
  if (!acceptsOntologyValue(column, value)) return false;
  return !(value.type === 'string' && value.value.length > maxStringLength);
}

/**
 * * The proposal entry: an object whose keys are columns of the entry contract, each column type value; non-endable column is mandatory. Unknown
 * key is 400 (the entry does not load anything that the definition did not declare). Returns the copied entry.
 */
export function validateInput(schema: LogicalSchema, input: unknown): Record<string, TypedValue> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw invalid('input');
  const given = input as Record<string, unknown>;
  const columns = new Map(schema.columns.map(column => [column.name, column]));
  for (const name of Object.keys(given)) if (!columns.has(name)) throw invalid(`input.${name}`);
  const checked: Record<string, TypedValue> = {};
  for (const column of schema.columns) {
    if (!(column.name in given)) {
      if (!column.nullable) throw required(`input.${column.name}`);
      continue;
    }
    const value = given[column.name];
    if (!acceptsValue(column, value)) throw invalid(`input.${column.name}`);
    checked[column.name] = value;
  }
  return checked;
}
