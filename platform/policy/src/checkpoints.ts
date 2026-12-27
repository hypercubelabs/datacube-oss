// Checkpoints (DAT-124) require recorded justification before viewing or exporting sensitive data.
// Data owns rules and justifications in dados.*. Evaluate them here so decide denies access without valid justification.
// A rule is valid for a feature (dataset or object type) or for everything that carries a mark (DAT-117), per action.
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { markedKinds, requiredMarkings, markingKey } from './markings.ts';

export type CheckpointAction = 'view' | 'export';
export type CheckpointPrompt = 'text' | 'reasons';
export interface AppliedCheckpoint { ruleId: string; promptType: CheckpointPrompt; reasons: string[]; validityMinutes: number }
export interface CheckpointStatus { rule: AppliedCheckpoint | null; satisfied: boolean; validUntil: Date | null }

/** Checkpoint action of a `decide` operation: reading dataset or object type is "view". */
export const checkpointActionOf = (kind: string, operation: string): CheckpointAction | null => (markedKinds.includes(kind) && operation === 'read' ? 'view' : null);

/** Rule that applies to appeal and action. With more than one (resource and marking), it is worth the strictest: the lowest validity. */
export async function applicableCheckpoint(s: TenantSession, ws: string, kind: string, id: string, action: CheckpointAction): Promise<AppliedCheckpoint | null> {
  if (!markedKinds.includes(kind)) return null;
  const hasRules = (await s.query('SELECT 1 FROM dados.checkpoint_rules WHERE tenant_id=$1 AND workspace_id=$2 AND action=$3 AND deleted_at IS NULL LIMIT 1', [s.tenantId, ws, action])).rows.length;
  if (!hasRules) return null;
  const marks = (await requiredMarkings(s, ws, [{ kind, id }])).get(markingKey(kind, id)) ?? [];
  const row = (await s.query<{ rule_id: string; prompt_type: CheckpointPrompt; reasons: string[]; validity_minutes: number }>(
    `SELECT rule_id,prompt_type,reasons,validity_minutes FROM dados.checkpoint_rules
      WHERE tenant_id=$1 AND workspace_id=$2 AND action=$3 AND deleted_at IS NULL AND ((scope_kind=$4 AND scope_id=$5) OR (scope_kind='marking' AND scope_id=ANY($6::text[])))
      ORDER BY validity_minutes, (prompt_type='reasons') DESC, rule_id LIMIT 1`, [s.tenantId, ws, action, kind, id, marks])).rows[0];
  return row ? { ruleId: row.rule_id, promptType: row.prompt_type, reasons: row.reasons, validityMinutes: row.validity_minutes } : null;
}

/** Does the person have valid justification (now) for the appeal and action? Without applicable rule, nothing is required. */
export async function checkpointStatus(s: TenantSession, i: ResolvedIdentity, ws: string, kind: string, id: string, action: CheckpointAction, now: Date): Promise<CheckpointStatus> {
  const rule = await applicableCheckpoint(s, ws, kind, id, action);
  if (!rule) return { rule: null, satisfied: true, validUntil: null };
  const row = (await s.query<{ expires_at: Date | null }>(
    `SELECT max(expires_at) AS expires_at FROM dados.checkpoint_justifications
      WHERE tenant_id=$1 AND workspace_id=$2 AND subject_kind=$3 AND subject_id=$4 AND resource_kind=$5 AND resource_id=$6 AND action=$7 AND granted_at<=$8 AND expires_at>$8`,
    [s.tenantId, ws, i.principal.subjectKind, i.principal.subjectId, kind, id, action, now])).rows[0];
  return { rule, satisfied: !!row?.expires_at, validUntil: row?.expires_at ?? null };
}
