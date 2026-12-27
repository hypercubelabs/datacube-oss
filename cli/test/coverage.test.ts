// CLI coverage: Every registered command runs against the fake server that notes the requests (the same as the SDK test).
// It is not possible for a command to ask for a path outside the OpenAPI contract or if the coverage of the routes released to token falls below the floor.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { run, registry } from '../src/main.ts';
import { contract, coverage, routeOf, startRecorder } from '../../sdk/test/coverage-kit.ts';
import type { Hit } from '../../sdk/test/coverage-kit.ts';

/** Floor cover (routes released for token with command in CLI). Only climbs. */
const CLI_FLOOR = 402;
/** Local or interactive commands: they do not call the API the way this test measures. */
// `setup window` opens a local page and waits for the person (Mac Installer): does not call the Datacube API.
const SKIP = new Set(['configure', 'auth profiles', 'auth describe', 'auth env', 'version', 'completion', 'help', 'mcp', 'setup window']);
/** Argument values that the command validates before calling the API. */
const VALUES: Record<string, string[]> = {
  'ingestions decide-drift': ['x', 'evolve'], 'data-classification review': ['x', 'tagged'], 'data-classification set-auto-tagging': ['class.email', 'active'],
  'certification set': ['dataset', 'x', 'certified'], 'fs mkdir': ['dc:/Volumes/a/b/c/z'], 'tess-agents feedback': ['x', 'x', 'x', 'good'],
};
const BODY = JSON.stringify({ version: 'v1', securable: 'catalog:a', cron: '* * * * *', statement: 'select * from a.b.c', datasets: [], tags: [] });

const dir = mkdtempSync(join(tmpdir(), 'dc-cov-'));
const localFile = join(dir, 'dados.csv');
writeFileSync(localFile, 'a,b\n1,2\n');

/** A positional argument value, by the text of `usage` (`variant` changes the target of comments and presence). */
function positional(usage: string | undefined, count: number, variant: 'heuristic' | 'plain' | 'notebook'): string[] {
  const tokens = (usage ?? '').split(/\s+/).filter(t => t && !t.startsWith('('));
  return Array.from({ length: count }, (_, i) => {
    const t = (tokens[i] ?? '').replace(/[<>[\]"]/g, '');
    if (variant === 'plain') return 'x';
    if (/catalog\.schema\.(table|function)/.test(t)) return 'a.b.c';
    if (/catalog\.schema/.test(t)) return 'a.b';
    if (/query\|notebook/.test(t)) return variant === 'notebook' ? 'notebook' : 'query';
    if (/Volumes/.test(t) || t === 'destination') return 'dc:/Volumes/a/b/c/d';
    if (/file|source/.test(t)) return localFile;
    if (/url/.test(t)) return 'https://example.invalid/x.dbc';
    if (/sql|text|descri/.test(t)) return 'select * from a.b.c';
    if (/^[A-Z]+$/.test(t)) return t;
    return 'a';
  });
}

let server: Awaited<ReturnType<typeof startRecorder>>;
const perCommand = new Map<string, Hit[]>();

before(async () => {
  server = await startRecorder();
  const env = { DATACUBE_HOST: server.url, DATACUBE_TOKEN: 'dcpat.t.c.segredo', DATACUBE_CONFIG_FILE: join(dir, 'cfg') };
  for (const command of registry) {
    const key = command.path.join(' ');
    if (SKIP.has(key) || SKIP.has(command.path[0]!)) continue;
    const count = command.maxArgs !== undefined && command.maxArgs <= 5 ? command.maxArgs : command.minArgs ?? 0;
    for (const variant of ['heuristic', 'plain', 'notebook', 'title'] as const) {
      const args = VALUES[key] && variant === 'heuristic' ? VALUES[key]! : positional(command.usage, count, variant === 'title' ? 'heuristic' : variant);
      const flags: string[] = [];
      if (command.options?.json && variant !== 'title') flags.push('--json', BODY);
      if (command.options?.etag) flags.push('--etag', '"1"');
      if (command.options?.['job-id']) flags.push('--job-id', 'x');
      if (command.options?.tags) flags.push('--tags', 't');
      if (command.options?.description) flags.push('--description', 'd');
      if (command.options?.sql) flags.push('--sql', 'select * from a.b.c');
      if (command.options?.all && variant === 'title') flags.push('--all');
      if (command.options?.['no-wait']) flags.push('--no-wait');
      if (command.options?.['password-stdin']) flags.push('--password-stdin');
      if (command.options?.file && /export/.test(key)) flags.push('--file', join(dir, 'saida'));
      if (command.options?.cron) flags.push('--cron', '* * * * *');
      if (command.options?.title && variant === 'title') flags.push('--title', 't');
      const start = server.hits.length;
      const io = { stdout: () => {}, stderr: () => {}, env, stdin: Readable.from(['senha\n']) as never };
      await Promise.race([run([...command.path, ...args, ...flags], io).catch(() => 1), new Promise(resolve => setTimeout(resolve, 3000))]);
      const list = perCommand.get(key) ?? [];
      list.push(...server.hits.slice(start));
      perCommand.set(key, list);
    }
  }
});

after(async () => { await server?.close(); });

test('all CLI\'s request is a OpenAPI contract route', () => {
  const outside = [...perCommand].flatMap(([command, hits]) => hits.filter(h => !routeOf(contract, h)).map(h => `${command}: ${h.method} ${h.path}`));
  assert.deepEqual([...new Set(outside)], []);
});

test(`CLI coverage: at least ${CLI_FLOOR} routes released for token`, () => {
  const { covered, total, missing } = coverage([...perCommand.values()].flat());
  process.stdout.write(`# CLI cobre ${covered.size} de ${total} rotas liberadas para token (${Math.round((100 * covered.size) / total)}%)\n`);
  if (process.env.DATACUBE_COVERAGE_HITS) writeFileSync(process.env.DATACUBE_COVERAGE_HITS, JSON.stringify([...perCommand.values()].flat()));
  if (process.env.DATACUBE_COVERAGE_MISSING) process.stdout.write(`${missing.map(m => `#   falta ${m}`).join('\n')}\n`);
  assert.ok(covered.size >= CLI_FLOOR, `coverage dropped: ${covered.size} < ${CLI_FLOOR}`);
});
