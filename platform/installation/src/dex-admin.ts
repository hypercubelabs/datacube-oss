import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { credentials, loadPackageDefinition } from '@grpc/grpc-js';
import type { Client, ServiceError } from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';

export interface LocalPassword { email: string; hash: Buffer; username: string; userId: string }
export interface DexAdmin {
  list(): Promise<LocalPassword[]>;
  create(password: LocalPassword): Promise<boolean>;
  update(email: string, hash: Buffer): Promise<void>;
  verify(email: string, password: string): Promise<boolean>;
  close(): void;
}

/** Never accept unsafe TLS configuration. Private CA only certifies this servidor/cliente pair. */
export function createDexAdmin(directory = '/run/secrets'): DexAdmin {
  const definition = loadSync(fileURLToPath(new URL('./dex-admin.proto', import.meta.url)), { defaults: true, bytes: Buffer });
  const pkg = loadPackageDefinition(definition) as unknown as { api: { Dex: new (address: string, tls: ReturnType<typeof credentials.createSsl>) => Client } };
  const client = new pkg.api.Dex('idp:5557', credentials.createSsl(
    readFileSync(`${directory}/idp_ca`), readFileSync(`${directory}/idp_client_key`), readFileSync(`${directory}/idp_client_cert`),
  ));
  type Rpc = (value: unknown, options: { deadline: number }, callback: (error: ServiceError | null, response: Record<string, unknown>) => void) => void;
  function call(method: string, value: unknown): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const rpc = (client as unknown as Record<string, Rpc>)[method]!;
      rpc.call(client, value, { deadline: Date.now() + 10_000 }, (error, response) => error ? reject(new Error('identity management unavailable')) : resolve(response));
    });
  }
  return {
    async list() { return (await call('listPasswords', {})).passwords as LocalPassword[]; },
    async create(password) { return !(await call('createPassword', { password })).alreadyExists; },
    async update(email, hash) { if ((await call('updatePassword', { email, newHash: hash })).notFound) throw new Error('identity unavailable'); },
    async verify(email, password) { return (await call('verifyPassword', { email, password })).verified === true; },
    close() { client.close(); },
  };
}

/** Dex uses protobuf IDTokenSubject(user_id=1, connector_id=2), base64url without padding. */
export function localSubject(userId: string): string {
  const user = Buffer.from(userId), connector = Buffer.from('local');
  if (!user.length || user.length > 80) throw new Error('invalid local identity');
  return Buffer.concat([Buffer.from([10, user.length]), user, Buffer.from([18, connector.length]), connector]).toString('base64url');
}
