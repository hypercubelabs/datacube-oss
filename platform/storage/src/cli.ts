// Use (within API image, by the `storage-init` Compose service): node src/cli.ts init Variables:
// DATACUBE_POLARIS_ENDPOINT, DATACUBE_POLARIS_CATALOG, DATACUBE_POLARIS_ROOT_CLIENT_ID and DATACUBE_POLARIS_ROOT_SECRET_FILE (the root credential key of realm),
// DATACUBE_POLARIS_CREDENTIAL_FILE (output: publisher's credentials), DATACUBE_STORAGE_ENDPOINT, DATACUBE_STORAGE_BUCKET,
// DATACUBE_STORAGE_REGION, DATACUBE_STORAGE_WAREHOUSE_ROLE_ARN. No secret goes to the exit.
import { readFileSync } from 'node:fs';
import { initPolaris } from './init.ts';

const [command] = process.argv.slice(2);
if (command !== 'init') {
  console.error('uso: node src/cli.ts init');
  process.exit(64);
}
const env = (name: string, fallback?: string): string => {
  const value = process.env[name] ?? fallback;
  if (!value) {
    console.error(`defina ${name}`);
    process.exit(64);
  }
  return value;
};
try {
  const clientSecret = readFileSync(env('DATACUBE_POLARIS_ROOT_SECRET_FILE'), 'utf8').trim();
  if (!clientSecret) throw new Error('secret root of empty Polaris');
  const bucket = env('DATACUBE_STORAGE_BUCKET', 'datacube');
  const result = await initPolaris({
    endpoint: env('DATACUBE_POLARIS_ENDPOINT'),
    root: { clientId: env('DATACUBE_POLARIS_ROOT_CLIENT_ID', 'datacube-root'), clientSecret },
    catalog: env('DATACUBE_POLARIS_CATALOG', 'datacube'),
    storage: { endpoint: env('DATACUBE_STORAGE_ENDPOINT'), region: env('DATACUBE_STORAGE_REGION', 'us-east-1'), roleArn: env('DATACUBE_STORAGE_WAREHOUSE_ROLE_ARN'), allowedLocation: `s3://${bucket}/warehouse` },
    publisherCredentialFile: env('DATACUBE_POLARIS_CREDENTIAL_FILE'),
    log: message => console.log(message),
  });
  console.log(`ready storage (catalogue ${result.catalog}, publisher ${result.principal})`);
} catch (error) {
  console.error(`storage-init failed: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
  process.exit(1);
}
