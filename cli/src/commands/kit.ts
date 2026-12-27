import {cliText} from '../strings.ts';
// Common parts of E4 groups (ontology, governance, IA and the rest of API): body, If-Match, output and a short way to declare commands.
import { collect } from '@datacube/sdk';
import type { WorkspaceClient } from '@datacube/sdk';
import type { Command, Ctx, OptionSpec } from '../types.ts';
import { UsageError, jsonOption, limitOption, limitOptions, printJson, printList, printObject, readJsonFlag, str } from '../output.ts';

export const etagOption = { type: 'string', description: cliText.explicitIfMatchTheCliReadsThe2 } as const;
export const idemOption = { type: 'string', description: cliText.explicitIdempotencyKeyReusingAKeyDoes } as const;
export { jsonOption, limitOption };

/** Mandatory body of `--json`. */
export function body<T = never>(ctx: Ctx, what: string): T {
  const json = readJsonFlag(ctx.flags.json);
  if (!json) throw new UsageError(`${cliText.provideABodyWithJsonJsonOr}${what})`);
  return json as T;
}

/** Optional body of `--json` (empty object without flag). */
export const optionalBody = <T = never>(ctx: Ctx): T => (readJsonFlag(ctx.flags.json) ?? {}) as T;

export const flag = (ctx: Ctx, name: string): string | undefined => str(ctx.flags[name]);
export const bool = (ctx: Ctx, name: string): boolean | undefined => (ctx.flags[name] === true ? true : undefined);
/** `--etag` and `--idempotency-key` for SDK. */
export const write = (ctx: Ctx): { etag?: string; idempotencyKey?: string } => ({
  ...(flag(ctx, 'etag') ? { etag: flag(ctx, 'etag')! } : {}), ...(flag(ctx, 'idempotency-key') ? { idempotencyKey: flag(ctx, 'idempotency-key')! } : {}),
});
export const idem = (ctx: Ctx): { idempotencyKey?: string } => (flag(ctx, 'idempotency-key') ? { idempotencyKey: flag(ctx, 'idempotency-key')! } : {});
export const done = (ctx: Ctx, text: string): void => ctx.out.stdout(ctx.globals.output === 'json' ? '{}\n' : `${text}\n`);
export const lim = limitOptions;

export const show = (ctx: Ctx, value: unknown, fields?: readonly (string | [string, (o: any) => unknown])[]): void => printObject(ctx, value, fields);
export const json = printJson;

type Col<T> = [header: string, get: (row: T) => unknown];
/** Table with given columns; `-o json` prints the entire list. */
export function table<T>(ctx: Ctx, rows: readonly T[], columns: Col<T>[]): void {
  printList(ctx, rows, columns.map(([header, get]) => ({ header, get })));
}
export const all = collect;

export interface Spec {
  summary: string;
  usage?: string;
  args?: [min: number, max?: number];
  options?: Record<string, OptionSpec>;
  run(ctx: Ctx, w: WorkspaceClient, args: string[]): Promise<void>;
}

/** Declares the commands of a group: `group('object-types', { list: {...}, get: {...} })`. */
export function group(name: string, specs: Record<string, Spec>): Command[] {
  return Object.entries(specs).map(([verb, s]) => ({
    path: [name, verb], summary: s.summary, ...(s.usage ? { usage: s.usage } : {}), ...(s.options ? { options: s.options } : {}),
    minArgs: s.args?.[0] ?? 0, maxArgs: s.args?.[1] ?? s.args?.[0] ?? 0,
    run: ctx => s.run(ctx, ctx.client(), ctx.args),
  }));
}

/** Positive whole of a flag. */
export function intFlag(ctx: Ctx, name: string): number | undefined {
  const raw = flag(ctx, name);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) throw new UsageError(`--${name}${cliText.mustBeAPositiveInteger}`);
  return n;
}

/** Read a secret from the default input (never argument). */
export async function readStdin(ctx: Ctx): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of ctx.io.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  const value = Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  if (!value) throw new UsageError(cliText.standardInputWasEmpty);
  ctx.secrets.push(value);
  return value;
}
