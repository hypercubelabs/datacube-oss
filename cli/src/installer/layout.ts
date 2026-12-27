// Where the installation made by CLI lives on this computer. All under a single folder (default ~/.datacube, or DATACUBE_ROOT):
//
//   bin/datacube[.exe] itself CLI (installed by install.sh / install.ps1)
//   releases/<version>/ open installation package (distribution/ and connectors/, no source
//   code) home/ DATACUBE_HOME scripts: secrets, installation.json, backups. It's between versions.
//   installation logs/logs and updates home/endereco.env
//   own address (optional): DATACUBE_PUBLIC_URL and DATACUBE_BIND, read by datacube.sh/.ps1
//   state.json version in use, port, Compose project and preferences
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PUBLIC_RELEASES_URL, releasesUrl } from './releases.ts';

export type Env = Record<string, string | undefined>;

export interface InstallState {
  schema: 1;
  version: string;
  port: number;
  project: string;
  installedAt: string;
  updatedAt?: string;
  /** Last query to the version manifest. */
  lastCheck?: { at: string; latest: string };
}

export const DEFAULT_PORT = 8470;
export const DEFAULT_PROJECT = 'datacube';

/** Compose design for a new installation: the default on the default port; another port, a proper name (datacub-<port>), so that
 * a second installation on the same computer never recreates the containers of the first. */
export function projectFor(port: number): string {
  return port === DEFAULT_PORT ? DEFAULT_PROJECT : `${DEFAULT_PROJECT}-${port}`;
}

export class Layout {
  readonly root: string;
  /** Compose project for a new installation (DATACUBE_PROJECT). Another name avoids colliding with an existing installation. */
  readonly project: string | undefined;
  constructor(env: Env) {
    this.root = env.DATACUBE_ROOT || join(homedir(), '.datacube');
    this.project = env.DATACUBE_PROJECT || undefined;
  }
  get bin(): string { return join(this.root, 'bin'); }
  get releases(): string { return join(this.root, 'releases'); }
  get home(): string { return join(this.root, 'home'); }
  get logs(): string { return join(this.root, 'logs'); }
  get stateFile(): string { return join(this.root, 'state.json'); }
  /** Full installation bookmark (`setup` finished well once). The Mac app decides for it between opening Datacube and Setup. */
  get setupDoneFile(): string { return join(this.root, 'setup-done'); }
  release(version: string): string { return join(this.releases, version); }
  script(version: string): string {
    return join(this.release(version), 'distribution', 'cli', process.platform === 'win32' ? 'datacube.ps1' : 'datacube.sh');
  }

  readState(): InstallState | null {
    try {
      const s = JSON.parse(readFileSync(this.stateFile, 'utf8')) as InstallState;
      return s && s.schema === 1 && typeof s.version === 'string' ? s : null;
    } catch { return null; }
  }

