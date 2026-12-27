// Physical test authorization: it is not production composition.
import { readFileSync, writeFileSync } from 'node:fs';
import { createDatabaseGate } from '../egress.ts';
const config = JSON.parse(readFileSync('/proof/gate.json', 'utf8'));
const gate = createDatabaseGate({ key: Buffer.from(config.key, 'base64'), destinations: config.destinations, authorize: async (c) => c.tenantId === 'proof-tenant' && c.workspaceId === 'proof-workspace' && c.connectionId === 'proof-connection' && c.runId === 'proof-run' && c.fencingToken === 1 });
await gate.listen('/socket/database-egress.sock');
writeFileSync('/socket/ready', 'ready');
for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.on(signal, () => { void gate.close(); });
