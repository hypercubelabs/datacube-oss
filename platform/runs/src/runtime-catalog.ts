// Versioned runtime catalog (DAT-110). Jobs, notebooks, pipelines, UDFs and functions select `name@version`.
// Each entry pins an image digest, language and library versions. treeDigest identifies the read-only library directory.
// The engine adapter.json supplies the image, command, mounts and limits enforced by the dispatcher and proxy.
// runtime-catalog.test.ts checks consistency between the catalog and adapters.
// Add a separate entry for each release, such as python-3.12-data@2. Definitions pinned to @1 keep using @1
// until explicitly updated.
import { Refusal } from '@datacube/contracts-ts';

export type RuntimeLanguage = 'python' | 'typescript';
export interface RuntimeLibrary { name: string; version: string }
/** Engine and registered runtime (`runtime/<id>@1` artefact) that execute a code type in this catalog runtime. */
export interface RuntimeEngineBinding { engineId: string; runtimeId: string }

export interface CatalogRuntime {
  name: string;
  version: string;
  language: RuntimeLanguage;
  description: string;
  /** Image base always by digest (adapter refuses mobile tag). */
  image: string;
  libraries: readonly RuntimeLibrary[];
  /** treeDigest from the library folder (the same as the adaptiver); null when there is only the default language library. */
  librariesDigest: string | null;
  /** Lock with exact versions and hashes, from where the paste is reconstructed reproducibly. */
  lock: string | null;
  /** `code`: functions, jobs, notebooks and Functions; `sql`: the SQL engine that runs the Python UDFs of this runtime (only where there is DuckDB with numpy). */
  engines: { code: RuntimeEngineBinding; sql?: RuntimeEngineBinding };
  /** Runtime of old definitions, which didn't record runtime. */
  default: boolean;
}

const pythonImage = 'python@sha256:c00fc7b44d844b6da22861ec24af43968a5200eac4ec607b4725d585165d6b49';