  writeState(state: InstallState): void {
    mkdirSync(this.root, { recursive: true });
    const tmp = `${this.stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
    renameSync(tmp, this.stateFile);
  }

  /** What the Settings › Advanced screen reads: latest version view and progress of the update (update-status.ts). */
  get updateStatusFile(): string { return join(this.home, 'updates', 'status.json'); }
  /** Last new version query; there is also for those who installed only CLI. */
  get updateCheckFile(): string { return join(this.root, 'update-check.json'); }
  get preferencesFile(): string { return join(this.root, 'preferences.json'); }

  /** Does CLI update itself when opening? Off by default; it also applies to those who installed only CLI. Datacube always asks before. */
  get autoUpdateCli(): boolean {
    try { return (JSON.parse(readFileSync(this.preferencesFile, 'utf8')) as { autoUpdateCli?: unknown }).autoUpdateCli === true; } catch { return false; }
  }
  set autoUpdateCli(on: boolean) {
    mkdirSync(this.root, { recursive: true });
    writeFileSync(this.preferencesFile, JSON.stringify({ autoUpdateCli: on }) + '\n');
  }
  get credentialsFile(): string { return join(this.root, 'credentials.json'); }

  /** One-mirror credentials only apply to the selected source, never to the public website. */
  accessKey(env: Env): string | undefined {
    const source = releasesUrl(env);
    if (source === PUBLIC_RELEASES_URL) return undefined;
    if (env.DATACUBE_RELEASES_TOKEN) return env.DATACUBE_RELEASES_TOKEN;
    try {
      const saved = JSON.parse(readFileSync(this.credentialsFile, 'utf8')) as { source?: string; releasesToken?: string };
      return saved.source === source ? saved.releasesToken : undefined;
    } catch { return undefined; }
  }

  saveAccessKey(key: string, env: Env): void {
    const source = releasesUrl(env);
    if (source === PUBLIC_RELEASES_URL) return;
    mkdirSync(this.root, { recursive: true });
    writeFileSync(this.credentialsFile, JSON.stringify({ source, releasesToken: key }) + '\n', { mode: 0o600 });
    try { chmodSync(this.credentialsFile, 0o600); } catch { /* Windows: the user folder is already his only */ }
  }

  /** Installation's own address (optional), read by the package scripts every up. */
  get addressFile(): string { return join(this.home, 'endereco.env'); }

  /** Address by which the browser opens this installation: DATACUBE_PUBLIC_URL, otherwise home/endereco.env, otherwise http://127.0.0.1:<porta>. */
  publicUrl(port: number, env: Env = {}): string {
    const fromEnv = env.DATACUBE_PUBLIC_URL ? validPublicUrl(env.DATACUBE_PUBLIC_URL) : null;
    if (fromEnv) return fromEnv;
    try {
      for (const line of readFileSync(this.addressFile, 'utf8').split(/\r?\n/)) {
        if (line.startsWith('DATACUBE_PUBLIC_URL=')) { const url = validPublicUrl(line.slice(20)); if (url) return url; }
      }
    } catch { /* no file: only on this computer */ }
    return `http://127.0.0.1:${port}`;
  }

  /** Saves (or, with null, deletes) your own address. The next up applies: login, cookie and identity follow this address. */
  writeAddress(url: string | null, bind?: string): void {
    if (url === null) { rmSync(this.addressFile, { force: true }); return; }
    mkdirSync(this.home, { recursive: true });
    const lines = ['# Endereço pelo qual o navegador abre o Datacube (datacube address). Apague este arquivo e rode datacube start para voltar a 127.0.0.1.',
      `DATACUBE_PUBLIC_URL=${url}`, ...(bind ? [`DATACUBE_BIND=${bind}`] : [])];
    const tmp = `${this.addressFile}.tmp`;
    writeFileSync(tmp, lines.join('\n') + '\n');
    renameSync(tmp, this.addressFile);
  }

  /** Installation made by CLI and the package still in place. */
  installed(): InstallState | null {
    const state = this.readState();
    return state && existsSync(this.script(state.version)) ? state : null;
  }
}

/** Compose project name: lowercase, digits, - and _, starting with letter or digit. */
export function validProject(value: unknown): string | null {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(value) ? value : null;
}

/** Port valid for local address (the same rules as datacube.sh). */
export function validPort(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : null;
}

/** Accepted own address (the same datacube.sh rules): http(s), lowercase name or IPv4, optional port, no path.
 * Returns the normalized form (no end bar and no default schema port) or null. */
export function validPublicUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(https?):\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*)(:([0-9]{1,5}))?\/?$/.exec(value.trim());
  if (!m) return null;
  const [, scheme, host] = m, port = m[7];
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return null;
  const standard = (scheme === 'http' && port === '80') || (scheme === 'https' && port === '443');
  return `${scheme}://${host}${port !== undefined && !standard ? `:${port}` : ''}`;
}

/** IPv4 interface where the port opens (DATACUBE_BIND). */
export function validBind(value: unknown): string | null {
  return typeof value === 'string' && /^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$/.test(value) ? value : null;
}

/** 2.4 GB, 310 MB: the size as people read. */
export function humanBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}

export function humanDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m} min ${s % 60} s`;
}
