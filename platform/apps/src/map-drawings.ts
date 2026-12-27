// DAT-129: unique design owner. RLS includes subject; sharing only grants reading.
import { randomUUID } from 'node:crypto';
import { record } from '@datacube/audit';
import { assertValid, digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { MapDrawing, MapDrawingRequest, MapDrawingPage } from '@datacube/contracts-ts';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent, hidden, Denied } from '@datacube/catalog';
import { signCursor, verifyCursor } from '@datacube/search';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';

type Context = { requestId: string };
type Row = { drawing_id: string; owner_subject_id: string; revision: number; document: MapDrawingRequest; shared_with: string[]; deleted: boolean; created_at: Date; updated_at: Date };
const invalid = () => new Refusal(400, 'invalid_schema');
async function membership(s: TenantSession, i: ResolvedIdentity) {
  if (s.subject !== i.principal.subjectId || s.tenantId !== i.principal.tenantId) throw new Refusal(403, 'forbidden');
  const { rows } = await s.query('SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND state=\'active\'', [s.tenantId, i.principal.workspaceId, i.principal.subjectId]);
  if (!rows.length) throw new Refusal(403, 'forbidden');
}
function output(r: Row): MapDrawing {
  return assertValid('MapDrawing', { ...r.document, sharedWith: r.shared_with, id: r.drawing_id, ownerSubjectId: r.owner_subject_id, revision: r.revision, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() });
}
async function load(s: TenantSession, i: ResolvedIdentity, id: string, lock = false) {
  const { rows } = await s.query<Row>(`SELECT * FROM aplicacoes.map_drawings WHERE tenant_id=$1 AND workspace_id=$2 AND drawing_id=$3 ${lock ? 'FOR UPDATE' : ''}`, [s.tenantId, i.principal.workspaceId, id]);
  return rows[0];
}
async function input(s: TenantSession, i: ResolvedIdentity, body: unknown) {
  if (!isValid('MapDrawingRequest', body)) throw invalid();
  const d = body as MapDrawingRequest;
  if (d.kind === 'point' && d.points.length !== 1 || d.kind === 'line' && d.points.length < 2 || d.kind === 'polygon' && d.points.length < 3) throw invalid();
  if (Buffer.byteLength(JSON.stringify(d)) > 65536 || d.sharedWith.includes(i.principal.subjectId)) throw invalid();
  if (d.sharedWith.length) {
    const { rows } = await s.query<{ subject_id: string }>('SELECT subject_id FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=ANY($3::text[]) AND state=\'active\' AND subject_kind=\'human\'', [s.tenantId, i.principal.workspaceId, d.sharedWith]);
    if (rows.length !== d.sharedWith.length) throw invalid();
  }
  return d;
}
async function audit(s: TenantSession, i: ResolvedIdentity, id: string, operation: string, ctx: Context) {
  await record(s, { principal: i.principal, operation, resource: { kind: 'map-drawing', id }, decision: 'allowed', policyVersion: 'drawing-owner-v1', requestId: ctx.requestId, payload: {} });
}
export async function getDrawing(s: TenantSession, i: ResolvedIdentity, id: string): Promise<MapDrawing | Denied> {
  await membership(s, i);
  const row = await load(s, i, id);
  return !row || row.deleted ? hidden() : output(row);
}
export async function listDrawings(s: TenantSession, i: ResolvedIdentity, opts: { limit?: number; cursor?: string }, key: Uint8Array): Promise<MapDrawingPage> {
  await membership(s, i);
  const limit = opts.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid();
  const binding = { u: 'map-drawings', t: s.tenantId, w: i.principal.workspaceId, s: i.principal.subjectId, d: i.delegate?.subjectId ?? null, l: String(limit) };
  const offset = opts.cursor ? verifyCursor(key, 'workspace-cursor', opts.cursor, binding, Date.now()) : 0;
  const { rows } = await s.query<Row>('SELECT * FROM aplicacoes.map_drawings WHERE tenant_id=$1 AND workspace_id=$2 AND NOT deleted ORDER BY drawing_id COLLATE "C" LIMIT $3 OFFSET $4', [s.tenantId, i.principal.workspaceId, limit + 1, offset]);
  return { items: rows.slice(0, limit).map(output), nextCursor: rows.length > limit ? signCursor(key, 'workspace-cursor', binding, offset + limit, Date.now() + 600000) : null };
}
export async function createDrawing(s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, ctx: Context): Promise<MapDrawing> {
  await membership(s, i); assertIdempotencyKey(key);
  const doc = await input(s, i, body), subject = i.principal.subjectId;
  const op = `map-drawing.create:${i.principal.workspaceId}`, hash = digest(doc);
  const replay = await beginIdempotent<MapDrawing>(s, subject, op, key, hash);
  if (replay.replay) {
    const live = await load(s, i, replay.replay.id);
    if (!live || live.deleted) throw new Refusal(409, 'revision_conflict');
    return replay.replay;
  }
  const id = randomUUID();
  const { rows } = await s.query<Row>('INSERT INTO aplicacoes.map_drawings (tenant_id,workspace_id,drawing_id,owner_subject_id,revision,document,shared_with) VALUES ($1,$2,$3,$4,1,$5,$6) RETURNING *', [s.tenantId, i.principal.workspaceId, id, subject, JSON.stringify(doc), doc.sharedWith]);
  const result = output(rows[0]!);
  await audit(s, i, id, 'map.drawing.create', ctx);
  await finishIdempotent(s, subject, op, key, hash, result);
  return result;
}
export async function changeDrawing(s: TenantSession, i: ResolvedIdentity, id: string, body: unknown, expected: number, key: string, remove: boolean, ctx: Context): Promise<MapDrawing | { deleted: true } | Denied> {
  await membership(s, i); assertIdempotencyKey(key);
  if (!Number.isInteger(expected) || expected < 1) throw invalid();
  const row = await load(s, i, id, true);
  if (!row || row.owner_subject_id !== i.principal.subjectId) return hidden();
  const doc = remove ? row.document : await input(s, i, body);
  const op = `map-drawing.${remove ? 'delete' : 'update'}:${i.principal.workspaceId}:${id}`, hash = digest({ body: remove ? null : doc, expected });
  const replay = await beginIdempotent<MapDrawing | { deleted: true }>(s, i.principal.subjectId, op, key, hash);
  if (replay.replay) return replay.replay;
  if (row.deleted) return hidden();
  if (row.revision !== expected) throw new Refusal(409, 'revision_conflict');
  const { rows } = await s.query<Row>('UPDATE aplicacoes.map_drawings SET revision=revision+1,document=$4,shared_with=$5,deleted=$6,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND drawing_id=$3 RETURNING *', [s.tenantId, i.principal.workspaceId, id, JSON.stringify(doc), remove ? [] : doc.sharedWith, remove]);
  const result = remove ? { deleted: true as const } : output(rows[0]!);
  await audit(s, i, id, remove ? 'map.drawing.delete' : 'map.drawing.update', ctx);
  await finishIdempotent(s, i.principal.subjectId, op, key, hash, result);
  return result;
}
