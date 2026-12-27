// Exclusive fixed physical proof authorization; ACL, tenant and safe are exercised with PostgreSQL in the service/HTTP tests.
import { readFileSync, writeFileSync } from 'node:fs';
import { createDatabaseGate } from '../egress.ts';
const config = JSON.parse(readFileSync('/proof/gate.json', 'utf8'));
const gate = createDatabaseGate({ key: Buffer.from(config.key, 'base64'), destinations: [], objectStorage: { allowPrivate: true },
  authorize: async c => c.kind === 'object-storage' && c.tenantId === 'proof-tenant' && c.workspaceId === 'proof-workspace'
    && c.connectionId === 'proof-connection' && c.runId === 'proof-run' && c.fencingToken === 1
    && c.host === config.host && c.port === config.port && c.tls === false });
await gate.listen('/socket/database-egress.sock');
writeFileSync('/socket/ready', 'ready');
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { void gate.close(); });
