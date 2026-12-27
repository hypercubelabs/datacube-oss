import { Refusal } from '@datacube/contracts-ts';
import { parseDocument } from 'yaml';

type ParameterType = 'string' | 'integer' | 'boolean';
interface ConnectionParameter {
  name: string;
  type: ParameterType;
  required: boolean;
  secret: boolean;
  description?: string;
  defaultValue?: string;
}
export interface CustomConnectorSpec {
  displayName: string | null;
  parameters: ConnectionParameter[];
  externalOptions: string[];
}

const optionName = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const unsupported = (): never => {
  throw new Refusal(400, 'invalid_schema', [{ field: 'connectionSpec', reason: 'invalid' }]);
};
function optionalFlag(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') return unsupported();
  return value;
}
function parameterType(value: unknown): ParameterType {
  if (value === 'string' || value === 'integer' || value === 'boolean') return value;
  return unsupported();
}

export function validOptionValue(type: ParameterType, value: string): boolean {
  if (value.length > 4096 || value.includes('\u0000')) return false;
  if (type === 'integer') return /^-?(0|[1-9][0-9]*)$/.test(value);
  if (type === 'boolean') return value === 'true' || value === 'false';
  return true;
}

export function parseCustomConnectorSpec(source: string): CustomConnectorSpec {
  if (Buffer.byteLength(source) > 16_384) return unsupported();
  const doc = parseDocument(source, { schema: 'core', uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length) return unsupported();
  let parsed: unknown;
  try { parsed = doc.toJS({ maxAliasCount: 0 }); }
  catch { return unsupported(); }
  if (!object(parsed)) return unsupported();
  const name = parsed.display_name;
  if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 128)) return unsupported();
  const connection = parsed.connection;
  if (connection !== undefined && !object(connection)) return unsupported();
  const declarations = connection?.parameters ?? [];
  if (!Array.isArray(declarations) || declarations.length > 32) return unsupported();
  const names = new Set<string>();
  const parameters = declarations.map(value => {
    if (!object(value) || typeof value.name !== 'string' || !optionName.test(value.name) || names.has(value.name)) return unsupported();
    names.add(value.name);
    const type = parameterType(value.type);
    const secret = optionalFlag(value.secret);
    const parameter: ConnectionParameter = { name: value.name, type, required: optionalFlag(value.required), secret };
    if (value.description !== undefined) {
      if (typeof value.description !== 'string' || value.description.length > 1024) return unsupported();
      parameter.description = value.description;
    }
    if (value.default !== undefined) {
      if (secret || !['string', 'boolean', 'number'].includes(typeof value.default)) return unsupported();
      const defaultValue = String(value.default);
      if (!validOptionValue(type, defaultValue)) return unsupported();
      parameter.defaultValue = defaultValue;
    }
    return parameter;
  });
  const allowlist = parsed.external_options_allowlist ?? '';
  if (typeof allowlist !== 'string') return unsupported();
  const externalOptions = allowlist.trim() ? allowlist.split(',').map(name => name.trim()) : [];
  if (externalOptions.length > 64 || new Set(externalOptions).size !== externalOptions.length || externalOptions.some(name => !optionName.test(name))) return unsupported();
  return { displayName: typeof name === 'string' ? name.trim() : null, parameters, externalOptions };
}
