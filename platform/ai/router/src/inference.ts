// For successful calls, tess.inference_payload stores the request and response for system.ai.inference_payload.
// Redact keys, tokens and passwords before truncating each side to 8,000 characters.
// This prevents a partial secret from surviving at the cutoff. Provider keys stay in the vault.
// Workspace writes purge records older than 30 days. The read path also filters expired rows.
import { redactContent } from '@datacube/telemetry';
import type { TenantSession } from '@datacube/db';
import type { InferenceEntry } from './engine.ts';

export const inferenceTextLimit = 8000;
export const inferenceRetentionDays = 30;

export const clip = (raw: string): { text: string; truncated: boolean } => {
  const text = redactContent(raw);
  return text.length > inferenceTextLimit ? { text: text.slice(0, inferenceTextLimit), truncated: true } : { text, truncated: false };
};

export async function recordInference(session: TenantSession, workspaceId: string, requesterId: string, entry: InferenceEntry, now: Date): Promise<void> {
  const request = clip(JSON.stringify(entry.messages.map(m => ({ role: m.role, content: m.content }))));
  const response = clip(entry.answer);
  await session.query(
    `INSERT INTO tess.inference_payload (tenant_id, workspace_id, record_id, endpoint_id, model_id, requester_id, request_time, request, response, request_truncated, response_truncated, input_tokens, output_tokens, latency_millis)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT DO NOTHING`,
    [session.tenantId, workspaceId, entry.invocationId, entry.endpoint, entry.model.id, requesterId, now, request.text, response.text, request.truncated, response.truncated, entry.usage.inputTokens, entry.usage.outputTokens, entry.latencyMillis]);
  await session.query('DELETE FROM tess.inference_payload WHERE tenant_id = $1 AND workspace_id = $2 AND request_time < $3',
    [session.tenantId, workspaceId, new Date(now.getTime() - inferenceRetentionDays * 86_400_000)]);
}
