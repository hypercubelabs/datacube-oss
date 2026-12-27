// DAT-177 T5: tess.conversation_messages messages. The outside conversation remains the same (`messages` = the latest, `messageCount` = total);
// the JSONB body only guards metadata. Recording a commit only moves new or changed messages, does not re-record history.
import { digest } from '@datacube/contracts-ts';
import type { Conversation } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { messageTokens } from './tokens.ts';

// In the database the proof is internal to the message. In memory, the symbol survives the copies
// of the conversation and stays outside of public JSON and API contracts.
export const verifiedInputSources = Symbol('verifiedInputSources');
export type Message = Conversation['messages'][number] & { [verifiedInputSources]?: true };
export type StoredMessage = Conversation['messages'][number] & { inputSourcesVerified?: true };

export function decodeMessage({ inputSourcesVerified, ...message }: StoredMessage): Message {
  return inputSourcesVerified === true ? { ...message, [verifiedInputSources]: true } : message;
}

function encodeMessage({ [verifiedInputSources]: verified, ...message }: Message): StoredMessage {
  return verified === true ? { ...message, inputSourcesVerified: true } : message;
}
/** How many recent messages the conversation read back. Previous ones come paged. */
export const RECENT_WINDOW = 100;
type Key = { s: TenantSession; ws: string; id: string };

export async function readRecent(k: Key, limit = RECENT_WINDOW): Promise<{ messages: Message[]; total: number }> {
  const rows = await k.s.query<{ body: StoredMessage }>('SELECT body FROM (SELECT body,seq FROM tess.conversation_messages WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 ORDER BY seq DESC LIMIT $4) r ORDER BY seq', [k.s.tenantId, k.ws, k.id, limit]);
  const total = await k.s.query<{ n: number }>('SELECT count(*)::int AS n FROM tess.conversation_messages WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3', [k.s.tenantId, k.ws, k.id]);
  return { messages: rows.rows.map(r => decodeMessage(r.body)), total: total.rows[0]!.n };
}

/** History page, from the latest to the oldest. `before` = Seq from the oldest ever read. */
export async function readPage(k: Key, before: number | undefined, limit: number): Promise<{ items: Array<Message & { seq?: never }>; total: number; nextBefore: number | null }> {
  const rows = await k.s.query<{ body: StoredMessage; seq: number }>('SELECT body,seq FROM tess.conversation_messages WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND ($4::int IS NULL OR seq<$4) ORDER BY seq DESC LIMIT $5', [k.s.tenantId, k.ws, k.id, before ?? null, limit + 1]);
  const page = rows.rows.slice(0, limit);
  const total = await k.s.query<{ n: number }>('SELECT count(*)::int AS n FROM tess.conversation_messages WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3', [k.s.tenantId, k.ws, k.id]);
  return { items: page.map(r => decodeMessage(r.body)).reverse(), total: total.rows[0]!.n, nextBefore: rows.rows.length > limit ? page.at(-1)!.seq : null };
}

/** All messages in order, up to the message specified (including). `null` if the message does not exist in the conversation. Used by fork. */
export async function readUpTo(k: Key, messageId: string): Promise<Message[] | null> {
  const at = await k.s.query<{ seq: number }>('SELECT seq FROM tess.conversation_messages WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND message_id=$4', [k.s.tenantId, k.ws, k.id, messageId]);
  if (!at.rows[0]) return null;
  const rows = await k.s.query<{ body: StoredMessage }>('SELECT body FROM tess.conversation_messages WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND seq<=$4 ORDER BY seq', [k.s.tenantId, k.ws, k.id, at.rows[0].seq]);
  return rows.rows.map(r => decodeMessage(r.body));
}

/** Saves new or changed `next` messages (by id). Change of CONTENTS rises content_revision and invalidates the summary that covered the message. */
export async function writeMessages(k: Key, messages: ReadonlyArray<Message>, family = 'default'): Promise<void> {
  if (!messages.length) return;
  const ids = messages.map(m => m.id);
  const have = await k.s.query<{ message_id: string; seq: number; body: StoredMessage }>('SELECT message_id,seq,body FROM tess.conversation_messages WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND message_id=ANY($4::text[])', [k.s.tenantId, k.ws, k.id, ids]);
  const byId = new Map(have.rows.map(r => [r.message_id, r]));
  let next = (await k.s.query<{ n: number }>('SELECT coalesce(max(seq),0)::int AS n FROM tess.conversation_messages WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3', [k.s.tenantId, k.ws, k.id])).rows[0]!.n;
  for (const m of messages) {
    const old = byId.get(m.id), body = encodeMessage(m);
    if (!old) {
      next += 1;
      await k.s.query('INSERT INTO tess.conversation_messages(tenant_id,workspace_id,conversation_id,seq,message_id,role,body,token_count,token_method) VALUES($1,$2,$3,$4,$5,$6,$7,$8,\'estimated\')', [k.s.tenantId, k.ws, k.id, next, m.id, m.role === 'assistant' ? 'assistant' : 'user', body, messageTokens(m.content, family)]);
      continue;
    }
    if (digest(old.body) === digest(body)) continue;
    const contentChanged = old.body.content !== m.content || digest(old.body.sources) !== digest(m.sources);
    await k.s.query(`UPDATE tess.conversation_messages SET body=$5,token_count=$6,token_method='estimated',content_revision=content_revision+$7 WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND message_id=$4`, [k.s.tenantId, k.ws, k.id, m.id, body, messageTokens(m.content, family), contentChanged ? 1 : 0]);
    // RC6: fixing a covered message invalidates the summary (the next recalculate assembly).
    if (contentChanged) await k.s.query("UPDATE tess.conversation_summaries SET state='invalidated',invalid_reason='message_changed' WHERE tenant_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND state='active' AND covers_to_seq>=$4", [k.s.tenantId, k.ws, k.id, old.seq]);
  }
}
