import {cliText} from '../strings.ts';
import type { Command, OptionSpec } from '../types.ts';
import { parity } from '../parity.ts';
import { printJson, renderTable } from '../output.ts';
import { CLI_VERSION } from '../version.ts';

export const globalOptions: Record<string, OptionSpec> = {
  profile: { type: 'string', short: 'p', description: cliText.datacubecfgProfileDefaultDefaultOrDatacubeConfig },
  output: { type: 'string', short: 'o', description: cliText.outputFormatTextDefaultOrJson },
  debug: { type: 'boolean', description: cliText.showHttpRequestsTokensAreAlwaysMasked },
  'log-level': { type: 'string', description: cliText.debugInfoWarnDefaultOrError },
  help: { type: 'boolean', short: 'h', description: cliText.showThisHelp },
};

const optionLines = (options: Record<string, OptionSpec>): string[] => {
  const rows = Object.entries(options).map(([name, o]) => [`${o.short ? `-${o.short}, ` : '    '}--${name}${o.type === 'string' ? cliText.value2 : ''}`, o.description] as const);
  const width = Math.max(0, ...rows.map(r => r[0].length));
  return rows.map(([flag, description]) => `  ${flag.padEnd(width)}  ${description}`);
};

export function rootHelp(registry: readonly Command[]): string {
  const groups = new Map<string, Command[]>();
  for (const c of registry) groups.set(c.path[0]!, [...(groups.get(c.path[0]!) ?? []), c]);
  const lines = [`datacube ${CLI_VERSION}${cliText.datacubeCliDatabricksCliNamesAndBehavior}`, '', cliText.usageDatacubeGroupCommandArgumentsFlags, '', cliText.commands];
  for (const [group, cmds] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const single = cmds.length === 1 && cmds[0]!.path.length === 1;
    lines.push(single ? `  ${group.padEnd(14)}${cmds[0]!.summary}` : `  ${group.padEnd(14)}${cmds.map(c => c.path[1]).join(', ')}`);
  }
  lines.push('', cliText.globalFlags, ...optionLines(globalOptions), '', cliText.useDatacubeGroupHelpOrDatacubeHelp, cliText.useDatacubeHelpParityForTheDatabricks);
  return lines.join('\n') + '\n';
}

export function groupHelp(group: string, registry: readonly Command[]): string {
  const cmds = registry.filter(c => c.path[0] === group);
  const width = Math.max(...cmds.map(c => c.path.join(' ').length));
  return [`${cliText.usageDatacube}${group}${cliText.commandFlags}`, '', cliText.commands, ...cmds.map(c => `  ${c.path.join(' ').padEnd(width)}  ${c.summary}`), ''].join('\n') + '\n';
}

export function commandHelp(cmd: Command): string {
  const lines = [cmd.summary, '', `${cliText.usageDatacube}${cmd.path.join(' ')}${cmd.usage ? ` ${cmd.usage}` : ''} [flags]`];
  if (cmd.options && Object.keys(cmd.options).length) lines.push('', 'Flags:', ...optionLines(cmd.options));
  lines.push('', cliText.globalFlags, ...optionLines(globalOptions));
  return lines.join('\n') + '\n';
}

export const helpCommand: Command = {
  path: ['help'],
  summary: cliText.showHelpUseParityForTheDatabricks,
  usage: cliText.groupCommand,
  options: { parity: { type: 'boolean', description: cliText.printParityTableDatabricksCommandDatacubeCommand } },
  async run(ctx) {
    if (ctx.flags.parity === true) {
      if (ctx.globals.output === 'json') return printJson(ctx, parity);
      const table = renderTable(parity, [
        { header: 'Databricks', get: r => r.databricks }, { header: 'Datacube', get: r => r.datacube }, { header: cliText.state, get: r => r.state === 'lacuna' ? cliText.gap : r.state === 'fora' ? cliText.outOfScopeLabel : r.state },
        { header: cliText.stage, get: r => r.stage }, { header: cliText.route, get: r => r.route }, { header: cliText.note, get: r => r.note },
      ]);
      const count = (s: string) => parity.filter(r => r.state === s).length;
      ctx.out.stdout(`${table}\n\nok: ${count('ok')}${cliText.gapCount}${count('lacuna')}${cliText.outOfScope}${count('fora')}${cliText.e1E2AndE3Delivered}`);
      return;
    }
    const target = ctx.registry.find(c => c.path.join(' ') === ctx.args.join(' '));
    if (target) return ctx.out.stdout(commandHelp(target));
    if (ctx.args.length && ctx.registry.some(c => c.path[0] === ctx.args[0])) return ctx.out.stdout(groupHelp(ctx.args[0]!, ctx.registry));
    ctx.out.stdout(rootHelp(ctx.registry));
  },
};
