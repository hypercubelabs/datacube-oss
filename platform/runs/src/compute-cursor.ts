// The position can pass through records without read. Encrypting avoids revealing your
// ids in nextCursor; AAD prevents reuse of the position in another session, route or pool.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { ResolvedIdentity } from '@datacube/identity';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { Deps } from './deps.ts';

export function computeCursor(deps: Deps, identity: ResolvedIdentity, scope: string) {
  const key = createHmac('sha256', deps.policy.versionKey).update('datacube.compute.cursor.v1').digest();
  const aad = Buffer.from(digest({ tenant: identity.principal.tenantId, workspace: identity.principal.workspaceId,
    subject: identity.principal.subjectId, groups: [...identity.principal.groups].sort(),
    purpose: identity.principal.purpose, delegate: identity.delegate, scope }));
  return {
    seal(position: string | null): string | null {
      if (position === null) return null;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);
      const bytes = Buffer.concat([cipher.update(position, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
    },
    open(cursor: string | undefined): string | undefined {
      if (cursor === undefined) return undefined;
      const invalid = new Refusal(400, 'invalid_schema', [{ field: 'cursor', reason: 'invalid' }]);
      if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalid;
      try {
        const bytes = Buffer.from(cursor, 'base64url');
        if (bytes.length <= 28 || bytes.toString('base64url') !== cursor) throw invalid;
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        decipher.setAAD(aad);
        decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
      } catch { throw invalid; }
    },
  };
}
