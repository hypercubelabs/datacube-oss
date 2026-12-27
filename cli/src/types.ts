import type { WorkspaceClient } from '@datacube/sdk';

export interface OptionSpec {
  type: 'string' | 'boolean';
  short?: string;
  multiple?: boolean;
  description: string;
}

export interface Globals {
  profile: string | undefined;
  output: 'text' | 'json';
  debug: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

/** Everything that comes out goes through the secret mask. */
export interface Out {
  stdout(text: string): void;
  stderr(text: string): void;
}

export interface Io {
  /** MCP transport uses the raw stream; the protocol masks its own results. */
  stdoutStream?: import('node:stream').Writable;
  /** Input and output are real terminals; script commands leave false/ausente. */
  isTTY?:boolean;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: Record<string, string | undefined>;
  stdin: NodeJS.ReadableStream & { isTTY?: boolean };
}

export type Flags = Record<string, string | boolean | (string | boolean)[] | undefined>;

export interface Ctx {
  globals: Globals;
  flags: Flags;
  args: string[];
  out: Out;
  io: Io;
  /** SDK client, created on first call (profile, environment, debug log). */
  client(overrides?: { host?: string; token?: string; profile?: string }): WorkspaceClient;
  /** Secrets known in this execution (for the mask). */
  secrets: string[];
  registry: readonly Command[];
}

export interface Command {
  /** Command words, e.g. ['catalogs', 'list']. */
  path: string[];
  summary: string;
  /** Positional arguments, e.g. '<catalogue>.<schema>'. */
  usage?: string;
  options?: Record<string, OptionSpec>;
  minArgs?: number;
  maxArgs?: number;
  run(ctx: Ctx): Promise<void>;
}