export const runtimeCatalog: readonly CatalogRuntime[] = [
  {
    name: 'python-3.12', version: '1', language: 'python', default: true,
    description: 'CPython 3.12 só com a biblioteca padrão (o runtime de antes da DAT-110).',
    image: pythonImage, libraries: [], librariesDigest: null, lock: null,
    engines: { code: { engineId: 'python-sandbox', runtimeId: 'python-3.12' } },
  },
  {
    name: 'python-3.12-data', version: '1', language: 'python', default: false,
    description: 'CPython 3.12 com numpy, pandas, pyarrow e DuckDB fixados por hash; executa UDFs Python no SQL.',
    image: pythonImage,
    libraries: [
      { name: 'numpy', version: '2.5.3' }, { name: 'pandas', version: '3.0.6' }, { name: 'pyarrow', version: '25.0.1' }, { name: 'duckdb', version: '1.5.6' },
      { name: 'python-dateutil', version: '2.9.0.post0' }, { name: 'six', version: '1.17.0' }, { name: 'tzdata', version: '2026.4' },
    ],
    librariesDigest: 'sha256:64d8cdb99940a6890e0ac9224673625fb57143bf8e40a24c53bb944200224ea3',
    lock: 'adapters/runtimes/python-3.12-data/requirements.lock',
    engines: { code: { engineId: 'python-data', runtimeId: 'python-3.12-data' }, sql: { engineId: 'duckdb-data', runtimeId: 'duckdb-python-3.12-data' } },
  },
  {
    name: 'python-3.12-data', version: '2', language: 'python', default: false,
    description: 'CPython 3.12 com as bibliotecas de dados e Plotly para gráficos interativos nos notebooks.',
    image: pythonImage,
    libraries: [
      { name: 'numpy', version: '2.5.3' }, { name: 'pandas', version: '3.0.6' }, { name: 'pyarrow', version: '25.0.1' }, { name: 'duckdb', version: '1.5.6' },
      { name: 'plotly', version: '6.9.0' }, { name: 'narwhals', version: '2.26.0' }, { name: 'packaging', version: '26.3' },
      { name: 'python-dateutil', version: '2.9.0.post0' }, { name: 'six', version: '1.17.0' }, { name: 'tzdata', version: '2026.4' },
    ],
    librariesDigest: 'sha256:3d4af39927c727219ba740f78677501f37ecc45c224cb68c4c8672798da5bbf4',
    lock: 'adapters/runtimes/python-3.12-data-v2/requirements.lock',
    engines: { code: { engineId: 'python-data-v2', runtimeId: 'python-3.12-data' } },
  },
  {
    name: 'python-3.12-ml', version: '1', language: 'python', default: false,
    description: 'CPython 3.12 com scikit-learn para treinos interativos e Autologging.',
    image: pythonImage,
    libraries: [
      { name: 'numpy', version: '2.5.3' }, { name: 'pandas', version: '3.0.6' }, { name: 'pyarrow', version: '25.0.1' }, { name: 'duckdb', version: '1.5.6' },
      { name: 'plotly', version: '6.9.0' }, { name: 'narwhals', version: '2.26.0' }, { name: 'packaging', version: '26.3' },
      { name: 'python-dateutil', version: '2.9.0.post0' }, { name: 'six', version: '1.17.0' }, { name: 'tzdata', version: '2026.4' },
      { name: 'scikit-learn', version: '1.9.1' }, { name: 'scipy', version: '1.18.1' }, { name: 'joblib', version: '1.6.0' },
      { name: 'threadpoolctl', version: '3.7.0' }, { name: 'cloudpickle', version: '3.1.2' },
    ],
    librariesDigest: 'sha256:fc77cbf0196658ca4976e71d04fca29905aca35eb9dc494c0159cbc7214e4d07',
    lock: 'adapters/runtimes/python-3.12-ml/requirements.lock',
    engines: { code: { engineId: 'python-ml', runtimeId: 'python-3.12-ml' } },
  },
  {
    name: 'node-22', version: '1', language: 'typescript', default: false,
    description: 'Node.js 22 para Functions em TypeScript (compilado ao publicar a versão, nunca no sandbox).',
    image: 'node@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9', libraries: [], librariesDigest: null, lock: null,
    engines: { code: { engineId: 'node-22', runtimeId: 'node-22' } },
  },
];

export const runtimeLabel = (runtime: Pick<CatalogRuntime, 'name' | 'version'>): string => `${runtime.name}@${runtime.version}`;
export const runtimeLabelPattern = /^([a-z0-9][a-z0-9.-]{0,62})@([1-9][0-9]{0,8})$/;
export const defaultRuntime = (language: RuntimeLanguage): CatalogRuntime | null => runtimeCatalog.find(runtime => runtime.language === language && runtime.default) ?? null;

/** `nome@versão` -> catalog runtime. Unversioned name (mobile tag) and nonexistent version are rejected: the version is always explicit. */
export function findRuntime(label: string): CatalogRuntime | null {
  const match = runtimeLabelPattern.exec(label);
  if (!match) return null;
  return runtimeCatalog.find(runtime => runtime.name === match[1] && runtime.version === match[2]) ?? null;
}

/** Like `findRuntime`, but refuses with 422 (`runtime` field) which is not in the catalogue or is not of the language requested. */
export function requireRuntime(label: string, language: RuntimeLanguage, field = 'runtime'): CatalogRuntime {
  const runtime = findRuntime(label);
  if (!runtime || runtime.language !== language) throw new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }]);
  return runtime;
}

/** Runtime of the catalog that has this runtime registered (`runtime/<id>`) as code engine or SQL. */
export const runtimeOfRegistered = (runtimeId: string, version = '1'): CatalogRuntime | null =>
  runtimeCatalog.find(runtime => runtime.version === version && (runtime.engines.code.runtimeId === runtimeId || runtime.engines.sql?.runtimeId === runtimeId)) ?? null;
