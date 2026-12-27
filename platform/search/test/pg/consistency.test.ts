// The search and policy decision need to agree: visible item in the search if, and only if, decide() allows 'read'.
// It goes through all combinations of three rules (whole type per user, whole type per group and id
// per user), each absent, active or revoked, with no line filter, A or B.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Database } from '@datacube/db';
import { createTestDb, digestA, digestB } from '@datacube/db/pg-helpers';
import type { TestDb } from '@datacube/db/pg-helpers';
import type { Principal } from '@datacube/contracts-ts';
import type { ResolvedIdentity } from '@datacube/identity';
import { decide, publishPolicy } from '@datacube/policy';
import type { PolicyRuleInput } from '@datacube/policy';
import { createSearchService, indexUpsert } from '../../src/index.ts';

const A = 'tenant-a';
let db: TestDb;
let app: Database;
const versionKey = randomBytes(32);
const search = createSearchService({ cursorKey: randomBytes(32), policyVersionKey: versionKey, revalidate: { 'catalog-resource': async (s, i, items) => new Set((await Promise.all(items.map(async item => (await decide(s, i, { resource: { tenantId: s.tenantId, workspaceId: i.principal.workspaceId, kind: item.kind, id: item.id, version: 'current' }, operation: 'read', purpose: i.principal.purpose }, { versionKey })).allow ? `${item.kind}\u0000${item.id}` : null))).filter((value): value is string => value !== null)) } });

before(async () => {
  db = await createTestDb();
  app = db.openApp();
});
after(async () => { await db.drop(); });

type Slot = null | { filter: string | null; revoked: boolean };
const options: Slot[] = [null];
for (const filter of [null, digestA, digestB]) for (const revoked of [false, true]) options.push({ filter, revoked });

const ruleFor = (workspaceId: string, policyId: string, slot: NonNullable<Slot>, rule: Pick<PolicyRuleInput, 'subject' | 'resource'>): PolicyRuleInput => ({
  policyId, workspaceId, operations: ['read'], allowedColumns: ['id'], rowFilterDigest: slot.filter, ...rule,
  // Repealed = current version valid in the past (the rule exists, but is no longer valid).
  ...(slot.revoked ? { expiresAt: new Date('2000-01-01T00:00:00Z') } : {}),
});

test('search and decision agree on all combinations of rules (343 scenarios)', async () => {
  let scenario = 0;
  let visible = 0;
  for (const kindUser of options) {
    for (const kindGroup of options) {
      for (const idUser of options) {
        scenario += 1;
        const workspaceId = `ws-${scenario}`;
        const principal: Principal = { tenantId: A, workspaceId, subjectId: 'ana', subjectKind: 'human', groups: ['analysts'], purpose: 'interactive', sessionExpiresAt: '2099-01-01T00:00:00.000Z' };
        const identity: ResolvedIdentity = { principal, delegate: null, token: { jti: null, sid: null, fingerprint: 'f'.repeat(64), expiresAt: 0 } };
        const actor: Principal = { ...principal, subjectId: 'system-installer', subjectKind: 'service', groups: [] };
        const same = await app.withTenant(A, async s => {
          await indexUpsert(s, { workspaceId, kind: 'dataset', id: 'ds-x', version: 'v1', title: 'Item', snippet: 'metadado', sourceRevision: 1 });
          const context = { actor, requestId: 'seed' };
          if (kindUser) await publishPolicy(s, context, ruleFor(workspaceId, 'kind-user', kindUser, { subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset' } }));
          if (kindGroup) await publishPolicy(s, context, ruleFor(workspaceId, 'kind-group', kindGroup, { subject: { kind: 'group', id: 'analysts' }, resource: { kind: 'dataset' } }));
          if (idUser) await publishPolicy(s, context, ruleFor(workspaceId, 'id-user', idUser, { subject: { kind: 'human', id: 'ana' }, resource: { kind: 'dataset', id: 'ds-x' } }));
          const decision = await decide(s, identity, { resource: { tenantId: A, workspaceId, kind: 'dataset', id: 'ds-x', version: 'v1' }, operation: 'read', purpose: 'interactive' }, { versionKey });
          const page = await search.query(s, identity, {}, { requestId: 'req' });
          return { allowed: decision.allow, shown: page.items.length === 1 };
        });
        assert.equal(same.shown, same.allowed, `cenário ${scenario}: ${JSON.stringify({ kindUser, kindGroup, idUser })}`);
        if (same.shown) visible += 1;
      }
    }
  }
  assert.equal(scenario, 343);
  // There are scenarios on both sides (if everything were visible or all denied, agreement would prove nothing).
  assert.ok(visible > 20 && visible < 300, `visible: ${visible}`);
});
