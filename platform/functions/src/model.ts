// Functions Model on ontology (DAT-120): proofreading of draft, TypeScript compilation (on server when publishing or testing; sandbox only runs
// JavaScript), the module that sandbox runs (person code plus a shell that delivers arguments and captures logs) and the readout typed result.
// Only builds text: the person code is only executed in the isolated worker of the chosen runtime.
import { stripTypeScriptTypes } from 'node:module';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import type { ArtifactManifest, Budget, FunctionOutput, FunctionParameter, FunctionResult, OntologyFunctionVersionRequest, ResourceRef, TypedValue } from '@datacube/contracts-ts';
import { contentDigest, requireRuntime } from '@datacube/runs';
import type { CatalogRuntime } from '@datacube/runs';

export type Language = 'typescript' | 'python';
export type Draft = Omit<OntologyFunctionVersionRequest, 'version'>;
export const invalid = (field = 'body') => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
export const functionIdOf = (apiName: string) => `ofn-${apiName}`;
export const artifactVersionOf = (version: string) => `v${version}`;
/** Version of TESTE (Live Preview): the draft definition by digest, never listed or callable as published version. */
export const testArtifactVersionOf = (draftDigest: string) => `test-${draftDigest.slice(7, 39)}`;
export const argumentsParameter = '__datacube_args';
/** Function logs on receipt: lines and size of each. */
export const maxLogLines = 100;
export const maxLogLineChars = 1000;
/** Maximum size of the JSON arguments (objects already read as callers) that goes to the sandbox: the limit of a TypedValue contract text. */
export const maxArgumentChars = 100_000;
const MiB = 1024 ** 2;
/** Budget of an execution (pool can download, never climb). Same for test and call. */
export const functionBudget = (): Budget => ({ cpuMillis: 10_000, memoryBytes: 256 * MiB, timeoutSeconds: 30, inputBytes: 262_144, outputBytes: 262_144, egressHosts: [], maxCalls: 0 });

/** Draft: catalog runtime of the same language of Function (always explicit version), unnamed parameters and objects with type. */
export function checkDraft(language: Language, draft: Draft): CatalogRuntime {
  const runtime = requireRuntime(draft.runtime, language, 'runtime');
  const names = draft.parameters.map(p => p.name);
  if (new Set(names).size !== names.length || names.includes(argumentsParameter)) throw invalid('parameters');
  if (/\b__datacube_[A-Za-z0-9_]*\b/.test(draft.source)) throw invalid('source');
  if (draft.source.includes('\u0000')) throw invalid('source');
  return runtime;
}

/** TypeScript -> JavaScript (removal of Node types without running anything). Syntax that requires transformation (enum, namespace) is refused with motive. */
export function compileTypeScript(source: string): string {
  try {
    return stripTypeScriptTypes(source, { mode: 'strip' });
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0]!.slice(0, 300) : 'TypeScript inválido';
    throw new Refusal(400, 'invalid_schema', [{ field: 'source', reason: 'invalid' }], { errorClass: 'parse', message });
  }
}

/** Python module executed by the worker: named arguments, captured print as log, result and error within the envelope (the function error does not drop the receipt). */
export function pythonModule(source: string, entrypoint: string): string {
  return `import contextlib as _dc_context
import io as _dc_io
import json as _dc_json

_DC_SOURCE = ${JSON.stringify(source)}

def main(parameters, secrets):
    class _Logs(_dc_io.TextIOBase):
        def __init__(self):
            self.lines = []
            self.partial = ''
            self.truncated = False
        def write(self, text):
            for line in text.splitlines(True):
                self.partial += line[:${maxLogLineChars}+1]
                if len(self.partial) > ${maxLogLineChars}:
                    self.truncated = True
                    self.partial = self.partial[:${maxLogLineChars}]
                if line.endswith('\\n'):
                    self.add(self.partial.rstrip('\\n'))
                    self.partial = ''
            return len(text)
        def add(self, line):
            if len(self.lines) >= ${maxLogLines}:
                self.truncated = True
                return
            self.truncated = self.truncated or len(line) > ${maxLogLineChars}
            self.lines.append(line[:${maxLogLineChars}])
    logs = _Logs()
    arguments = _dc_json.loads(parameters[${JSON.stringify(argumentsParameter)}])
    namespace = {'__name__': '__function__'}
    result = {'format': 'datacube.function.v1'}
    try:
        with _dc_context.redirect_stdout(logs), _dc_context.redirect_stderr(logs):
            exec(compile(_DC_SOURCE, '<function>', 'exec'), namespace)
            function = namespace.get(${JSON.stringify(entrypoint)})
            if not callable(function):
                raise NameError(${JSON.stringify(`${entrypoint} is not defined`)})
            result['value'] = function(**arguments)
        _dc_json.dumps(result['value'], allow_nan=False)
    except MemoryError:
        raise
    except BaseException as error:
        result.pop('value', None)
        result['error'] = (type(error).__name__ + ': ' + str(error))[:1000]
    if logs.partial:
        logs.add(logs.partial)
    result['logs'] = logs.lines
    result['logsTruncated'] = logs.truncated
    return result
`;
}

