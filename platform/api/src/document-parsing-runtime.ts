import { Refusal } from '@datacube/contracts-ts';
import { Denied } from '@datacube/catalog';
import { createDocumentParsingService } from '@datacube/ai-tess';
import { createVolumesService } from '@datacube/volumes';
import type { ApiContext } from './module.ts';

/** Owner port: Volumes decide if the person sees the Volume (READ VOLUME). */
export function documentParsingFor(context: ApiContext) {
  const security = context.security;
  if (!security?.catalog || !security.storage?.s3) throw new Refusal(503, 'dependency_unavailable');
  const volumes = createVolumesService({ policy: security.policy, catalog: security.catalog, s3: security.storage.s3 });
  return createDocumentParsingService({
    cursorKey: security.policy.versionKey,
    async canRead(s, i, volumeId, c) { return !((await volumes.get(s, i, volumeId, c)) instanceof Denied); },
  });
}
