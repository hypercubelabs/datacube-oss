// F1 (DAT-37) gate configuration, read from the test container environment. Nothing here has fixed secret value: installation
// passwords and keys come from the files in the secret folder (F1_SECRETS), mounted read only by CLI.
//   F1_API installation gateway address (standard http://gateway:8080); by it passes all client access
//   F1_API_INTERNAL direct API address without gateway (http://api:8080 standard): only for internal routes (service -> service)
//   F1_SECRETS installation secret folder (standard /secrets)
//   F1_STATE Gate State Folder: test emitter key, sown world and results (standard / state) F1_SHARED
//   folder with the Public JWKS test issuer (idp-teste serves it; /shared default)
//   F1_VAULT folder with the master key of the vault of this round, only the API and this container (default
//   /vault) F1_ROUND short identifier of this round (in the ids of the test
//   tenants) F1_PROJECT Compose design (datacube standard), to find containers and volumes
//   Real F1_STORAGE (default): Polaris and SeaweedFS of installation; fake: memory publisher (local test without
//   Docker) F1_DOCKER 1 (default) connects the execution tests, which need Docker socket; 0 jumps
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const text = (name: string, fallback: string): string => process.env[name] || fallback;

export interface Config {
  api: string;
  apiInternal: string;
  secretsDir: string;
  stateDir: string;
  round: string;
  project: string;
  storage: 'real' | 'fake';
  docker: boolean;
}

export function config(): Config {
  return {
    api: text('F1_API', 'http://gateway:8080').replace(/\/+$/, ''),
    apiInternal: text('F1_API_INTERNAL', 'http://api:8080').replace(/\/+$/, ''),
    secretsDir: text('F1_SECRETS', '/secrets'),
    stateDir: text('F1_STATE', '/state'),
    round: text('F1_ROUND', 'local'),
    project: text('F1_PROJECT', 'datacube'),
    storage: process.env.F1_STORAGE === 'fake' ? 'fake' : 'real',
    docker: process.env.F1_DOCKER !== '0',
  };
}

/** Contents (no spaces at the tips) of a file from the installation's secret folder. */
export function secret(name: string, dir = config().secretsDir): string {
  return readFileSync(join(dir, name), 'utf8').trim();
}

export const hasSecret = (name: string, dir = config().secretsDir): boolean => existsSync(join(dir, name));

/** Why evidence with Docker or with real storage cannot run here (or null if they can). */
export function skipReason(need: 'docker' | 'storage'): string | false {
  const c = config();
  if (need === 'docker' && (!c.docker || c.storage === 'fake')) return 'prova com Docker: roda só na instalação real (gate f1), não no ensaio local';
  if (need === 'storage' && c.storage === 'fake') return 'prova com Polaris e SeaweedFS: roda só na instalação real (gate f1), não no ensaio local';
  return false;
}

export const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Repeat `check` until you return something real or break the deadline. */
export async function until<T>(check: () => Promise<T | undefined | false | null> | T | undefined | false | null, ms = 30_000, step = 200): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`condition not reached in ${ms} ms`);
    await wait(step);
  }
}
