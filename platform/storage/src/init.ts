// Each `datacube up` prepares Polaris idempotently with S3 storage on SeaweedFS
// and a `publisher` principal with only CATALOG_MANAGE_CONTENT on the catalog for
// Datacube) and the credential of this main one recorded in a file of the volume that the API reads. It is the sequence proved
// in F0 (spikes/data/probe.py, `setup`), with the write main separated from the main root of realm.
//
// The realm root credential only exists here (and in the Polaris bootstrap); the API uses `publisher` only.
// Idepotence: catalog, roles and concessions that already exist are not recreated; the `publisher` credentials are only (re)recorded
// when the main one is born or when the file is missing (then it is rotated: Polaris does not return the old one).
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { registerSecret } from '@datacube/telemetry';
import type { PolarisCredential } from './iceberg.ts';

export interface InitOptions {
  /** Origin of Polaris (port 8181: the same serves the catalogue and administration). */
  endpoint: string;
  realm?: string;
  root: PolarisCredential;
  catalog: string;
  storage: {
    /** S3/STS endpoint as Polaris OWN reaches it (name of service on the internal network). */
    endpoint: string;
    region: string;
    roleArn: string;
    /** s3://bucket/warehouse */
    allowedLocation: string;
  };
  /** File (in volume) where the publisher's credentials are: {clientId, clientSecret}. */
  publisherCredentialFile: string;
  /** When to wait for Polaris to respond, in ms. Standard 120 000. */
  waitMs?: number;
  log?: (message: string) => void;
}

