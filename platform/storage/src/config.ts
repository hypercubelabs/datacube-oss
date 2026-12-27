// Storage mount from the environment (used by API). Without DATACUBE_POLARIS_ENDPOINT the storage is turned off and
// the snapshot commit responds 503 (closed failure); partial or invalid configuration prevents up.
//
// Secrets come by file (NOME_FILE) and the API solves them first, delivering here ready values at:
//   DATACUBE_STORAGE_ACCESS_KEY, DATACUBE_STORAGE_SECRET_KEY gateway ID on S3/STS
// The Polaris (JSON {clientId, clientSecret} credential, recorded by `storage-init` in a volume) is read under DEMANDA, with each
// new token, because it only exists after the init runs and can be rotated without restarting the API.
import { readFileSync } from 'node:fs';
import { registerSecret } from '@datacube/telemetry';
import type { CatalogService } from '@datacube/catalog';
import { CredentialIssuer } from './credentials.ts';
import { StorageGateway } from './gateway.ts';
import { PolarisClient } from './iceberg.ts';
import type { PolarisCredential } from './iceberg.ts';
import { PolarisSnapshotPublisher } from './publisher.ts';
import { PolarisTableDetails } from './table-details.ts';
import { PageReader } from './reader.ts';
import { S3Client } from './s3.ts';

export class StorageEnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageEnvError';
  }
}

export interface StorageConfig {
  polarisEndpoint: string;
  polarisCatalog: string;
  polarisCredentialFile: string;
  endpoint: string;
  bucket: string;
  region: string;
  accessKey: string;
  secretKey: string;
  readerRoleArn: string;
  credentialTtlSeconds: number;
}

const required = ['DATACUBE_POLARIS_ENDPOINT', 'DATACUBE_POLARIS_CREDENTIAL_FILE', 'DATACUBE_STORAGE_ENDPOINT', 'DATACUBE_STORAGE_ACCESS_KEY', 'DATACUBE_STORAGE_SECRET_KEY', 'DATACUBE_STORAGE_READER_ROLE_ARN'] as const;

/** Reads the environment configuration. null = off storage (no mandatory variables present). */
export function storageConfigFromEnv(env: Record<string, string | undefined>): StorageConfig | null {
  const present = required.filter(name => env[name]);
  if (present.length === 0) return null;
  if (present.length !== required.length) throw new StorageEnvError(`defina ${required.join(', ')} juntas`);
  const ttl = Number(env.DATACUBE_STORAGE_CREDENTIAL_TTL_SECONDS ?? 900);
  if (!Number.isInteger(ttl) || ttl < 900 || ttl > 3600) throw new StorageEnvError('DATACUBE_STORAGE_CREDENTIAL_TTL_SECONDS fora de 900..3600');
  return {
    polarisEndpoint: env.DATACUBE_POLARIS_ENDPOINT!,
    polarisCatalog: env.DATACUBE_POLARIS_CATALOG ?? 'datacube',
    polarisCredentialFile: env.DATACUBE_POLARIS_CREDENTIAL_FILE!,
    endpoint: env.DATACUBE_STORAGE_ENDPOINT!,
    bucket: env.DATACUBE_STORAGE_BUCKET ?? 'datacube',
    region: env.DATACUBE_STORAGE_REGION ?? 'us-east-1',
    accessKey: env.DATACUBE_STORAGE_ACCESS_KEY!,
    secretKey: env.DATACUBE_STORAGE_SECRET_KEY!,
    readerRoleArn: env.DATACUBE_STORAGE_READER_ROLE_ARN!,
    credentialTtlSeconds: ttl,
  };
}

/** Read and check the Polaris credential file; register the values in the SEC-11 wording. */
export function readPolarisCredential(file: string): PolarisCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new StorageEnvError('Cannot read the Polaris credential. Check whether storage-init has run');
  }
  const { clientId, clientSecret } = (parsed ?? {}) as Partial<PolarisCredential>;
  if (typeof clientId !== 'string' || typeof clientSecret !== 'string' || !clientId || !clientSecret) throw new StorageEnvError('credencial do Polaris incompleta');
  registerSecret(clientId);
  registerSecret(clientSecret);
  return { clientId, clientSecret };
}

export interface BoundStorage {
  /** Private gateway client, used by blob owners as Volumes; never exposed to route. */
  s3: S3Client;
  gateway: StorageGateway;
  issuer: CredentialIssuer;
  reader: PageReader;
}

export interface Storage {
  config: StorageConfig;
  s3: S3Client;
  polaris: PolarisClient;
  publisher: PolarisSnapshotPublisher;
  tableDetails: PolarisTableDetails;
  gateway: StorageGateway;
  /** Parts that depend on the logical catalogue (policy decision): issuing credentials and reading per page. */
  bind(catalog: CatalogService, cursorKey: Uint8Array): BoundStorage;
}

export function createStorage(config: StorageConfig): Storage {
  registerSecret(config.accessKey);
  registerSecret(config.secretKey);
  const gatewayCredentials = { accessKeyId: config.accessKey, secretAccessKey: config.secretKey };
  const s3 = new S3Client({ endpoint: config.endpoint, bucket: config.bucket, region: config.region, credentials: gatewayCredentials });
  const polaris = new PolarisClient({ endpoint: config.polarisEndpoint, catalog: config.polarisCatalog, credential: () => readPolarisCredential(config.polarisCredentialFile) });
  const publisher = new PolarisSnapshotPublisher({ polaris, s3 });
  const gateway = new StorageGateway({ s3, polaris });
  return {
    config,
    s3,
    polaris,
    publisher,
    tableDetails: new PolarisTableDetails(polaris,config.bucket),
    gateway,
    bind: (catalog, cursorKey) => ({
      s3,
      gateway,
      issuer: new CredentialIssuer({ catalog, polaris, gateway: gatewayCredentials, endpoint: config.endpoint, bucket: config.bucket, region: config.region, roleArn: config.readerRoleArn, ttlSeconds: config.credentialTtlSeconds }),
      reader: new PageReader({ catalog, s3, cursorKey }),
    }),
  };
}