/** JavaScript module executed by the node-22 worker: the compiled code and, after it, the entry of the shell (arguments in the declared order, captured console). */
export function javascriptModule(compiled: string, entrypoint: string, parameterNames: readonly string[]): string {
  return `
  const __datacube_logs = [], __datacube_format = values => values.map(v => typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })()).join(' ');
  let __datacube_truncated = false;
  const __datacube_log = (...values) => { for (const line of __datacube_format(values).split('\\n')) { if (__datacube_logs.length >= ${maxLogLines}) { __datacube_truncated = true; return; } __datacube_truncated ||= line.length > ${maxLogLineChars}; __datacube_logs.push(line.slice(0, ${maxLogLineChars})); } };
  for (const name of ['log', 'info', 'warn', 'error', 'debug']) globalThis.console[name] = __datacube_log;
  ${compiled}
;export async function __datacube_main(parameters) {
  const args = JSON.parse(parameters[${JSON.stringify(argumentsParameter)}]);
  try {
    if (typeof ${entrypoint} !== 'function') throw new ReferenceError(${JSON.stringify(`${entrypoint} is not defined`)});
    const value = await ${entrypoint}(${parameterNames.map(name => `args[${JSON.stringify(name)}]`).join(', ')});
    JSON.stringify(value === undefined ? null : value);
    return { format: 'datacube.function.v1', value: value === undefined ? null : value, logs:__datacube_logs, logsTruncated: __datacube_truncated };
  } catch (error) {
    if (error instanceof RangeError && /heap|memory/i.test(String(error.message))) throw error;
    return { format: 'datacube.function.v1', error: ((error && error.name) || 'Error') + ': ' + String(error && error.message !== undefined ? error.message : error).slice(0, 900), logs:__datacube_logs, logsTruncated: __datacube_truncated };
  }
}
`;
}

/** Published body (fundacao.artifacts, kind function) of draft, with runtime fixed (the record of artifacts records the bond). */
export function definitionContent(language: Language, draft: Draft, runtime: CatalogRuntime): string {
  const engineRuntime = runtime.engines.code.runtimeId;
  const selection = { name: engineRuntime, version: runtime.version };
  if (language === 'python') return JSON.stringify({ language: 'python', entrypoint: 'main', source: pythonModule(draft.source, draft.entrypoint), secrets: [], outputs: [], runtime: selection });
  return JSON.stringify({ language: 'typescript', entrypoint: '__datacube_main', source: javascriptModule(compileTypeScript(draft.source), draft.entrypoint, draft.parameters.map(p => p.name)), runtime: selection });
}

export function functionArtifact(ref: ResourceRef, semver: string, content: string): { manifest: ArtifactManifest; content: string } {
  const hash = contentDigest(content);
  return { content, manifest: { ref: { ...ref, kind: 'artifact' }, kind: 'function', semver, state: 'published', digest: hash, schemaVersion: '1', apiCompatibility: { min: '1.0.0', max: '1.9.9' }, runtimeCompatibility: { min: '1.0.0', max: '1.9.9' }, dependencies: [], permissions: [], sbomDigest: hash, provenanceDigest: hash, signature: { keyId: 'datacube-sem-assinatura', algorithm: 'ed25519', value: 'function-de-usuario-sem-assinatura' } } };
}

export const draftDigest = (language: Language, draft: Draft): string => digest({ language, draft });

/** Simple argument value (TypedValue) for JSON delivered to function: same mapping of object properties. */
export function argumentValue(parameter: FunctionParameter, value: TypedValue): unknown {
  if (value.type === 'null') return null;
  const expected = parameter.type;
  if (expected !== value.type) throw invalid(`arguments.${parameter.name}`);
  if (value.type === 'integer') { const n = Number(value.value); return Number.isSafeInteger(n) ? n : value.value; }
  if (value.type === 'double') return Number(value.value);
  return value.value;
}

