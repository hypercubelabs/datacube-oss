import {cliText} from './strings.ts';
// Self-complete scripts generated from the command log (group and subcommand).
import type { Command } from './types.ts';

function groups(registry: readonly Command[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const c of registry) {
    const [group, sub] = c.path;
    if (!group) continue;
    const list = map.get(group) ?? [];
    if (sub) list.push(sub);
    map.set(group, list);
  }
  map.set('help', map.get('help') ?? []);
  return map;
}

export function completionScript(shell: 'bash' | 'zsh' | 'powershell', registry: readonly Command[]): string {
  const g = groups(registry);
  const top = [...g.keys()].sort();
  const globals = ['--profile', '--output', '--debug', '--log-level', '--help'];
  if (shell === 'powershell') {
    const table = [...g.entries()].map(([k, v]) => `    '${k}' = @(${v.sort().map(s => `'${s}'`).join(', ')})`).join('\n');
    return [
      cliText.datacubePowershellCompletionUsageDatacubeCompletionPowershell,
      '$script:DatacubeCommands = @{',
      table,
      '}',
      'Register-ArgumentCompleter -Native -CommandName datacube -ScriptBlock {',
      '  param($wordToComplete, $commandAst, $cursorPosition)',
      '  $words = @($commandAst.CommandElements | ForEach-Object { $_.ToString() })',
      '  $position = $words.Count - $(if ($wordToComplete) { 1 } else { 0 })',
      '  if ($position -le 1) { $script:DatacubeCommands.Keys | Sort-Object | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, "ParameterValue", $_) } }',
      '  elseif ($position -eq 2 -and $script:DatacubeCommands.ContainsKey($words[1])) { $script:DatacubeCommands[$words[1]] | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, "ParameterValue", $_) } }',
      '  else { ' + globals.map(f => `'${f}'`).join(', ') + ' | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, "ParameterName", $_) } }',
      '}',
      '',
    ].join('\n');
  }
  const cases = [...g.entries()].map(([k, v]) => `    ${k}) COMPREPLY=( $(compgen -W "${v.sort().join(' ')}" -- "$cur") ) ;;`).join('\n');
  if (shell === 'bash') {
    return [
      cliText.datacubeBashCompletionUsageSourceDatacubeCompletion,
      '_datacube() {',
      '  local cur="${COMP_WORDS[COMP_CWORD]}"',
      '  if [ "$COMP_CWORD" -eq 1 ]; then',
      `    COMPREPLY=( $(compgen -W "${top.join(' ')}" -- "$cur") )`,
      '  elif [ "$COMP_CWORD" -eq 2 ]; then',
      '    case "${COMP_WORDS[1]}" in',
      cases,
      '    esac',
      '  else',
      `    COMPREPLY=( $(compgen -W "${globals.join(' ')}" -- "$cur") )`,
      '  fi',
      '}',
      'complete -F _datacube datacube',
      '',
    ].join('\n');
  }
  const zcases = [...g.entries()].map(([k, v]) => `    ${k}) compadd ${v.sort().join(' ')} ;;`).join('\n');
  return [
    cliText.datacubeZshCompletionUsageSourceDatacubeCompletion,
    '_datacube() {',
    '  if (( CURRENT == 2 )); then',
    `    compadd ${top.join(' ')}`,
    '  elif (( CURRENT == 3 )); then',
    '    case "${words[2]}" in',
    zcases,
    '    esac',
    '  else',
    `    compadd -- ${globals.join(' ')}`,
    '  fi',
    '}',
    'compdef _datacube datacube',
    '',
  ].join('\n');
}
