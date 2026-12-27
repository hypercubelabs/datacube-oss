// DAT-136: Single Approvals Box (owner Actions). LEITURA projection on who already decides: Action proposals (actions) and memory suggestions (Tess).
// It does not create status or approve: each item brings the origin and revision, and the decision goes to the owner's route (`/v1/action-proposals/{id}/approval`, `/v1/memories/{id}/approve|reject`).
import { obj, ref, str, en, int, id, digest, time, nullable, arr, bool } from './common.mjs';
export const approvalInbox = {
  ApprovalInboxItem: obj({
    origin: en('action', 'memory'), ref: ref('ResourceRef'), revision: int(1), state: en('pending', 'approved', 'rejected', 'expired', 'invalidated'),
    title: str(300), summary: { type: 'string', maxLength: 500 },
    requestedBy: obj({ kind: en('person', 'tess', 'automation'), subjectId: id, automation: nullable(obj({ id, name: str(200) })) }),
    requestedAt: time, expiresAt: nullable(time),
    changes: arr(obj({ typeId: nullable(id), objectId: nullable(id), property: nullable(id), proposed: nullable(ref('TypedValue')), text: nullable(str(300)) }), 0, 50),
    objects: arr(obj({ typeId: id, objectId: id }), 0, 50),
    previewDigest: nullable(digest), inputDigest: nullable(digest), canDecide: bool,
    decision: nullable(obj({ subjectId: id, decidedAt: time, reason: nullable(str(500)) })),
    // DAT-187: the outcome of the approval of an Action. applied proposal = the change was recorded; failed = the application was refused (reason says why); not_applied = still without outcome. Null out of approved action.
    application: nullable(obj({ state: en('applied', 'failed', 'not_applied'), invocationId: nullable(id), reason: nullable(str(300)), at: nullable(time) })),
  }, ['application']),
  ApprovalInboxPage: obj({
    items: arr(ref('ApprovalInboxItem'), 0, 100), nextCursor: nullable(str(512)),
    counts: obj({ action: int(0), memory: int(0), total: int(0) }), partial: bool,
  }),
};
