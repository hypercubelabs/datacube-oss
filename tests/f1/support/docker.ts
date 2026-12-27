// Minimum access to Docker by socket (mounted in test container): read the registration of an installation container and listar/matar the dispatcher containers.
// The suite only READs records and kills containers of the dispatcher itself (label datacube.managed=1); nothing here creates, erases or changes the installation.
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';

export const dockerSocket = (): string => process.env.DATACUBE_DOCKER_SOCKET ?? '/var/run/docker.sock';
export const hasDocker = (): boolean => existsSync(dockerSocket());

function ask(method: string, path: string): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath: dockerSocket(), method, path, headers: { host: 'docker' }, timeout: 30_000 }, response => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('Docker didn\'t answer.')));
    request.end();
  });
}

/** Record text (stdout and stderr) of a container. Docker's multiplexed format enters as it stands: the test secrets are ASCII and do not break. */
export async function containerLogs(name: string, tail = 20_000): Promise<string> {
  const reply = await ask('GET', `/containers/${encodeURIComponent(name)}/logs?stdout=1&stderr=1&tail=${tail}`);
  if (reply.status !== 200) throw new Error(`could not read the ${name} (HTTP ${reply.status}) log`);
  return reply.body.toString('latin1');
}

/** Is the image already in Docker? (the gate CLI down before; without it the sandbox is not born and every run ends in 503). */
export async function imagePresent(reference: string): Promise<boolean> {
  return (await ask('GET', `/images/${encodeURIComponent(reference)}/json`)).status === 200;
}

/** Compose service container name (v2 uses project-service-1). */
export const serviceContainer = (service: string): string => `${config().project}-${service}-1`;

/** Collector trace file, if the telemetry volume was mounted on the test container (standard /telemetry/traces.jsonl). */
export function readTraces(): string | null {
  const file = process.env.F1_TELEMETRY_FILE ?? join('/telemetry', 'traces.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

export interface ManagedContainer {
  id: string;
  name: string;
  worker: string;
  state: string;
}

/** Dispatcher containers (datacube.managed=1 label), live or not. */
export async function managedContainers(): Promise<ManagedContainer[]> {
  const filters = encodeURIComponent(JSON.stringify({ label: ['datacube.managed=1'] }));
  const reply = await ask('GET', `/containers/json?all=1&filters=${filters}`);
  if (reply.status !== 200) throw new Error(`I couldn't list the containers (HTTP ${reply.status})`);
  return (JSON.parse(reply.body.toString('utf8')) as Array<{ Id: string; Names: string[]; State: string; Labels: Record<string, string> }>)
    .map(item => ({ id: item.Id, name: item.Names[0]?.replace(/^\//, '') ?? item.Id.slice(0, 12), worker: item.Labels['datacube.worker'] ?? '', state: item.State }));
}

/** Kills (SIGKILL) a dispatcher container: the "kill the worker" from the gate. Only accepts container with the dispatcher label. */
export async function killManaged(id: string): Promise<void> {
  const known = (await managedContainers()).find(container => container.id === id || container.id.startsWith(id));
  if (!known) throw new Error('Only dispatcher containers can be killed by the gate');
  const reply = await ask('POST', `/containers/${known.id}/kill?signal=SIGKILL`);
  if (reply.status !== 204 && reply.status !== 409) throw new Error(`I couldn't kill the container (HTTP ${reply.status})`);
}
