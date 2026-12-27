import {cliText} from './strings.ts';
import { installerCommands } from './installer/commands.ts';
import { parseArgs } from 'node:util';
import { WorkspaceClient, DatacubeError, redact } from '@datacube/sdk';
import type { LogEntry } from '@datacube/sdk';
import type { Command, Ctx, Flags, Globals, Io, OptionSpec } from './types.ts';
import { UsageError } from './output.ts';
import { coreCommands } from './commands/core.ts';
import { catalogCommands } from './commands/catalog.ts';
import { execCommands } from './commands/exec.ts';
import { platformCommands } from './commands/platform.ts';
import { ontologyCommands } from './commands/ontology.ts';
import { governanceCommands } from './commands/governance.ts';
import { extraCommands } from './commands/extras.ts';
import { tessExecCommand } from './commands/tess-exec.ts';
import {resumeCommand} from './commands/resume.ts';
import {mcpCommand} from './commands/mcp.ts';
import { commandHelp, globalOptions, groupHelp, helpCommand, rootHelp } from './commands/help.ts';
import { CLI_USER_AGENT } from './version.ts';

export const registry: readonly Command[] = [...installerCommands, ...coreCommands, ...catalogCommands, ...execCommands, ...platformCommands, ...ontologyCommands, ...governanceCommands, ...extraCommands, tessExecCommand, resumeCommand, mcpCommand, helpCommand];

const VALUE_FLAGS = new Set(['-p', '--profile', '-o', '--output', '--log-level']);
const BOOL_FLAGS = new Set(['--debug', '-h', '--help', '--version']);
const LEVELS = ['debug', 'info', 'warn', 'error'] as const;

/** Command words (before any flag of the command itself), skipping global flags. */
function leadingWords(argv: string[]): string[] {
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]!;
    if (t === '--') break;
    if (t.startsWith('-')) {
      if (VALUE_FLAGS.has(t)) { i++; continue; }
      if (BOOL_FLAGS.has(t) || [...VALUE_FLAGS].some(f => f.startsWith('--') && t.startsWith(`${f}=`))) continue;
      break;
    }
    words.push(t);
  }
  return words;
}

function resolveCommand(words: string[]): { command?: Command; group?: string } {
  for (let n = Math.min(2, words.length); n >= 1; n--) {
    const wanted = words.slice(0, n).join(' ');
    const command = registry.find(c => c.path.join(' ') === wanted);
    if (command) return { command };
  }
  if (words[0] && registry.some(c => c.path[0] === words[0])) return { group: words[0] };
  return {};
}

const toParseOptions = (options: Record<string, OptionSpec>) =>
  Object.fromEntries(Object.entries(options).map(([k, o]) => [k, { type: o.type, ...(o.short ? { short: o.short } : {}), ...(o.multiple ? { multiple: true } : {}) }]));

export async function run(argv: string[], io: Io): Promise<number> {
  const secrets: string[] = [];
  const out = {
    stdout: (text: string) => io.stdout(redact(text, secrets)),
    stderr: (text: string) => io.stderr(redact(text, secrets)),
  };
  let debug = false;
  try {
    const words = leadingWords(argv);
    if (argv.includes('--version') && words.length === 0) {
      argv = ['version'];
    }
    const { command: found, group } = resolveCommand(leadingWords(argv));
    const helpRequested = argv.includes('--help') || argv.includes('-h');

    if (!found) {
      if (group) { out.stdout(groupHelp(group, registry)); return helpRequested ? 0 : 1; }
      if (words.length === 0) { out.stdout(rootHelp(registry)); return 0; }
      throw new UsageError(`${cliText.unknownCommand}${words.join(' ')}${cliText.runDatacubeHelp}`);
    }
    if (helpRequested && found !== helpCommand) { out.stdout(commandHelp(found)); return 0; }

    let parsed;
    try {
      parsed = parseArgs({ args: argv, options: toParseOptions({ ...globalOptions, ...found.options }), allowPositionals: true, strict: true });
    } catch (e) {
      throw new UsageError(`${(e as Error).message}${cliText.runDatacubeHelp2}${found.path.join(' ')}".`);
    }
    const values = parsed.values as Flags;
    const args = parsed.positionals.slice(found.path.length);
    if (found.minArgs !== undefined && args.length < found.minArgs || found.maxArgs !== undefined && args.length > found.maxArgs) {
      throw new UsageError(`${cliText.unexpectedOrMissingArgumentsUsageDatacube}${found.path.join(' ')}${found.usage ? ` ${found.usage}` : ''}`);
    }

    const output = typeof values.output === 'string' ? values.output : 'text';
    if (output !== 'text' && output !== 'json') throw new UsageError(`${cliText.invalidOutput}${output}${cliText.useTextOrJson}`);
    const levelRaw = typeof values['log-level'] === 'string' ? values['log-level'] : values.debug === true ? 'debug' : 'warn';
    if (!(LEVELS as readonly string[]).includes(levelRaw)) throw new UsageError(`${cliText.invalidLogLevel}${levelRaw}"`);
    const logLevel = levelRaw as Globals['logLevel'];
    debug = logLevel === 'debug';
    const globals: Globals = { profile: typeof values.profile === 'string' ? values.profile : undefined, output, debug, logLevel };

    const log = (entry: LogEntry) => {
      if (LEVELS.indexOf(entry.level) >= LEVELS.indexOf(logLevel)) out.stderr(`[${entry.level}] ${entry.message}\n`);
    };
    let shared: WorkspaceClient | undefined;
    const ctx: Ctx = {
      globals, flags: values, args, out, io, secrets, registry,
      client(overrides) {
        if (!overrides && shared) return shared;
        const w = new WorkspaceClient({
          profile: overrides ? undefined : globals.profile, host: overrides?.host, token: overrides?.token,
          env: overrides ? { ...io.env, DATACUBE_HOST: undefined, DATACUBE_TOKEN: undefined, DATACUBE_CONFIG_PROFILE: undefined } : io.env,
          userAgentSuffix: CLI_USER_AGENT, log,
        });
        if (w.config.token) secrets.push(w.config.token);
        if (!overrides) shared = w;
        return w;
      },
    };
    await found.run(ctx);
    return 0;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    out.stderr(`${cliText.error}${message}\n`);
    if (debug && e instanceof Error && e.stack && !(e instanceof DatacubeError)) out.stderr(`${e.stack}\n`);
    return 1;
  }
}
