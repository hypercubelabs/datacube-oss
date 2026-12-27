import { lstat, unlink } from 'node:fs/promises';
import net from 'node:net';

/** Only removes socket without listener. Common files, links and active servers remain intact. */
export async function prepareUnixSocket(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const previous = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!previous) return;
  if (!previous.isSocket()) throw new Error('gateway entry is not socket');
  await new Promise<void>((resolve, reject) => {
    const probe = net.connect(path);
    const timer = setTimeout(() => { probe.destroy(); reject(new Error('gateway socket not checked')); }, 1000);
    const fail = () => { clearTimeout(timer); probe.destroy(); reject(new Error('gateway socket is already in use')); };
    probe.once('connect', fail);
    probe.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer); probe.destroy();
      if (error.code === 'ECONNREFUSED') resolve();
      else reject(new Error('gateway socket not checked'));
    });
  });
  const current = await lstat(path);
  if (!current.isSocket() || current.ino !== previous.ino || current.dev !== previous.dev)
    throw new Error('gateway socket changed during the conference');
  await unlink(path);
}
