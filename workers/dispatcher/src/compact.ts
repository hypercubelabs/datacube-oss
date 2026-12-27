import { libsDirsFromEnv, loadProfiles } from './profiles.ts';
import type { RuntimeProfile } from './profiles.ts';
import { appLibsDirsFromEnv, loadAppProfiles } from './app-profiles.ts';

export function installedAppRuntime(root:string,env:Readonly<Record<string,string|undefined>>=process.env){
  if(env.DATACUBE_APPS!=='on')return undefined;
  const profiles=loadAppProfiles(root,{libsDirs:appLibsDirsFromEnv(env),stampsDir:env.DATACUBE_RUNTIME_STAMPS});
  const limits={memoryBytes:Number(env.DATACUBE_APPS_MEMORY_BYTES??536870912),nanoCpus:Number(env.DATACUBE_APPS_NANO_CPUS??1_000_000_000)};
  const maxRunning=Number(env.DATACUBE_APPS_MAX_RUNNING??2);
  if(!Number.isSafeInteger(limits.memoryBytes)||!Number.isSafeInteger(limits.nanoCpus)||limits.nanoCpus<100_000_000||limits.nanoCpus>8_000_000_000||!Number.isSafeInteger(maxRunning)||maxRunning<1||maxRunning>16)throw new Error('invalid Apps limits');
  if(!profiles.length||profiles.some(p=>limits.memoryBytes<p.sandbox.minMemoryBytes||limits.memoryBytes>p.sandbox.maxMemoryBytes))throw new Error('Unavailable Apps runtime');
  const worker=env.DATACUBE_WORKER_PYTHON_VOLUME,libs=env.DATACUBE_APPS_PYTHON_VOLUME;
  if(worker&&(!libs||![worker,libs].every(v=>/^[a-z0-9][a-z0-9_-]*$/.test(v))))throw new Error('invalid Apps runtime volumes');
  return {limits,maxRunning,profiles:worker&&libs?profiles.map(p=>({...p,workerDir:worker,libs:p.libs?{...p.libs,dir:libs}:null})):profiles};
}
// Names come from the installer, never from the job. Named volumes avoid host bind incompatible with Docker Desktop.
export function installedProfiles(root: string) {
  const databaseEnabled = process.env.DATACUBE_DATABASE_CONNECTORS === 'on';
  const customConnector=process.env.DATACUBE_CUSTOM_CONNECTORS==='on';
  if(customConnector&&!databaseEnabled)throw new Error('Custom Connector requires gateway connectors');
  if(databaseEnabled && !process.env.DATACUBE_DATABASE_EGRESS_SOCKET_HOST) throw new Error('Configure socket font in host Docker');
  const profiles = loadProfiles(root, { database: databaseEnabled, customConnector, databaseSocket:process.env.DATACUBE_DATABASE_EGRESS_SOCKET_HOST, libsDirs: libsDirsFromEnv(process.env), stampsDir: process.env.DATACUBE_RUNTIME_STAMPS || undefined, onSkip: (engineId, reason) => console.warn(`${engineId} engine out of the list: ${reason}`) });
  if(databaseEnabled && !profiles.some(p=>p.engineId==='database-python'))throw new Error('runtime database not checked');
  if(customConnector&&!profiles.some(p=>p.engineId==='custom-python'))throw new Error('Runtime Custom Connector not verified');
  // Supplier Drivers (Teradata, DAT-248 CON-03): Named volume that administrator fills with install_vendor_driver.py; the database worker receives it read only.
  const vendorVolume = process.env.DATACUBE_WORKER_DATABASE_VENDOR_VOLUME;
  if (vendorVolume !== undefined && vendorVolume !== '' && !/^[a-z0-9][a-z0-9_-]*$/.test(vendorVolume)) throw new Error('invalid supplier driver volume');
  const withVendor = (list: RuntimeProfile[]): RuntimeProfile[] => vendorVolume ? list.map(profile => profile.engineId === 'database-python' ? { ...profile, vendorDrivers: { dir: vendorVolume, mountPoint: '/opt/datacube-database-vendor' } } : profile) : list;
  const volume = process.env.DATACUBE_WORKER_PYTHON_VOLUME;
  if (!volume) return withVendor(profiles);
  if(databaseEnabled && !process.env.DATACUBE_WORKER_DATABASE_VOLUME)throw new Error('mandatory database volume in compact installation');
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(volume)) throw new Error('invalid runtime volume');
  const libsVolume = process.env.DATACUBE_WORKER_DUCKDB_VOLUME;
  if (!libsVolume || !/^[a-z0-9][a-z0-9_-]*$/.test(libsVolume)) throw new Error('invalid DuckDB volume');
  if (!profiles.some(profile => profile.engineId === 'duckdb')) throw new Error('compact installation without verified DuckDB libraries');
  const previewVolume=process.env.DATACUBE_WORKER_DUCKDB_PREVIEW_VOLUME;
  if(previewVolume!==undefined&&!/^[a-z0-9][a-z0-9_-]*$/.test(previewVolume))throw new Error('invalid DuckDB preview volume');
  if(process.env.DATACUBE_WORKER_DATABASE_VOLUME&&!/^[a-z0-9][a-z0-9_-]*$/.test(process.env.DATACUBE_WORKER_DATABASE_VOLUME))throw new Error('invalid database volume');
  // Runtime python-3.12-data (DAT-110): only enter with the volume of it declared by the installer; old installation without the volume goes with the engines before.
  const dataVolume = process.env.DATACUBE_WORKER_PYTHON_DATA_VOLUME;
  if (dataVolume !== undefined && !/^[a-z0-9][a-z0-9_-]*$/.test(dataVolume)) throw new Error('invalid python-3.12-data volume');
  const dataV2Volume = process.env.DATACUBE_WORKER_PYTHON_DATA_V2_VOLUME;
  if (dataV2Volume !== undefined && !/^[a-z0-9][a-z0-9_-]*$/.test(dataV2Volume)) throw new Error('invalid python-3.12-data volume@2');
  const mlVolume=process.env.DATACUBE_WORKER_PYTHON_ML_VOLUME;
  if(mlVolume!==undefined&&!/^[a-z0-9][a-z0-9_-]*$/.test(mlVolume))throw new Error('invalid python-3.12-ml volume');
  const volumesByDataEngine: Record<string, string | undefined> = {
    'duckdb-preview':previewVolume,
    'custom-python':process.env.DATACUBE_WORKER_CUSTOM_VOLUME,
    'python-data':dataVolume, 'duckdb-data':dataVolume, 'python-data-v2':dataV2Volume, 'python-ml':mlVolume,
  };
  if(customConnector&&!/^[a-z0-9][a-z0-9_-]*$/.test(volumesByDataEngine['custom-python']??''))throw new Error('Invalid Custom Connector volume');
  const mediaVolume = process.env.DATACUBE_WORKER_MEDIA_VOLUME;
  const migrationVolume = process.env.DATACUBE_WORKER_MIGRATION_VOLUME;
  if (migrationVolume !== undefined && !/^[a-z0-9][a-z0-9_-]*$/.test(migrationVolume)) throw new Error('invalid SQLGlot volume');
  const semanticVolume=process.env.DATACUBE_WORKER_SEMANTIC_VOLUME;
  if(semanticVolume!==undefined&&!/^[a-z0-9][a-z0-9_-]*$/.test(semanticVolume))throw new Error('invalid semantic volume');
  if(mediaVolume!==undefined&&!/^[a-z0-9][a-z0-9_-]*$/.test(mediaVolume))throw new Error('invalid media volume');
  // loadProfiles has already checked the contents of the local readally mount. Only then will it change the origin of the bind by the Docker name.
  return withVendor(profiles.filter(profile => (profile.engineId !== 'migration-sql' || migrationVolume !== undefined) && (!Object.hasOwn(volumesByDataEngine,profile.engineId) || volumesByDataEngine[profile.engineId] !== undefined) && (profile.engineId!=='media-extraction'||mediaVolume!==undefined) && (profile.engineId!=='semantic-embedding'||semanticVolume!==undefined)).map(profile => ({ ...profile, workerDir: volume,
    ...(profile.engineId === 'migration-sql' && profile.libs && migrationVolume ? { libs: { ...profile.libs, dir: migrationVolume } } : {}),
    ...(profile.libs && volumesByDataEngine[profile.engineId] ? { libs: { ...profile.libs, dir: volumesByDataEngine[profile.engineId]! } } : {}),
    ...(profile.engineId === 'database-python' && profile.libs && process.env.DATACUBE_WORKER_DATABASE_VOLUME ? {libs:{...profile.libs,dir:process.env.DATACUBE_WORKER_DATABASE_VOLUME}}:{}),
    ...(profile.engineId === 'duckdb' && profile.libs ? { libs: { ...profile.libs, dir: libsVolume } } : {}),
    ...(profile.engineId === 'media-extraction' && profile.libs && mediaVolume ? { libs: { ...profile.libs, dir: mediaVolume } } : {}),
    ...(profile.engineId === 'semantic-embedding' && profile.libs && semanticVolume ? {libs:{...profile.libs,dir:semanticVolume}}:{}),
    sandbox: { ...profile.sandbox, maxMemoryBytes: Math.min(profile.sandbox.maxMemoryBytes, 512 * 1024 ** 2) } })));
}
