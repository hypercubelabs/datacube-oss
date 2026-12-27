// DAT-173 T1: test executable. `work()` wheel in loop, such as API executable, but with identity reconstructed by the test itself.
import { randomUUID } from 'node:crypto';
import type { Database, TenantSession } from '@datacube/db';
import type { Principal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { asTess, human } from '../../../../actions/test/pg/world.ts';
import { principalIdentity } from '../../src/index.ts';
import type { TessService } from '../../src/index.ts';
/** `strict` uses the actual memberships (repeat the link overturns execution); the default returns the identity that the test built. */
export const workerMode = { strict: false };

/** It reconstructs identity as the test built it: with delegation (Tess acting by the person) or direct. */
export const testIdentity = async (s: TenantSession, p: Principal): Promise<ResolvedIdentity | null> =>
  workerMode.strict ? principalIdentity(s, p) : p.delegatedSubjectId !== undefined ? asTess(p.subjectId, p.tenantId, p.groups) : human(p.subjectId, p.tenantId, p.groups);

export interface Workers { stop(): Promise<void> }
export function startWorkers(tess: TessService, db: Pick<Database, 'withTenant'>, tenantId: string, options: { count?: number; leaseMs?: number; heartbeatMs?: number; identityFor?: typeof testIdentity } = {}): Workers {
  let stopped = false;
  const loops = Array.from({ length: options.count ?? 2 }, (_, n) => (async () => {
    while (!stopped) {
      let did = false;
      try { did = await tess.work({ db, tenantId, workerId: `test-${n}-${randomUUID().slice(0, 4)}`, leaseMs: options.leaseMs ?? 30_000, heartbeatMs: options.heartbeatMs ?? 100, maxPerTenant: 8, identityFor: options.identityFor ?? testIdentity }); } catch { /* test inspects database */ }
      if (!did) await new Promise(resolve => setTimeout(resolve, 15));
    }
  })());
  return { async stop() { stopped = true; await Promise.all(loops); } };
}
