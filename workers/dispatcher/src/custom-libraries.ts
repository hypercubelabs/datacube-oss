import type { CatalogService } from '../../../platform/catalog/src/index.ts';
import { unwrap } from '../../../platform/catalog/src/index.ts';
import type { CustomConnectorLibrary } from '../../../platform/contracts-ts/src/index.ts';
import { Refusal } from '../../../platform/contracts-ts/src/index.ts';
import type { TenantSession } from '../../../platform/db/src/index.ts';
import type { ResolvedIdentity } from '../../../platform/identity/src/index.ts';
import type { DecideOptions } from '../../../platform/policy/src/index.ts';
import type { S3Client } from '../../../platform/storage/src/index.ts';
import { createVolumesService } from '../../../platform/volumes/src/index.ts';

export function customLibraryReader(catalog: CatalogService, policy: DecideOptions, s3: S3Client) {
  const volumes = createVolumesService({ catalog, policy, s3 });
  return async (s: TenantSession, i: ResolvedIdentity, library: CustomConnectorLibrary, requestId: string) => {
    const file = unwrap(await volumes.readFile(s,i,library.volume,library.path,{requestId}));
    if (file.revision !== library.revision || 'sha256:'+file.sha256 !== library.sha256) throw new Refusal(409,'revision_conflict');
    return Buffer.from(file.bytes);
  };
}