export interface InitResult {
  catalog: 'created' | 'exists';
  principal: 'created' | 'rotated' | 'kept';
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export async function initPolaris(options: InitOptions): Promise<InitResult> {
  const log = options.log ?? (() => {});
  const base = new URL(options.endpoint).origin;
  const realm = options.realm ?? 'POLARIS';
  registerSecret(options.root.clientSecret);

  const token = async (): Promise<string> => {
    const deadline = Date.now() + (options.waitMs ?? 120_000);
    for (;;) {
      try {
        const response = await fetch(`${base}/api/catalog/v1/oauth/tokens`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'polaris-realm': realm },
          body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'PRINCIPAL_ROLE:ALL', client_id: options.root.clientId, client_secret: options.root.clientSecret }),
          signal: AbortSignal.timeout(10_000),
        });
        const parsed = (await response.json().catch(() => ({}))) as { access_token?: string };
        if (response.ok && typeof parsed.access_token === 'string') {
          registerSecret(parsed.access_token, { ttlMs: 60 * 60_000 });
          return parsed.access_token;
        }
        // 401 with Polaris standing = wrong root credential: no use waiting.
        if (response.status === 401) throw new Error('Polaris refused root credential (bootstrap with another secret?)');
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('o Polaris recusou')) throw error;
      }
      if (Date.now() > deadline) throw new Error('Polaris did not respond in time');
      await sleep(2_000);
    }
  };
  const bearer = await token();

  const manage = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> => {
    const response = await fetch(`${base}/api/management/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${bearer}`, 'polaris-realm': realm, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json };
  };
  const ensure = async (what: string, method: string, path: string, body?: unknown): Promise<'created' | 'exists'> => {
    const { status } = await manage(method, path, body);
    if (status === 409) return 'exists';
    if (status < 200 || status > 299) throw new Error(`Polaris recusou ${what}: HTTP ${status}`);
    return 'created';
  };
  // Links and concessions of Polaris are NOT idempotent (repeat the main link to role returns 500): query what already exists and
  // only creates what is missing. A real error in consultation or creation (including 500) for preparation, never gets swallowed.
  const link = async (what: string, listPath: string, key: string, present: (item: Record<string, unknown>) => boolean, method: string, path: string, body: unknown): Promise<'created' | 'exists'> => {
    const listed = await manage('GET', listPath);
    if (listed.status < 200 || listed.status > 299) throw new Error(`Polaris refused the ${what} query: HTTP ${listed.status}`);
    const items = (listed.json as Record<string, unknown> | null)?.[key];
    if (Array.isArray(items) && items.some(item => typeof item === 'object' && item !== null && present(item as Record<string, unknown>))) return 'exists';
    return ensure(what, method, path, body);
  };

  // 1. Datacube catalog, with S3 storage of SeaweedFS (role that Polaris assumes to deliver credentials).
  const catalogState = await ensure('o catálogo', 'POST', '/catalogs', {
    catalog: {
      name: options.catalog,
      type: 'INTERNAL',
      readOnly: false,
      properties: { 'default-base-location': options.storage.allowedLocation },
      storageConfigInfo: {
        storageType: 'S3',
        allowedLocations: [options.storage.allowedLocation],
        endpoint: options.storage.endpoint,
        stsEndpoint: options.storage.endpoint,
        pathStyleAccess: true,
        roleArn: options.storage.roleArn,
        region: options.storage.region,
      },
    },
  });
  log(`catálogo ${options.catalog}: ${catalogState === 'created' ? 'criado' : 'já existia'}`);

  // 2. Main `publisher` and his credential in volume.
  let principal: InitResult['principal'] = 'kept';
  const lookup = await manage('GET', '/principals/publisher');
  if (lookup.status !== 200 && lookup.status !== 404) throw new Error(`Polaris refused to consult the main publisher: HTTP ${lookup.status}`);
  const exists = lookup.status === 200;
  let credentials: PolarisCredential | null = null;
  if (!exists) {
    const created = await manage('POST', '/principals', { principal: { name: 'publisher', properties: {} }, credentialRotationRequired: false });
    if (created.status < 200 || created.status > 299) throw new Error(`Polaris recusou o principal publisher: HTTP ${created.status}`);
    credentials = (created.json as { credentials?: PolarisCredential }).credentials ?? null;
    principal = 'created';
  } else if (!existsSync(options.publisherCredentialFile)) {
    const rotated = await manage('POST', '/principals/publisher/rotate');
    if (rotated.status < 200 || rotated.status > 299) throw new Error(`Polaris refused to rotate the publisher: HTTP ${rotated.status}`);
    credentials = (rotated.json as { credentials?: PolarisCredential }).credentials ?? null;
    principal = 'rotated';
  }
  if (principal !== 'kept') {
    if (!credentials || typeof credentials.clientId !== 'string' || typeof credentials.clientSecret !== 'string') throw new Error('Polaris did not return the publisher\'s credentials');
    registerSecret(credentials.clientSecret);
    mkdirSync(dirname(options.publisherCredentialFile), { recursive: true });
    const temporary = `${options.publisherCredentialFile}.tmp`;
    writeFileSync(temporary, JSON.stringify({ clientId: credentials.clientId, clientSecret: credentials.clientSecret }), { mode: 0o440 });
    chmodSync(temporary, 0o440);
    renameSync(temporary, options.publisherCredentialFile);
  }
  log(`principal publisher: ${principal === 'created' ? 'criado' : principal === 'rotated' ? 'credencial rotacionada' : 'já existia'}`);

  // 3. Roles and concessions: main -> main role `publishers` -> catalogue role `publish` -> CATALOG_MANAGE_CONTENT.
  await ensure('o papel de principal', 'POST', '/principal-roles', { principalRole: { name: 'publishers', properties: {} } });
  await link('a ligação do principal', '/principals/publisher/principal-roles', 'roles', item => item.name === 'publishers', 'PUT', '/principals/publisher/principal-roles', { principalRole: { name: 'publishers' } });
  await ensure('o papel de catálogo', 'POST', `/catalogs/${options.catalog}/catalog-roles`, { catalogRole: { name: 'publish', properties: {} } });
  await link('a ligação do papel', `/principal-roles/publishers/catalog-roles/${options.catalog}`, 'roles', item => item.name === 'publish', 'PUT', `/principal-roles/publishers/catalog-roles/${options.catalog}`, { catalogRole: { name: 'publish' } });
  await link('a concessão', `/catalogs/${options.catalog}/catalog-roles/publish/grants`, 'grants', item => item.type === 'catalog' && item.privilege === 'CATALOG_MANAGE_CONTENT', 'PUT', `/catalogs/${options.catalog}/catalog-roles/publish/grants`, { type: 'catalog', privilege: 'CATALOG_MANAGE_CONTENT' });
  log('papéis e concessão do publisher em dia');
  return { catalog: catalogState, principal };
}
