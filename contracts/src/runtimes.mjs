// DAT-110: explicit environment version; does not receive user image or library.
import { arr, digest, en, id, obj, ref, str } from './common.mjs';
export const runtimes = {
  RuntimeSelection: obj({ name: id, version: id }),
  RuntimeLibrary: obj({ name: str(128), version: str(64) }),
  RuntimeVersion: obj({ name: id, version: id, language: en('python', 'typescript', 'sql'), image: { type: 'string', pattern: '^[a-z0-9./:_-]+@sha256:[a-f0-9]{64}$', maxLength: 512 }, digest, libraries: arr(ref('RuntimeLibrary'), 0, 100), librariesDigest: digest, engineId: id }),
  RuntimeVersionPage: obj({ items: arr(ref('RuntimeVersion'), 0, 1000) }),
  RuntimeBinding: obj({ definition: ref('ResourceRef'), runtime: ref('RuntimeSelection') }),
};
const legacy = { name: 'python-3.12', version: '1', language: 'python', image: 'python@sha256:' + 'a'.repeat(64), digest: 'sha256:' + 'a'.repeat(64), libraries: [], librariesDigest: 'sha256:' + 'b'.repeat(64), engineId: 'python-sandbox' };
export const runtimeExamples = { RuntimeSelection: { name: legacy.name, version: legacy.version }, RuntimeLibrary: { name: 'numpy', version: '2.3.3' }, RuntimeVersion: legacy, RuntimeVersionPage: { items: [] }, RuntimeBinding: { definition: { tenantId: 't', workspaceId: 'w', kind: 'notebook', id: 'n', version: '1' }, runtime: { name: legacy.name, version: legacy.version } } };
export const runtimeRejected = Object.keys(runtimes).map(schema => ({ schema, name: schema + ': obrigatório', data: {} }));
runtimeRejected.push({ schema: 'RuntimeVersion', name: 'Runtime: tag móvel recusada', data: { ...legacy, image: 'python:3.12' } });
export const runtimeEndpoints = [['get', '/v1/runtimes', 'fundacao', 'RuntimeVersionPage'], ['get', '/v1/runtimes/{name}/versions/{version}', 'fundacao', 'RuntimeVersion']];
