#!/usr/bin/env node
import { registry, run } from './main.ts';

const argv = process.argv.slice(2);
// Without arguments and a real terminal (entry and exit), it opens the interactive mode. In pipe, CI or script, it follows the usual help.
const interactive = argv.length === 0 && process.stdin.isTTY === true && process.stdout.isTTY === true && !process.env.CI;

const io = {
  stdoutStream:process.stdout,
  isTTY:process.stdin.isTTY===true&&process.stdout.isTTY===true&&!process.env.CI,
  stdout: (text: string) => void process.stdout.write(text),
  stderr: (text: string) => void process.stderr.write(text),
  env: process.env,
  stdin: process.stdin,
};
const code = interactive
  ? await (await import('./interactive/index.ts')).startInteractive(process.env, run, registry)
  : await run(argv, io);
// process.exitCode (and no exit) lets the default output empty before closing.
process.exitCode = code;
