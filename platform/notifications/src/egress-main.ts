// Porter CONNECT of notifications: instance SEPARADA of Tess, with own list (DATACUBE_NOTIFICATION_HOSTS, `host:porta`).
// Reuses ai-router barrier (createEgressProxy): SNI checked, header and time limits, attempt on the other public IPs and event by connection.
// Ports 443 and 465 only. Empty list denies everything. Do not listen to user entry nor know DATACUBE_MODEL_CLOUD_HOSTS.
import { createEgressProxy, parseCloudDestinations } from '../../ai/router/src/egress-proxy.ts';

try {
  const destinations = parseCloudDestinations(process.env.DATACUBE_NOTIFICATION_HOSTS, [443, 465]);
  const proxy = createEgressProxy({ destinations, eventName: 'notification_egress', log: event => process.stdout.write(`${JSON.stringify(event)}\n`) });
  await new Promise<void>((resolve, reject) => proxy.server.once('error', reject).listen(8080, '0.0.0.0', resolve));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    void proxy.shutdown();
    setTimeout(() => process.exit(0), 1000).unref();
  });
} catch {
  process.stderr.write('notification_egress_start_failed\n');
  process.exit(1);
}
