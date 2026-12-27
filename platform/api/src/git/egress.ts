// Git's CONNECT porter (DAT-248): Refuses the ai-router barrier with its own list (DATACUBE_GIT_HOSTS, host names only) and only port 443.
// TLS end to end (without MITM), SNI checked, public DNS (private IP, loopback and metadata refused). Empty list denies everything.
import { createEgressProxy, parseCloudHosts, type EgressProxyOptions } from '../../../ai/router/src/egress-proxy.ts';

export function gitEgressDestinations(value: string | undefined): Array<{ host: string; port: number }> {
  return parseCloudHosts(value).map(host => ({ host, port: 443 }));
}

export function createGitEgressProxy(hosts: string | undefined, options: Partial<EgressProxyOptions> & Pick<EgressProxyOptions, 'log'>) {
  return createEgressProxy({ destinations: gitEgressDestinations(hosts), eventName: 'git_egress', ...options });
}
