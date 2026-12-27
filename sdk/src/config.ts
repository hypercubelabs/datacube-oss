import {sdkText} from './strings.ts';
// Configuration and profiles, in the style of Databricks unified authentication.
// Value precedence: explicit argument > environment variable > configuration file profile.
//   DATACUBE_HOST, DATACUBE_TOKEN, DATACUBE_CONFIG_PROFILE (standard DEFAULT), DATACUBE_CONFIG_FILE (standard ~/.datacubecfg)
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from './errors.ts';
import { parseIni, upsertIniSection } from './ini.ts';
import { maskToken } from './mask.ts';
import { writeSecretFile } from './secure-file.ts';

export type ConfigSource = 'argument' | 'environment' | 'profile' | 'default' | 'unset';

export interface ConfigOptions {
  profile?: string | undefined;
  host?: string | undefined;
  token?: string | undefined;
  configFile?: string | undefined;
  /** Environment to be checked (standard: process.env). Useful in testing. */
  env?: Record<string, string | undefined> | undefined;
}

export interface ConfigDescription {
  host: string | undefined;
  token: string;
  profile: string;
  configFile: string;
  sources: Record<'host' | 'token' | 'profile' | 'configFile', ConfigSource>;
}

const DEFAULT_PROFILE = 'DEFAULT';

export function defaultConfigFile(env: Record<string, string | undefined> = process.env): string {
  return env.DATACUBE_CONFIG_FILE || join(env.USERPROFILE || env.HOME || homedir(), '.datacubecfg');
}

export function normalizeHost(host: string): string {
  const trimmed = host.trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ConfigError(`${sdkText.invalidHost}${host}${sdkText.useTheFullAddressEGHttps}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ConfigError(`${sdkText.invalidHost}${host}${sdkText.httpOrHttpsOnly}`);
  return trimmed;
}

/** Values solved. Token is exposed only by `token`; any printing or serialization is masked. */
export class Config {
  readonly host: string | undefined;
  readonly profile: string;
  readonly configFile: string;
  readonly sources: ConfigDescription['sources'];
  readonly #token: string | undefined;

  constructor(v: { host: string | undefined; token: string | undefined; profile: string; configFile: string; sources: ConfigDescription['sources'] }) {
    this.host = v.host;
    this.#token = v.token;
    this.profile = v.profile;
    this.configFile = v.configFile;
    this.sources = v.sources;
  }

  get token(): string | undefined {
    return this.#token;
  }
  get tokenMasked(): string {
    return maskToken(this.#token);
  }

  /** Orientation failed if host or token is missing. */
  assertComplete(): { host: string; token: string } {
    const missing: string[] = [];
    if (!this.host) missing.push(sdkText.hostHostDatacubeHostOrHostIn);
    if (!this.#token) missing.push(sdkText.tokenTokenDatacubeTokenOrTokenIn);
    if (missing.length) {
      throw new ConfigError(`${sdkText.incompleteConfigurationMissing}${missing.join('; ')}${sdkText.profileLabel}${this.profile}${sdkText.at}${this.configFile}${sdkText.configureHint}`);
    }
    return { host: this.host!, token: this.#token! };
  }

  describe(): ConfigDescription {
    return { host: this.host, token: this.tokenMasked, profile: this.profile, configFile: this.configFile, sources: this.sources };
  }
  toJSON(): ConfigDescription {
    return this.describe();
  }
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `Config ${JSON.stringify(this.describe())}`;
  }
}

function pick(arg: string | undefined, envValue: string | undefined, fromProfile: string | undefined): [string | undefined, ConfigSource] {
  if (arg !== undefined && arg !== '') return [arg, 'argument'];
  if (envValue) return [envValue, 'environment'];
  if (fromProfile) return [fromProfile, 'profile'];
  return [undefined, 'unset'];
}

export function resolveConfig(options: ConfigOptions = {}): Config {
  const env = options.env ?? process.env;
  const configFile = options.configFile || env.DATACUBE_CONFIG_FILE || defaultConfigFile({});
  const configFileSource: ConfigSource = options.configFile ? 'argument' : env.DATACUBE_CONFIG_FILE ? 'environment' : 'default';

  let profile = DEFAULT_PROFILE;
  let profileSource: ConfigSource = 'default';
  if (options.profile) {
    profile = options.profile;
    profileSource = 'argument';
  } else if (env.DATACUBE_CONFIG_PROFILE) {
    profile = env.DATACUBE_CONFIG_PROFILE;
    profileSource = 'environment';
  }

  const hostGiven = Boolean(options.host || env.DATACUBE_HOST);
  const tokenGiven = Boolean(options.token || env.DATACUBE_TOKEN);
  // Graphically requested profile (flag or DATACUBE_CONFIG_PROFILE): the file is always read and the profile needs to exist.
  const needFile = !(hostGiven && tokenGiven) || profileSource !== 'default';
  let section: Record<string, string> | undefined;
  if (needFile) {
    if (existsSync(configFile)) {
      section = parseIni(readFileSync(configFile, 'utf8')).get(profile);
      if (!section && profileSource !== 'default') throw new ConfigError(`${sdkText.profile}${profile}${sdkText.doesNotExistIn}${configFile}`);
    } else if (profileSource !== 'default') {
      throw new ConfigError(`${sdkText.configurationFileNotFound}${configFile}${sdkText.profile2}${profile}")`);
    }
  }

  const [host, hostSource] = pick(options.host, env.DATACUBE_HOST, section?.host);
  const [token, tokenSource] = pick(options.token, env.DATACUBE_TOKEN, section?.token);
  return new Config({
    host: host ? normalizeHost(host) : undefined,
    token,
    profile,
    configFile,
    sources: { host: hostSource, token: tokenSource, profile: profileSource, configFile: configFileSource },
  });
}

export interface ProfileEntry {
  name: string;
  host: string | undefined;
  token: string;
}

/** File profiles, with the token already masked. */
export function listProfiles(configFile?: string, env: Record<string, string | undefined> = process.env): ProfileEntry[] {
  const file = configFile || defaultConfigFile(env);
  if (!existsSync(file)) return [];
  return [...parseIni(readFileSync(file, 'utf8')).entries()].map(([name, v]) => ({ name, host: v.host, token: maskToken(v.token) }));
}

/** Saves (or updates) a profile while keeping the rest of the file; the file is readable only by the owner. */
export function saveProfile(configFile: string, profile: string, values: { host: string; token: string }): void {
  const current = existsSync(configFile) ? readFileSync(configFile, 'utf8') : '';
  writeSecretFile(configFile, upsertIniSection(current, profile, { host: normalizeHost(values.host), token: values.token }));
}
