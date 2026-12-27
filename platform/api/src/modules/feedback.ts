import { randomUUID } from 'node:crypto';
import { Refusal, isValid, digest } from '@datacube/contracts-ts';
import type { Feedback, FeedbackRequest } from '@datacube/contracts-ts';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { record, NO_POLICY } from '@datacube/audit';
import { collectPage, decodeCursor, pageLimit } from '@datacube/runs';
import type { ApiModule } from '../module.ts';
import { authenticate, sessionRequirement, withIdentity } from '../auth.ts';

const feedback: ApiModule = {
  name: 'feedback',
  register(app, context) {
    const auth = { onRequest: authenticate(context) };
    app.post('/v1/feedback', { ...auth, bodyLimit: 2900000 }, async (request, reply) => {
      const key = assertIdempotencyKey(request.headers['idempotency-key']);
      if (!isValid('FeedbackRequest', request.body)) throw new Refusal(400, 'invalid_schema');
      const input = request.body as FeedbackRequest;
      let screenshot: Buffer | null = null, screenshotMime: string | null = null;
      if (input.screenshot !== undefined) {
        const match = /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(input.screenshot)!;
        screenshot = Buffer.from(match[2]!, 'base64'); screenshotMime = match[1]!;
        const png = screenshot.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
        const jpeg = screenshot[0]===255 && screenshot[1]===216 && screenshot[2]===255 && screenshot.at(-2)===255 && screenshot.at(-1)===217;
        if (!screenshot.length || screenshot.length > 2097152 || screenshot.toString('base64') !== match[2] || (screenshotMime==='image/png' ? !png : !jpeg)) throw new Refusal(400,'invalid_schema',[{field:'screenshot',reason:'invalid'}]);
      }
      if (!input.text.trim()) throw new Refusal(400, 'invalid_schema');
      const result = await withIdentity(context, request, sessionRequirement, async ({ session, identity }) => {
        const p = identity.principal;
        const operation = `feedback.create.${p.workspaceId}`, hash = digest(input);
        const receipt = await beginIdempotent<Feedback>(session, p.subjectId, operation, key, hash);
        if (receipt.replay) return receipt.replay;
        await session.query("SELECT set_config('app.feedback_workspace',$1,true)", [p.workspaceId]);
        const id = randomUUID(), createdAt = new Date().toISOString();
        await session.query(
          'INSERT INTO fundacao.feedback (tenant_id,workspace_id,subject_id,feedback_id,page,text,rating,created_at,may_contact,screenshot,screenshot_mime) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
          [session.tenantId, p.workspaceId, p.subjectId, id, input.page, input.text.trim(), input.rating ?? null, createdAt, input.mayContact ?? false, screenshot, screenshotMime]);
        await record(session, { principal: p, operation: 'feedback.create', resource: { kind: 'feedback', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId: request.id, payload: {} });
        const result = { id, workspaceId: p.workspaceId, subjectId: p.subjectId, page: input.page, text: input.text.trim(), rating: input.rating ?? null, mayContact: input.mayContact ?? false, screenshot: input.screenshot ?? null, createdAt } satisfies Feedback;
        await finishIdempotent(session, p.subjectId, operation, key, hash, result);
        return result;
      });
      return reply.code(201).header('cache-control', 'no-store').send(result);
    });
    app.get<{ Querystring: { limit?: string; cursor?: string } }>('/v1/feedback', { ...auth, schema: { querystring: {
      type: 'object', additionalProperties: false, properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' }, cursor: { type: 'string', minLength: 1, maxLength: 512 } },
    } } }, async (request, reply) => {
      const result = await withIdentity(context, request, sessionRequirement, async ({ session, identity }) => {
        const p = identity.principal;
        const allowed = !identity.delegate && !p.delegatedSubjectId && p.subjectKind === 'human' && p.groups.includes('admin');
        await record(session, { principal: p, operation: 'feedback.read', resource: { kind: 'feedback', id: p.workspaceId }, decision: allowed ? 'allowed' : 'denied', policyVersion: NO_POLICY, requestId: request.id, payload: {} });
        if (!allowed) return null;
        await session.query("SELECT set_config('app.feedback_workspace',$1,true), set_config('app.feedback_admin','true',true)", [p.workspaceId]);
        type Row = { feedback_id: string; workspace_id: string; subject_id: string; page: string; text: string; rating: number | null; may_contact: boolean; screenshot: Buffer | null; screenshot_mime: string | null; created_at: Date };
        const { accepted, next } = await collectPage<Row>(Math.min(8,pageLimit(request.query.limit === undefined ? undefined : Number(request.query.limit))), request.query.cursor === undefined ? null : decodeCursor(request.query.cursor),
          async (after, size) => (await session.query<Row>(`SELECT * FROM fundacao.feedback WHERE tenant_id=$1 AND workspace_id=$2
            AND ($3::timestamptz IS NULL OR (created_at,feedback_id)<($3,$4)) ORDER BY created_at DESC,feedback_id DESC LIMIT $5`,
            [session.tenantId, p.workspaceId, after?.createdAt ?? null, after?.id ?? null, size])).rows,
          row => ({ createdAt: row.created_at, id: row.feedback_id }), async () => true);
        return { items: accepted.map(row => ({ id: row.feedback_id, workspaceId: row.workspace_id, subjectId: row.subject_id, page: row.page, text: row.text, rating: row.rating, mayContact: row.may_contact, screenshot: row.screenshot ? `data:${row.screenshot_mime};base64,${row.screenshot.toString('base64')}` : null, createdAt: row.created_at.toISOString() })), nextCursor: next };
      });
      if (!result) throw new Refusal(403, 'forbidden');
      return reply.header('cache-control', 'no-store').send(result);
    });
  },
};
export default feedback;
