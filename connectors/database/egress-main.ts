// Gateway process: key out of sandbox, no payload/destino/credencial logs.
import { createDatabase } from '../../platform/db/src/index.ts';
import { readSecret } from '../../platform/installation/src/secrets.ts';
import { destinationsFromEnv, DATABASE_SOCKET } from '../../platform/ingestion/src/database-egress.ts';
import { createDatabaseCapabilityAuthorization } from '../../workers/dispatcher/src/database.ts';
import { objectStorageAllowPrivate } from '../../platform/ingestion/src/object-storage-egress.ts';
import { managedEgressFromEnv } from '../../platform/ingestion/src/managed-egress.ts';
import { createDatabaseGate } from './egress.ts';
const need = (name: string) => { const value = readSecret(process.env, name); if (!value)
    throw new Error(`configure ${name}`); return value; };
const key = Buffer.from(need('DATACUBE_DATABASE_EGRESS_KEY'), 'base64');
if (key.length < 32)
    throw new Error('invalid output key');
const db = createDatabase({ connectionString: need('DATACUBE_DATABASE_URL') });
const destinations = destinationsFromEnv(process.env);
const gate = createDatabaseGate({ key, destinations, authorize: createDatabaseCapabilityAuthorization({ db, policy: { versionKey: Buffer.from(need('DATACUBE_POLICY_KEY'), 'base64') }, capabilityKey: key, destinations, subject: 'svc-database-egress', customEnabled:process.env.DATACUBE_CUSTOM_CONNECTORS==='on' }), objectStorage: { allowPrivate: objectStorageAllowPrivate(process.env) }, managed: managedEgressFromEnv(process.env) });
await gate.listen(process.env.DATACUBE_DATABASE_EGRESS_SOCKET ?? DATABASE_SOCKET);
for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.on(signal, () => { void gate.close().finally(() => db.close()); });
