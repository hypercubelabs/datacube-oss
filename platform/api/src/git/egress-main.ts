// Git gateway executable: SEPARADA instance of Tess and notifications. Do not listen to user input.
import { createGitEgressProxy } from './egress.ts';

try {
  const proxy = createGitEgressProxy(process.env.DATACUBE_GIT_HOSTS, { log: event => process.stdout.write(`${JSON.stringify(event)}\n`) });
  await new Promise<void>((resolve, reject) => proxy.server.once('error', reject).listen(8080, '0.0.0.0', resolve));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    void proxy.shutdown();
    setTimeout(() => process.exit(0), 1000).unref();
  });
} catch {
  process.stderr.write('git_egress_start_failed\n');
  process.exit(1);
}
