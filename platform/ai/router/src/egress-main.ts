import { createEgressProxy, parseCloudHosts } from './egress-proxy.ts';
import { createIngressRelay } from './egress-ingress.ts';

try {
  const hosts = parseCloudHosts(process.env.DATACUBE_MODEL_CLOUD_HOSTS);
  const proxy = createEgressProxy({ hosts, log: event => process.stdout.write(`${JSON.stringify(event)}\n`) });
  // Own instance and door: does not extend the list of models or notification.
  const maps = createEgressProxy({ hosts:['data.bbbike.org'], eventName:'map_egress', maxConnections:4, tunnelTimeoutMs:4*60*60*1000, log:event=>process.stdout.write(`${JSON.stringify(event)}\n`) });
  const ingress = createIngressRelay();
  await Promise.all([
    new Promise<void>((resolve, reject) => proxy.server.once('error', reject).listen(8080, '0.0.0.0', resolve)),
    new Promise<void>((resolve, reject) => maps.server.once('error', reject).listen(8082, '0.0.0.0', resolve)),
    new Promise<void>((resolve, reject) => ingress.once('error', reject).listen(8081, '0.0.0.0', resolve)),
  ]);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    ingress.close(); void proxy.shutdown(); void maps.shutdown();
    // It also closes persistent entry connections within container stop time.
    setTimeout(() => process.exit(0), 1000).unref();
  });
} catch {
  process.stderr.write('model_egress_start_failed\n');
  process.exit(1);
}
