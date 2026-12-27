// Docker's restricted proxy process. It's the ONLY one that touches Docker's socket.
//   DATACUBE_DOCKER_SOCKET Docker socket (/var/run/docker.sock standard)
//   DATACUBE_DUCKDB_LIBS folder with DuckDB wheel (adapters/engines/duckdb/libs standard); the duckdb engine is only accepted if the folder matches the treeDigest of the adapter
//   DATACUBE_PYTHON_DATA_LIBS library folder of the python-3.12-data runtime (DAT-110, lock on adapters/runtimes/python-3.12-data); without it, or if it does not match with treeDigest, the python-data and duckdb-data engines stay out and the rest follows.
//   DATACUBE_PROXY_LISTEN to listen to: `unix:/caminho.sock` (standard /run/datacube/docker-proxy.sock) or
//   `tcp:127.0.0.1:2375` DATACUBE_WORKER_ID dispatcher label of this installation (the same value on both sides): Capability and stock are only worth to her containers.
import { fileURLToPath } from 'node:url';
import { createDockerProxy, parseEndpoint } from './docker-proxy.ts';
import { workerIdFrom } from './docker-policy.ts';
import { installedAppRuntime, installedProfiles } from './compact.ts';
import {accessSync,constants} from 'node:fs';
import {dirname} from 'node:path';

const root=fileURLToPath(new URL('../../../', import.meta.url));
const profiles = installedProfiles(root);
const apps=installedAppRuntime(root);
const uncertainFile=process.env.DATACUBE_PROXY_UNCERTAIN_FILE??'/var/lib/datacube/compute-proxy/create-uncertain';
accessSync(dirname(uncertainFile),constants.W_OK);
const proxy = createDockerProxy({
  upstream: { socketPath: process.env.DATACUBE_DOCKER_SOCKET ?? '/var/run/docker.sock' },
  profiles,
  ...(apps?{apps}:{}),
  maxMemoryBytes: Number(process.env.DATACUBE_WORKER_MEMORY_BYTES ?? 536870912),
  maxContainers: Number(process.env.DATACUBE_MAX_PARALLEL ?? 2),
  uncertainFile,
  ...(process.env.DATACUBE_WORKER_ID?{worker:workerIdFrom(process.env.DATACUBE_WORKER_ID)}:{}),
  onEvent: event => { if (event.type === 'denied') console.warn(JSON.stringify({ at: new Date().toISOString(), proxy: 'denied', reason: event.reason })); },
});
const endpoint = await proxy.listen(parseEndpoint(process.env.DATACUBE_PROXY_LISTEN ?? 'unix:/run/datacube/docker-proxy.sock'));
console.log(`proxy do Docker escutando em ${'socketPath' in endpoint ? endpoint.socketPath : `${endpoint.host}:${endpoint.port}`}; imagens: ${profiles.map(profile => profile.image).join(', ')}`);
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { void proxy.close().then(() => process.exit(0)); });
