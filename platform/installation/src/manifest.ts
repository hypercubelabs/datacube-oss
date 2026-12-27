// Installation description for GET /v1/installation: version, profile and services with digest and health. Nothing here is secret.
// Two fonts, both mounted by the Compose as read-only configs:
//   - installation.json, written by CLI on the first installation (id, date, version, profile);
//   - images.lock.json, the same image lock per digest used by Compose files.
import { readFileSync } from 'node:fs';
import { assertValid } from '@datacube/contracts-ts';
import type { Installation } from '@datacube/contracts-ts';
import { signInApps } from './sign-in-apps.ts';

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const digestPattern = /^sha256:[a-f0-9]{64}$/;

export interface InstallationInfo {
  installationId: string;
  installedAt: string;
  version: string;
  profile: 'compact' | 'distributed';
}

export interface ImageLockEntry {
  name: string;
  /** Compose service running the image; `null` for image used only as build base. */
  service: string | null;
  ref: string;
  version: string;
  /** Service running and finishing (Compose profile tools): is not part of the installation running. */
  transient?: boolean;
}

export interface InstallationManifest {
  info: InstallationInfo;
  images: ImageLockEntry[];
  /** ID (sha256) of the local API image, informed by CLI after build. */
  apiImageId?: string;
}

export type Health = Installation['components'][number]['health'];

export function digestOf(ref: string): string | undefined {
  const digest = ref.includes('@') ? ref.slice(ref.indexOf('@') + 1) : undefined;
  return digest && digestPattern.test(digest) ? digest : undefined;
}

export function parseInfo(text: string): InstallationInfo {
  const value = JSON.parse(text) as Partial<InstallationInfo>;
  if (!value || typeof value.installationId !== 'string' || !idPattern.test(value.installationId)) throw new Error('Invalid installation.json: installationId');
  if (typeof value.version !== 'string' || !idPattern.test(value.version)) throw new Error('installation.json: invalid version');
  if (typeof value.installedAt !== 'string' || !/Z$/.test(value.installedAt) || Number.isNaN(Date.parse(value.installedAt))) throw new Error('Invalid installation.json: installedAt');
  if (value.profile !== 'compact' && value.profile !== 'distributed') throw new Error('installation.json: invalid profile');
  return { installationId: value.installationId, installedAt: value.installedAt, version: value.version, profile: value.profile };
}

export function parseLock(text: string): ImageLockEntry[] {
  const value = JSON.parse(text) as { schema?: number; images?: Array<Partial<ImageLockEntry>> };
  if (value.schema !== 1 || !Array.isArray(value.images)) throw new Error('images.lock.json: Unknown format');
  return value.images.map(entry => {
    if (typeof entry.name !== 'string' || !idPattern.test(entry.name)) throw new Error('images.lock.json: invalid name');
    if (typeof entry.ref !== 'string' || !digestOf(entry.ref)) throw new Error(`images.lock.json: ${entry.name} without digest sha256`);
    if (typeof entry.version !== 'string' || !idPattern.test(entry.version)) throw new Error(`images.lock.json: ${entry.name} invalid version`);
    if (entry.service !== null && (typeof entry.service !== 'string' || !idPattern.test(entry.service))) throw new Error(`images.lock.json: ${entry.name} with invalid service`);
    return { name: entry.name, service: entry.service, ref: entry.ref, version: entry.version, ...(entry.transient === true ? { transient: true } : {}) };
  });
}

/** Loads the manifest through environment paths; `undefined` when the API runs outside of a CLI installation. */
export function loadManifest(env: NodeJS.ProcessEnv, readFile: (path: string) => string = path => readFileSync(path, 'utf8')): InstallationManifest | undefined {
  const infoPath = env.DATACUBE_INSTALLATION_FILE;
  const lockPath = env.DATACUBE_IMAGES_LOCK_FILE;
  if (!infoPath || !lockPath) return undefined;
  const manifest: InstallationManifest = { info: parseInfo(readFile(infoPath)), images: parseLock(readFile(lockPath)) };
  const imageId = env.DATACUBE_API_IMAGE_ID;
  if (imageId && digestPattern.test(imageId)) manifest.apiImageId = imageId;
  return manifest;
}

export interface BuildOptions {
  manifest: InstallationManifest;
  /** Health by Compose service name (`api`, `postgres`, ...). Absent service counts as unavailable. */
  health: Record<string, Health>;
  /** Migrations applied and equal to code (readyz condition). */
  migrationsApplied: boolean;
  tenantId?: string;
  workspaceId?: string;
  /** Table storage of this installation (Iceberg/Polaris catalog), when the API talks to it. */
  storage?: Installation['storage'];
}

export function computeState(health: Record<string, Health>, migrationsApplied: boolean): Installation['state'] {
  // Without database the platform does not operate; database without migrations is installation in progress; the rest is degradation.
  if (health.postgres === undefined || health.postgres === 'unavailable') return 'failed';
  if (!migrationsApplied) return 'installing';
  return Object.values(health).every(value => value === 'healthy') ? 'ready' : 'degraded';
}

export function buildInstallation(options: BuildOptions): Installation {
  const { manifest, health } = options;
  const scope = { tenantId: options.tenantId ?? 'installation', workspaceId: options.workspaceId ?? 'installation' };
  const components: Installation['components'] = [];
  if (manifest.apiImageId) components.push({ name: 'api', version: manifest.info.version, digest: manifest.apiImageId, health: health.api ?? 'unavailable' });
  for (const image of manifest.images) {
    if (image.service === null || image.transient) continue;
    components.push({ name: image.service, version: image.version, digest: digestOf(image.ref)!, health: health[image.service] ?? 'unavailable' });
  }
  return assertValid<Installation>('Installation', {
    ref: { ...scope, kind: 'installation', id: manifest.info.installationId, version: 'v1' },
    release: { ...scope, kind: 'release', id: `release-${manifest.info.version}`.slice(0, 128), version: 'v1' },
    profile: manifest.info.profile,
    state: computeState(health, options.migrationsApplied),
    components,
    installedAt: manifest.info.installedAt,
    ...(options.storage ? { storage: options.storage } : {}),
    signInApps: signInApps.map(app => ({ ...app })),
  });
}
