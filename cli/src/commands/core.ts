import {cliText} from '../strings.ts';
// Configuration, authentication and utilities (E1): configure, auth*, current-user, api, version, completion.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { ConfigError, DatacubeError, WorkspaceClient, listProfiles, maskToken, resolveConfig, saveProfile, defaultConfigFile } from '@datacube/sdk';
import type { HttpMethod } from '@datacube/sdk';
import type { Command, Ctx, Io } from '../types.ts';
import { CLI_VERSION } from '../version.ts';
import { UsageError, jsonOption, printJson, printList, printObject, readJsonFlag, str } from '../output.ts';
import { completionScript } from '../completion.ts';

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString('utf8');
}

/** Ask at the terminal. With `hidden`, nothing you type appears on the screen. */
async function ask(io: Io, prompt: string, hidden: boolean): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _enc, done) {
      if (!muted) process.stderr.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: io.stdin, output, terminal: true });
  process.stderr.write(prompt);
  muted = hidden;
  const answer = await new Promise<string>(resolve => rl.question('', resolve));
  rl.close();
  if (hidden) process.stderr.write('\n');
  return answer.trim();
}

const configure: Command = {
  path: ['configure'],
  summary: cliText.saveHostAndTokenInADatacubecfg,
  options: {
    host: { type: 'string', description: cliText.serverAddressOtherwiseUseDatacubeHostOr },
    'token-stdin': { type: 'boolean', description: cliText.readTheTokenFromStandardInputAutomatic },
  },
  maxArgs: 0,
  async run(ctx) {
    const { io } = ctx;
    const interactive = Boolean(io.stdin.isTTY);
    let host = str(ctx.flags.host) ?? io.env.DATACUBE_HOST;
    if (!host) {
      if (!interactive) throw new UsageError(cliText.provideHostOrDatacubeHost);
      host = await ask(io, cliText.datacubeHostEGHttpsDatacubeExample, false);
    }
    // Token: --token-stdin or, without terminal in the input, the standard input; then DATACUBE_TOKEN; finally the question without echo.
    let token: string | undefined;
    if (ctx.flags['token-stdin'] === true || !interactive) token = (await readAll(io.stdin)).trim();
    if (!token) token = io.env.DATACUBE_TOKEN;
    if (!token) {
      if (!interactive) throw new UsageError(cliText.provideATokenWithTokenStdinOr);
      token = await ask(io, cliText.personalTokenHidden, true);
    }
    if (!host || !token) throw new UsageError(cliText.hostAndTokenAreRequired);
    ctx.secrets.push(token);

    const profile = ctx.globals.profile ?? io.env.DATACUBE_CONFIG_PROFILE ?? 'DEFAULT';
    const configFile = io.env.DATACUBE_CONFIG_FILE || defaultConfigFile(io.env);
    const w = ctx.client({ host, token });
    const me = await w.currentUser.me();
    saveProfile(configFile, profile, { host, token });
    const result = { profile, configFile, host: w.config.host, token: maskToken(token), subjectId: me.principal.subjectId, tenantId: me.principal.tenantId, workspaceId: me.principal.workspaceId };
    if (ctx.globals.output === 'json') return printJson(ctx, result);
    ctx.out.stdout(`${cliText.profile3}${profile}${cliText.savedTo2}${configFile}\n`);
    printObject(ctx, result, ['host', 'token', 'subjectId', 'tenantId', 'workspaceId']);
  },
};

const authProfiles: Command = {
  path: ['auth', 'profiles'],
  summary: cliText.listConfigurationProfilesAndTheirValidity,
  options: { 'skip-validate': { type: 'boolean', description: cliText.doNotContactTheServer } },
  maxArgs: 0,
  async run(ctx) {
    const file = ctx.io.env.DATACUBE_CONFIG_FILE || defaultConfigFile(ctx.io.env);
    const profiles = listProfiles(file, ctx.io.env);
    const rows = [];
    for (const p of profiles) {
      let valid: string = cliText.notChecked;
      if (ctx.flags['skip-validate'] !== true) {
        if (!p.host || p.token === cliText.empty) valid = cliText.incomplete;
        else {
          try {
            const w = new WorkspaceClient({ profile: p.name, configFile: file, env: {}, retry: { maxRetries: 0 }, requestTimeoutMs: 8000 });
            if (w.config.token) ctx.secrets.push(w.config.token);
            await w.currentUser.me();
            valid = cliText.yes;
          } catch (e) {
            valid = e instanceof DatacubeError ? `${cliText.no}${e.status} ${e.code})` : cliText.noNoResponse;
          }
        }
      }
      rows.push({ name: p.name, host: p.host, token: p.token, valid });
    }
    printList(ctx, rows, [{ header: cliText.profile4, get: r => r.name }, { header: 'Host', get: r => r.host }, { header: 'Token', get: r => r.token }, { header: cliText.valid, get: r => r.valid }]);
  },
};

