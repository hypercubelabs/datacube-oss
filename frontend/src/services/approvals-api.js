// Approvals inbox on the real API: one read (GET /v1/approval-inbox) and decisions sent to the owner of each origin.
import {phrase} from '../core/i18n.js';
import {request, mutate} from '../real/api.js';
import {inboxPath, decisionRequest} from './approvals-bodies.js';
const page = body => {
  if (!body || !Array.isArray(body.items) || !body.counts) throw new Error(phrase('The server returned an incompatible page.'));
  return {items: body.items, nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null, counts: body.counts, partial: body.partial === true};
};
export const approvalsApi = {
  async list(filters = {}, signal) { return page((await request(inboxPath(filters), {signal})).body); },
  async decide(item, decision, reason) { const r = decisionRequest(item, decision, reason); return (await mutate(r.path, r.body, {etag: r.etag})).body; },
};
