// Readings and state transitions in the group tables. Proposal and approval only change status (the database does not let anything move; each change goes up the review.
import type { TenantSession } from '@datacube/db';
import { approvalColumns, invocationColumns, proposalColumns } from './model.ts';
import type { ApprovalRow, ApprovalState, InvalidReason, InvocationRow, ProposalRow, ProposalState } from './model.ts';

/** The workspace proposal; with `lock` the line is locked until the end of the transaction (serializes approval, invocation and maturity). */
export async function loadProposal(session: TenantSession, workspaceId: string, proposalId: string, lock = false): Promise<ProposalRow | null> {
  const { rows } = await session.query<ProposalRow>(
    `SELECT ${proposalColumns} FROM acoes.proposals WHERE tenant_id = $1 AND workspace_id = $2 AND proposal_id = $3 ${lock ? 'FOR UPDATE' : ''}`,
    [session.tenantId, workspaceId, proposalId],
  );
  return rows[0] ?? null;
}

export async function loadApprovalById(session: TenantSession, workspaceId: string, approvalId: string, lock = false): Promise<ApprovalRow | null> {
  const { rows } = await session.query<ApprovalRow>(
    `SELECT ${approvalColumns} FROM acoes.approvals WHERE tenant_id = $1 AND workspace_id = $2 AND approval_id = $3 ${lock ? 'FOR UPDATE' : ''}`,
    [session.tenantId, workspaceId, approvalId],
  );
  return rows[0] ?? null;
}

export async function loadApprovalOf(session: TenantSession, workspaceId: string, proposalId: string, lock = false): Promise<ApprovalRow | null> {
  const { rows } = await session.query<ApprovalRow>(
    `SELECT ${approvalColumns} FROM acoes.approvals WHERE tenant_id = $1 AND workspace_id = $2 AND proposal_id = $3 ${lock ? 'FOR UPDATE' : ''}`,
    [session.tenantId, workspaceId, proposalId],
  );
  return rows[0] ?? null;
}

export async function loadInvocationById(session: TenantSession, workspaceId: string, invocationId: string): Promise<InvocationRow | null> {
  const { rows } = await session.query<InvocationRow>(
    `SELECT ${invocationColumns} FROM acoes.invocations WHERE tenant_id = $1 AND workspace_id = $2 AND invocation_id = $3`,
    [session.tenantId, workspaceId, invocationId],
  );
  return rows[0] ?? null;
}

export async function loadInvocationOf(session: TenantSession, workspaceId: string, proposalId: string): Promise<InvocationRow | null> {
  const { rows } = await session.query<InvocationRow>(
    `SELECT ${invocationColumns} FROM acoes.invocations WHERE tenant_id = $1 AND workspace_id = $2 AND proposal_id = $3`,
    [session.tenantId, workspaceId, proposalId],
  );
  return rows[0] ?? null;
}

/** Change the status of the proposal and return the new revision. `invalidated` requires motive; others do not have (the database checks out). */
export async function setProposalState(session: TenantSession, workspaceId: string, proposalId: string, state: Exclude<ProposalState, 'preview'>, reason: InvalidReason | null, now: Date): Promise<number> {
  const { rows } = await session.query<{ revision: number }>(
    `UPDATE acoes.proposals SET state = $4, invalid_reason = $5, revision = revision + 1, updated_at = $6
      WHERE tenant_id = $1 AND workspace_id = $2 AND proposal_id = $3 RETURNING revision`,
    [session.tenantId, workspaceId, proposalId, state, reason, now],
  );
  return rows[0]!.revision;
}

/** Change the status of approval (repealed, expired) and return the new revision. */
export async function setApprovalState(session: TenantSession, workspaceId: string, approvalId: string, state: Exclude<ApprovalState, 'approved' | 'rejected'>, now: Date): Promise<number> {
  const { rows } = await session.query<{ revision: number }>(
    `UPDATE acoes.approvals SET state = $4, revoked_at = $5, revision = revision + 1
      WHERE tenant_id = $1 AND workspace_id = $2 AND approval_id = $3 RETURNING revision`,
    [session.tenantId, workspaceId, approvalId, state, state === 'revoked' ? now : null],
  );
  return rows[0]!.revision;
}

