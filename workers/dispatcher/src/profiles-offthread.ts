import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { installedProfiles } from './compact.ts';

// DAT-170. The profile conference remakes the treeDigest of libraries (centen MB, synchronous reading). On slow disk this goes on for minutes, and a stopped event
// loop does not address SIGTERM: being PID 1, the container ignores the signal and Docker kills with 137 (it was what prevented backup). The account runs in a thread
// apart; the main wire is free to close on time. Quit the process drops the thread together.
type Profiles = ReturnType<typeof installedProfiles>;

export function installedProfilesOffThread(root: string): Promise<Profiles> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { root } });
    worker.once('message', (profiles: Profiles) => resolve(profiles));
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`profile check ended without result (${code} code)`)));
  });
}

if (!isMainThread && parentPort) {
  // For the closing test only: Simulates slow disk blocking this thread (the main wire needs to remain free).
  const slow = Number(process.env.DATACUBE_PROFILES_CHECK_DELAY_MS ?? 0);
  if (slow > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, slow);
  parentPort.postMessage(installedProfiles((workerData as { root: string }).root));
}