const scalarTypes = ['string', 'integer', 'double', 'decimal', 'boolean', 'date', 'timestamp'] as const;
type Scalar = typeof scalarTypes[number];
function typed(type: Scalar, value: unknown): TypedValue | null {
  if (value === null || value === undefined) return { type: 'null', value: null };
  let out: unknown = null;
  if (type === 'string' && typeof value === 'string') out = { type, value };
  if (type === 'boolean' && typeof value === 'boolean') out = { type, value };
  if (type === 'integer' && (typeof value === 'number' && Number.isSafeInteger(value) || typeof value === 'string' && /^-?(0|[1-9][0-9]*)$/.test(value))) out = { type, value: String(value) };
  if (type === 'double' && typeof value === 'number' && Number.isFinite(value)) out = { type, value: Object.is(value, -0) ? '-0.0' : String(value) };
  if (type === 'decimal' && (typeof value === 'number' && Number.isFinite(value) || typeof value === 'string')) out = { type, value: String(value) };
  if (type === 'date' && typeof value === 'string') out = { type, value };
  if (type === 'timestamp' && typeof value === 'string') out = { type, value, timezone: 'UTC' };
  return out !== null && isValid('TypedValue', out) ? out as TypedValue : null;
}
const objectRef = (value: unknown): { typeId: string; objectId: string } | null => {
  const objectId = typeof value === 'string' ? value : value && typeof value === 'object' ? (value as { objectId?: unknown }).objectId : null;
  if (typeof objectId !== 'string') return null;
  const at = objectId.indexOf(':');
  return at > 0 ? { typeId: objectId.slice(0, at), objectId } : null;
};

/** JSON value returned by function -> FunctionResult of declared type; what does not match with declaration is null (execution fails with invalid_output). */
export function typedResult(output: FunctionOutput, value: unknown): FunctionResult | null {
  if (value === null || value === undefined) return output.type === 'ontologyEdits' || output.type === 'list' || output.type === 'objectList' ? null : { type: 'null' };
  let result: FunctionResult | null = null;
  if ((scalarTypes as readonly string[]).includes(output.type)) {
    const one = typed(output.type as Scalar, value);
    result = one ? { type: output.type, value: one } : null;
  } else if (output.type === 'list' && Array.isArray(value)) {
    const values = value.map(item => typed(output.itemType!, item));
    result = values.every(Boolean) ? { type: 'list', values: values as TypedValue[] } : null;
  } else if (output.type === 'object') {
    const ref = objectRef(value);
    result = ref && ref.typeId === output.objectType ? { type: 'object', objects: [ref] } : null;
  } else if (output.type === 'objectList' && Array.isArray(value)) {
    const refs = value.map(objectRef);
    result = refs.every(ref => ref && ref.typeId === output.objectType) ? { type: 'objectList', objects: refs as Array<{ typeId: string; objectId: string }> } : null;
  } else if (output.type === 'ontologyEdits' && Array.isArray(value)) {
    result = { type: 'ontologyEdits', edits: value as FunctionResult['edits'] };
  }
  return result && isValid('FunctionResult', result) ? result : null;
}

/** Envelope the shell returns (checked in the sink before storing). */
export interface Envelope { format: 'datacube.function.v1'; value?: unknown; error?: string; logs: string[]; logsTruncated: boolean; usage?:{cpuMillis:number;maxProcessResidentBytes:number} }
export function envelope(value: unknown, outputBytes: number): Envelope {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Buffer.byteLength(JSON.stringify(value)) > outputBytes) throw invalid('output');
  const v = value as Envelope;
  const keys = Object.keys(v).filter(k=>k!=='usage').sort().join(',');
  if (v.format !== 'datacube.function.v1' || !['format,logs,logsTruncated,value', 'error,format,logs,logsTruncated'].includes(keys)) throw invalid('output');
  if (!Array.isArray(v.logs) || v.logs.length > maxLogLines || v.logs.some(line => typeof line !== 'string' || line.length > maxLogLineChars) || typeof v.logsTruncated !== 'boolean') throw invalid('output');
  if (v.error !== undefined && (typeof v.error !== 'string' || v.error.length > 1000)) throw invalid('output');
  if(v.usage&&(Object.keys(v.usage).sort().join(',')!=='cpuMillis,maxProcessResidentBytes'||Object.values(v.usage).some(n=>!Number.isSafeInteger(n)||n<0)))throw invalid('output');
  return v;
}

export type { FunctionParameter, FunctionOutput };
