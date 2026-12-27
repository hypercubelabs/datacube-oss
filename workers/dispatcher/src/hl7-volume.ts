import { Refusal } from '../../../platform/contracts-ts/src/index.ts';
import { Denied } from '../../../platform/catalog/src/index.ts';
import type { CatalogService } from '../../../platform/catalog/src/index.ts';
import { assertVolumePath, createVolumesService } from '../../../platform/volumes/src/index.ts';
import { FileRefused } from './files.ts';
import type { TenantSession } from '../../../platform/db/src/index.ts';
import type { ResolvedIdentity } from '../../../platform/identity/src/index.ts';
import type { CustomWorkerConfig } from '../../../platform/ingestion/src/custom-store.ts';
import type { DecideOptions } from '../../../platform/policy/src/index.ts';
import type { S3Client } from '../../../platform/storage/src/index.ts';

// The manifesto and files share the worker's entry budget.
const maxBatchBytes = 256 * 1024;

export function hl7VolumeReader(catalog: CatalogService, policy: DecideOptions, s3: S3Client) {
  const volumes = createVolumesService({ catalog, policy, s3 });
  return async (session: TenantSession, identity: ResolvedIdentity, config: CustomWorkerConfig, requestId: string) => {
    const { volume_id: volume, directory = '' } = config.options;
    if (!volume || !config.hl7Volume || config.destination) throw new FileRefused('denied');
    const offset = config.offset ?? {};
    const revision = offset.revision ?? 0;
    const path = offset.path ?? '';
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || typeof path !== 'string')
      throw new FileRefused('invalid');
    const ctx = { requestId };
    if (directory) {
      try { assertVolumePath(directory); }
      catch { throw new FileRefused('invalid'); }
    }
    const arrivals = await volumes.listHl7Arrivals(session, identity, volume, directory, { revision, path }, ctx).catch(error => {
      if (error instanceof Refusal && error.code === 'capability_unsupported') throw new FileRefused('invalid');
      throw error;
    });
    if (arrivals instanceof Denied) throw new FileRefused('denied');
    const manifest: { arrival: number; path: string }[] = [];
    const files: Record<string, Buffer> = {};
    let total = 0;
    if (config.operation === 'ingest') {
      for (const next of arrivals) {
        if (total + next.sizeBytes > maxBatchBytes) {
          if (!manifest.length) throw new FileRefused('too_large');
          break;
        }
        const file = await volumes.readFile(session, identity, volume, next.path, ctx);
        if (file instanceof Denied) throw new FileRefused('denied');
        if (file.revision !== next.revision || file.sha256 !== next.sha256 || file.bytes.byteLength !== next.sizeBytes)
          throw new FileRefused('invalid');
        files['hl7-' + manifest.length] = Buffer.from(file.bytes);
        manifest.push({ arrival: next.arrival, path: next.path });
        total += file.bytes.byteLength;
      }
    }
    files['hl7-manifest'] = Buffer.from(JSON.stringify(manifest));
    return files;
  };
}
