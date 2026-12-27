// Security network for stdout/stderr of the process: everything any code (including dependencies) print goes
// through the writing before reaching the descriptor. Cover console.log/error and direct writing.
// Limit: the writing is written; a broken secret in two consecutive writings is not recognised.
import { redactStream } from './redact.ts';

type Writable = Pick<NodeJS.WriteStream, 'write'>;

export interface StdioTargets {
  stdout?: Writable;
  stderr?: Writable;
}

/** Installs the writing in stdout and stderr. Returns the function that restores the originals. */
export function installStdioRedaction(targets: StdioTargets = {}): () => void {
  const streams = [targets.stdout ?? process.stdout, targets.stderr ?? process.stderr] as Writable[];
  const originals = streams.map(stream => stream.write);
  streams.forEach((stream, index) => {
    const original = originals[index]!;
    stream.write = function patched(this: unknown, chunk: unknown, ...rest: unknown[]): boolean {
      const clean = typeof chunk === 'string' ? redactStream(chunk) : chunk instanceof Uint8Array ? redactStream(Buffer.from(chunk).toString('utf8')) : chunk;
      return (original as (...args: unknown[]) => boolean).call(stream, clean, ...rest);
    } as Writable['write'];
  });
  return () => {
    streams.forEach((stream, index) => { stream.write = originals[index]!; });
  };
}
