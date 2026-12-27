// Catalogue protocol rules in pure functions. They are actual implementation (the snapshot commit and result
// reading call these functions) and tests confront them with SnapshotPublish and ResultAccess vectors of
// contracts/fixtures/protocols.json: the same entry must give the same verdict and the same oracle code.
import { isValid } from '@datacube/contracts-ts';
import type { PageInfo, Principal,SnapshotRef } from '@datacube/contracts-ts';

export interface Verdict<C extends string> {
  accepted: boolean;
  code: C;
}

export type SnapshotPublishCode = 'accepted' | 'snapshot_conflict';

/** Catalog CAS: commit only goes if expected snapshot-base is the current snapshot (null = dataset without snapshot). */
export function snapshotPublish(input: { expectedSnapshotId: string | null; currentSnapshotId: string | null }): Verdict<SnapshotPublishCode> {
  return input.expectedSnapshotId === input.currentSnapshotId ? { accepted: true, code: 'accepted' } : { accepted: false, code: 'snapshot_conflict' };
}

export type ResultAccessCode = 'accepted' | 'forbidden' | 'expired_or_revoked' | 'cursor_binding';

export interface ResultAccessInput {
  /** Only the derivative output port fills in, after revalidating each origin in the Catalog. */
  authorizedSourceSnapshots?:SnapshotRef[];
  /** What reading needs of the result: scope (run/snapshot/schema nested), policy version, validity and page. */
  result: { policyVersion: string; expiresAt: string; page: Pick<PageInfo, 'filterDigest' | 'order'> } & Record<string, unknown>;
  principal: Pick<Principal, 'tenantId' | 'workspaceId'>;
  currentPolicy: string;
  now: string;
  /** Filter digest and current read order: they need to be the ones on the page for which the cursor was issued. */
  filterDigest: string;
  order: string;
}

/** Every nested object that declares tenant or workspace needs to be the main object (equal to the oracle). */
function inScope(value: unknown, scope: Pick<Principal, 'tenantId' | 'workspaceId'>): boolean {
  if (value === null || typeof value !== 'object') return true;
  const record = value as Record<string, unknown>;
  if ('tenantId' in record && record.tenantId !== scope.tenantId) return false;
  if ('workspaceId' in record && record.workspaceId !== scope.workspaceId) return false;
  return Object.values(record).every(inner => inScope(inner, scope));
}

/**
 * * Access to a result: scope of tenant/workspace, current policy equal to that of the result, undefeated result and
 * reading with the same filter and order of the page (the signed cursor loads both).
 */
export function resultAccess(input: ResultAccessInput): Verdict<ResultAccessCode> {
  const {snapshot,...local}=input.result;
  if (!inScope(local, input.principal)) return { accepted: false, code: 'forbidden' };
  if(!inScope(snapshot,input.principal)){
    if(!isValid('SnapshotRef',snapshot))return {accepted:false,code:'forbidden'};
    const ref=snapshot as SnapshotRef;
    const accepted=ref.resource.tenantId===input.principal.tenantId&&ref.resource.kind==='dataset'&&input.authorizedSourceSnapshots?.some(s=>s.snapshotId===ref.snapshotId&&s.digest===ref.digest&&s.resource.tenantId===ref.resource.tenantId&&s.resource.workspaceId===ref.resource.workspaceId&&s.resource.kind===ref.resource.kind&&s.resource.id===ref.resource.id&&s.resource.version===ref.resource.version);
    if(!accepted)return {accepted:false,code:'forbidden'};
  }
  if (input.result.policyVersion !== input.currentPolicy || Date.parse(input.result.expiresAt) <= Date.parse(input.now)) return { accepted: false, code: 'expired_or_revoked' };
  if (input.filterDigest !== input.result.page.filterDigest || input.order !== input.result.page.order) return { accepted: false, code: 'cursor_binding' };
  return { accepted: true, code: 'accepted' };
}