const authDescribe: Command = {
  path: ['auth', 'describe'],
  summary: cliText.showHostProfileConfigurationSourcesAndCurrent,
  maxArgs: 0,
  async run(ctx) {
    const cfg = resolveConfig({ profile: ctx.globals.profile, env: ctx.io.env });
    if (cfg.token) ctx.secrets.push(cfg.token);
    const info: Record<string, unknown> = {
      host: cfg.host ?? null, profile: cfg.profile, configFile: cfg.configFile, token: cfg.tokenMasked,
      sources: cfg.sources,
    };
    let failure: Error | undefined;
    if (cfg.host && cfg.token) {
      try {
        const me = await ctx.client().currentUser.me();
        info.user = { subjectId: me.principal.subjectId, subjectKind: me.principal.subjectKind, tenantId: me.principal.tenantId, workspaceId: me.principal.workspaceId };
        info.authentication = me.authentication;
        info.sessionExpiresAt = me.principal.sessionExpiresAt;
      } catch (e) {
        failure = e as Error;
        info.error = String((e as Error).message);
      }
    } else {
      failure = new ConfigError(cliText.configurationIsIncompleteRunDatacubeConfigure);
      info.error = failure.message;
    }
    if (ctx.globals.output === 'json') printJson(ctx, info);
    else {
      const u = info.user as { subjectId: string; tenantId: string; workspaceId: string } | undefined;
      printObject(ctx, {
        host: `${cfg.host ?? '-'} (${cfg.sources.host})`, profile: `${cfg.profile} (${cfg.sources.profile})`, configFile: `${cfg.configFile} (${cfg.sources.configFile})`,
        token: `${cfg.tokenMasked} (${cfg.sources.token})`, user: u?.subjectId, tenantId: u?.tenantId, workspaceId: u?.workspaceId, authentication: info.authentication, error: info.error,
      });
    }
    if (failure) throw failure;
  },
};

const authEnv: Command = {
  path: ['auth', 'env'],
  summary: cliText.showEnvironmentVariablesForTheProfileToken,
  maxArgs: 0,
  async run(ctx) {
    const cfg = resolveConfig({ profile: ctx.globals.profile, env: ctx.io.env });
    if (cfg.token) ctx.secrets.push(cfg.token);
    const env = { DATACUBE_HOST: cfg.host ?? '', DATACUBE_TOKEN: cfg.tokenMasked, DATACUBE_CONFIG_PROFILE: cfg.profile };
    if (ctx.globals.output === 'json') return printJson(ctx, { env });
    ctx.out.stdout(Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  },
};

const currentUserMe: Command = {
  path: ['current-user', 'me'],
  summary: cliText.showTheTokenOwnerGetV1Session,
  maxArgs: 0,
  async run(ctx) {
    const me = await ctx.client().currentUser.me();
    if (ctx.globals.output === 'json') return printJson(ctx, me);
    printObject(ctx, me, [
      ['subjectId', o => o.principal.subjectId], ['subjectKind', o => o.principal.subjectKind], ['tenantId', o => o.principal.tenantId], ['workspaceId', o => o.principal.workspaceId],
      ['groups', o => o.principal.groups.join(', ')], 'authentication', 'policyVersion', ['sessionExpiresAt', o => o.principal.sessionExpiresAt],
    ]);
  },
};

const apiMethods: [string, HttpMethod][] = [['get', 'GET'], ['post', 'POST'], ['put', 'PUT'], ['patch', 'PATCH'], ['delete', 'DELETE']];
const api: Command[] = apiMethods.map(([word, method]) => ({
  path: ['api', word],
  summary: `${method}${cliText.onAnyRouteAllowedForApiTokens}`,
  usage: cliText.pathEGV1Catalogs,
  options: { json: jsonOption, etag: { type: 'string', description: cliText.explicitIfMatch } },
  minArgs: 1,
  maxArgs: 1,
  async run(ctx: Ctx) {
    const path = ctx.args[0]!;
    if (!path.startsWith('/')) throw new UsageError(cliText.thePathMustStartWithEG);
    const body = readJsonFlag(ctx.flags.json, { camelize: false });
    const r = await ctx.client().apiClient.doRaw(method, path, { ...(body !== undefined ? { body } : {}), ...(str(ctx.flags.etag) ? { etag: str(ctx.flags.etag)! } : {}) });
    if (r.data !== undefined && r.data !== '') printJson(ctx, r.data);
  },
}));

const version: Command = {
  path: ['version'],
  summary: cliText.showTheCliVersion,
  maxArgs: 0,
  async run(ctx) {
    if (ctx.globals.output === 'json') return printJson(ctx, { cli: CLI_VERSION, node: process.version });
    ctx.out.stdout(`datacube ${CLI_VERSION}\n`);
  },
};

const completion: Command = {
  path: ['completion'],
  summary: cliText.generateShellCompletionBashZshOrPowershell,
  usage: 'bash|zsh|powershell',
  minArgs: 1,
  maxArgs: 1,
  async run(ctx) {
    const shell = ctx.args[0]!;
    if (shell !== 'bash' && shell !== 'zsh' && shell !== 'powershell') throw new UsageError(cliText.invalidShellUseBashZshOrPowershell);
    ctx.out.stdout(completionScript(shell, ctx.registry));
  },
};

export const coreCommands: Command[] = [configure, authProfiles, authDescribe, authEnv, currentUserMe, ...api, version, completion];
