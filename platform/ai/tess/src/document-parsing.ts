// AIM-02: Document Parsing of Volume files (equivalent to `ai_parse_document` of reference).
// The person chooses a Volume, files and the destination table; the dispatcher (closed media sandbox) reads each file with its reading permission,
// extracts texto/Markdown per page or block and the intake saves a table (one line per element; Faulty file turns a line with `error`).
// Durable queue as that of media extractions: lame with lease and fences, up to 3 attempts, nothing partial is published.
import { randomUUID } from 'node:crypto';
import { assertIdempotencyKey, beginIdempotent, finishIdempotent, Denied, hidden } from '@datacube/catalog';
import { digest, isValid, Refusal } from '@datacube/contracts-ts';
import type { Principal } from '@datacube/contracts-ts';
import type { Database, TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { record } from '@datacube/audit';
import { signCursor, verifyCursor } from '@datacube/search';

type Mode = 'auto' | 'ocr';
type Language = 'auto' | 'pt' | 'en';
type State = 'queued' | 'running' | 'succeeded' | 'failed';
type Destination = { catalog: string; schema: string; table: string; mode: 'create' | 'use_existing' | 'replace' };
export type FileError = 'denied' | 'not_found' | 'too_large' | 'unsupported' | 'limit' | 'timeout' | 'unavailable' | 'ocr_unavailable' | 'failed';
export type JobError = 'denied' | 'destination_unavailable' | 'unavailable' | 'failed';
export type FileResult = { path: string; state: 'parsed' | 'partial' | 'failed'; elements: number; error: FileError | null; incomplete: 'time budget exceeded' | 'text limit exceeded' | null };
export type ParsedElement = { index: number; page: number | null; type: string; text: string; markdown: string; method: string };
export type ParseOutcome = { ok: true; elements: ParsedElement[]; extractorVersion: string; incomplete?: { error: 'time budget exceeded' | 'text limit exceeded' } } | { ok: false; error: FileError | 'unavailable' };
type Request = { volume: string; paths: string[]; destination: Destination; mode: Mode; language: Language };
type Row = { workspace_id: string; job_id: string; volume_id: string; paths: string[]; destination: Destination; mode: Mode; language: Language; requester_id: string; requester_kind: 'human' | 'service'; purpose: string; state: State; attempts: number; fence: number; files: FileResult[]; row_count: number; connector_id: string | null; import_id: string | null; error_code: JobError | null; created_at: Date; updated_at: Date; completed_at: Date | null };
type Context = { requestId: string };

/** Columns of the output table, in order. `error` is only filled in on the failed or partial result lines. */
export const DOCUMENT_PARSING_COLUMNS = [
  { name: 'path', type: 'string', nullable: false }, { name: 'page', type: 'integer', nullable: true },
  { name: 'element_index', type: 'integer', nullable: true }, { name: 'element_type', type: 'string', nullable: true },
  { name: 'content', type: 'string', nullable: true }, { name: 'markdown', type: 'string', nullable: true },
  { name: 'method', type: 'string', nullable: true }, { name: 'error', type: 'string', nullable: true },
] as const;
const MAX_JSONL_BYTES = 12 * 1024 * 1024;
const ERROR_TEXT: Record<FileError, string> = {
  denied: 'The file was not found or access was denied', not_found: 'The file was not found in the volume', too_large: 'The file is larger than 16 MiB',
  unsupported: 'Unsupported or corrupted document', limit: 'The document exceeds the size, page or text limits', timeout: 'Parsing timed out',
  unavailable: 'The parsing runtime is not available', ocr_unavailable: 'OCR not available in this installation', failed: 'Parsing failed',
};

const view = (r: Row) => ({
  id: r.job_id, volume: r.volume_id, destination: r.destination, mode: r.mode, language: r.language, state: r.state, files: r.files, rows: r.row_count,
  connectorId: r.connector_id, importId: r.import_id, error: r.error_code, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), completedAt: r.completed_at?.toISOString() ?? null,
});
const invalid = (field?: string, reason: 'invalid' | 'conflict' = 'invalid') => new Refusal(400, 'invalid_schema', field ? [{ field, reason }] : []);
const scope = (s: TenantSession, i: ResolvedIdentity) => [s.tenantId, i.principal.workspaceId];

export interface DocumentParsingPorts {
  /** The caller sees the Volume (READ VOLUME). Denied and nonexistent respond the same. */
  canRead(s: TenantSession, i: ResolvedIdentity, volumeId: string, ctx: Context): Promise<boolean>;
}

export function createDocumentParsingService(options: DocumentParsingPorts & { cursorKey: Uint8Array }) {
  if (options.cursorKey.length < 32) throw new RangeError('cursorKey');
  const own = (s: TenantSession, i: ResolvedIdentity) => !i.delegate && i.principal.delegatedSubjectId === undefined;
  return {
    async create(s: TenantSession, i: ResolvedIdentity, input: unknown, key: string, ctx: Context) {
      if (!own(s, i)) return hidden();
      if (!isValid('DocumentParsingRequest' as never, input)) throw invalid();
      const body = input as Request;
      if (new Set(body.paths).size !== body.paths.length) throw invalid('paths', 'conflict');
      for (const path of body.paths) if (path.startsWith('/') || path.endsWith('/') || path.includes('\\') || /[%\x00-\x1f\x7f]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) throw invalid('paths');
      assertIdempotencyKey(key);
      const op = 'tess.document-parsing.create', hash = digest({ workspaceId: i.principal.workspaceId, body });
      const prior = await beginIdempotent<{ id: string }>(s, i.principal.subjectId, op, key, hash);
      if (prior.replay) {
        const row = (await s.query<Row>('SELECT * FROM tess.document_parse_jobs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND requester_id=$4', [...scope(s, i), prior.replay.id, i.principal.subjectId])).rows[0];
        return row ? view(row) : hidden();
      }
      if (!(await options.canRead(s, i, body.volume, ctx))) return hidden();
      const id = `parse-${randomUUID()}`;
      const row = (await s.query<Row>(
        `INSERT INTO tess.document_parse_jobs (tenant_id,workspace_id,job_id,volume_id,paths,destination,mode,language,requester_id,requester_kind,purpose,state)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'queued') RETURNING *`,
        [...scope(s, i), id, body.volume, JSON.stringify(body.paths), JSON.stringify(body.destination), body.mode, body.language, i.principal.subjectId, i.principal.subjectKind, i.principal.purpose])).rows[0]!;
      await record(s, { principal: i.principal, operation: op, resource: { kind: 'document-parsing-job', id }, decision: 'allowed', policyVersion: 'document-parsing-v1', requestId: ctx.requestId, payload: { volume: body.volume, files: body.paths.length, destination: body.destination, mode: body.mode } });
      await finishIdempotent(s, i.principal.subjectId, op, key, hash, { id });
      return view(row);
    },
    async get(s: TenantSession, i: ResolvedIdentity, id: string, _ctx: Context) {
      if (!own(s, i)) return hidden();
      const row = (await s.query<Row>('SELECT * FROM tess.document_parse_jobs WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND requester_id=$4', [...scope(s, i), id, i.principal.subjectId])).rows[0];
      return row ? view(row) : hidden();
    },
    async list(s: TenantSession, i: ResolvedIdentity, q: { limit?: number; cursor?: string }, _ctx: Context) {
      if (!own(s, i)) return hidden();
      const limit = q.limit ?? 25;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid();
      const bind = { u: 'document-parsing', t: s.tenantId, w: i.principal.workspaceId, s: i.principal.subjectId, f: digest({ limit }) };
      const now = Date.now(), offset = q.cursor ? verifyCursor(options.cursorKey, 'ontology-cursor', q.cursor, bind, now, { staleKeys: [] }) : 0;
      const rows = (await s.query<Row>('SELECT * FROM tess.document_parse_jobs WHERE tenant_id=$1 AND workspace_id=$2 AND requester_id=$3 ORDER BY created_at DESC, job_id DESC LIMIT $4 OFFSET $5', [...scope(s, i), i.principal.subjectId, limit + 1, offset])).rows;
      const more = rows.length > limit;
      return { items: rows.slice(0, limit).map(view), nextCursor: more ? signCursor(options.cursorKey, 'ontology-cursor', bind, offset + limit, Math.min(now + 300000, Date.parse(i.principal.sessionExpiresAt))) : null };
    },
  };
}
export type DocumentParsingService = ReturnType<typeof createDocumentParsingService>;

export interface DocumentParsingWorkerPorts {
  read(s: TenantSession, i: ResolvedIdentity, volumeId: string, path: string, ctx: Context): Promise<{ bytes: Uint8Array } | Denied | null>;
  parse(input: { bytes: Uint8Array; mimeType: string; mode: Mode; language: Language }): Promise<ParseOutcome>;
  /** Create the target connector (dempotent by key) and send JSON Lines for ingestion, with the Main of whom you requested. */
  publish(s: TenantSession, i: ResolvedIdentity, input: { jobId: string; destination: Destination; jsonl: Buffer }, ctx: Context): Promise<{ connectorId: string; importId: string } | Denied>;
}
export interface DocumentParsingWorkerOptions extends DocumentParsingWorkerPorts {
  db: Pick<Database, 'withTenant'>; tenantId: string; subject: string;
  identityFor(s: TenantSession, p: Principal): Promise<ResolvedIdentity | null>;
  gate?: { check(): Promise<{ open: boolean }> };
}

const principal = (tenantId: string, r: Row): Principal => ({ tenantId, workspaceId: r.workspace_id, subjectId: r.requester_id, subjectKind: r.requester_kind, groups: [], purpose: r.purpose, sessionExpiresAt: new Date(Date.now() + 60000).toISOString() });

/** Type of document by ASSINATURA (the extension only decides DOCX, which is a ZIP). */
export function documentMime(path: string, bytes: Uint8Array): string | null {
  const head = Buffer.from(bytes.subarray(0, 8));
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) && /\.docx$/i.test(path)) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return null;
}

type Out = { path: string; page: number | null; element_index: number | null; element_type: string | null; content: string | null; markdown: string | null; method: string | null; error: string | null };
const errorRow = (path: string, code: FileError | string, text = ERROR_TEXT[code as FileError] ?? code): Out => ({ path, page: null, element_index: null, element_type: null, content: null, markdown: null, method: null, error: `${code}: ${text}` });

/** Lines of a file: one element per line; no text or partial result generates a warning line. */
export function rowsOf(path: string, result: FileResult, elements: readonly ParsedElement[]): Out[] {
  const rows: Out[] = elements.map(e => ({ path, page: e.page, element_index: e.index, element_type: e.type, content: e.text, markdown: e.markdown, method: e.method, error: null }));
  if (result.incomplete) rows.push(errorRow(path, 'limit', `Result is incomplete: ${result.incomplete}`));
  else if (!rows.length) rows.push(errorRow(path, 'failed', 'No text was found in the document'));
  return rows;
}

/** Claim and publication are distinct transactions; an unsuccessful attempt never publishes. */
export async function scanDocumentParsingTenants(query: (sql: string, values?: unknown[]) => Promise<{ rows: { tenant_id: string }[] }>): Promise<string[]> {
  return (await query(`SELECT DISTINCT tenant_id FROM tess.document_parse_jobs WHERE (state='queued' AND (retry_at IS NULL OR retry_at<=clock_timestamp())) OR (state='running' AND lease_until<=clock_timestamp()) ORDER BY tenant_id`)).rows.map(r => r.tenant_id);
}

export async function processDocumentParsing(o: DocumentParsingWorkerOptions): Promise<'idle' | 'succeeded' | 'failed'> {
  const tx = <T>(fn: (s: TenantSession) => Promise<T>) => o.db.withTenant(o.tenantId, async s => { if (o.gate && !(await o.gate.check()).open) throw new Refusal(503, 'dependency_unavailable'); return fn(s); }, { subject: o.subject });
  await tx(async s => { await s.query(`UPDATE tess.document_parse_jobs SET state='failed',error_code='failed',lease_until=NULL,updated_at=clock_timestamp(),completed_at=clock_timestamp() WHERE tenant_id=$1 AND state='running' AND attempts>=3 AND lease_until<=clock_timestamp()`, [o.tenantId]); });
  const claimed = await tx(async s => (await s.query<Row>(
    `UPDATE tess.document_parse_jobs SET state='running',attempts=attempts+1,fence=fence+1,lease_until=clock_timestamp()+interval '600 seconds',updated_at=clock_timestamp()
     WHERE (tenant_id,workspace_id,job_id)=(SELECT tenant_id,workspace_id,job_id FROM tess.document_parse_jobs WHERE tenant_id=$1 AND ((state='queued' AND (retry_at IS NULL OR retry_at<=clock_timestamp())) OR (state='running' AND lease_until<=clock_timestamp())) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`, [o.tenantId])).rows[0]);
  if (!claimed) return 'idle';
  const ctx = { requestId: `parse-${randomUUID()}` };
  const finish = (state: 'succeeded' | 'failed', fields: { files?: FileResult[]; rows?: number; connector?: string | null; imported?: string | null; error?: JobError | null; retry?: boolean }) => tx(async s => {
    const retry = fields.retry && claimed.attempts < 3;
    await s.query(
      `UPDATE tess.document_parse_jobs SET state=$5,files=COALESCE($6::jsonb,files),row_count=COALESCE($7,row_count),connector_id=COALESCE($8,connector_id),import_id=COALESCE($9,import_id),error_code=$10,lease_until=NULL,
       retry_at=CASE WHEN $11 THEN clock_timestamp()+interval '30 seconds' END,updated_at=clock_timestamp(),completed_at=CASE WHEN $11 THEN NULL ELSE clock_timestamp() END
       WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND fence=$4 AND state='running' AND lease_until>clock_timestamp()`,
      [o.tenantId, claimed.workspace_id, claimed.job_id, claimed.fence, retry ? 'queued' : state, fields.files ? JSON.stringify(fields.files) : null, fields.rows ?? null, fields.connector ?? null, fields.imported ?? null, fields.error ?? null, !!retry]);
  });
  try {
    const files: FileResult[] = [], lines: string[] = [];
    let size = 0, count = 0;
    const result = await (async () => {
      const identity = await tx(async s => o.identityFor(s, principal(o.tenantId, claimed)));
      if (!identity) return { error: 'denied' as JobError };
      for (const path of claimed.paths) {
        // Each file takes up to 210s in the sandbox: the lease is renewed before each (about checked).
        const alive = await tx(async s => (await s.query(`UPDATE tess.document_parse_jobs SET lease_until=clock_timestamp()+interval '600 seconds' WHERE tenant_id=$1 AND workspace_id=$2 AND job_id=$3 AND fence=$4 AND state='running' AND lease_until>clock_timestamp()`, [o.tenantId, claimed.workspace_id, claimed.job_id, claimed.fence])).rowCount === 1);
        if (!alive) throw new Refusal(503, 'dependency_unavailable');
        const read = await tx(async s => { const i = await o.identityFor(s, principal(o.tenantId, claimed)); return i ? o.read(s, i, claimed.volume_id, path, ctx) : hidden(); }).catch(() => 'failed' as const);
        let item: FileResult = { path, state: 'failed', elements: 0, error: null, incomplete: null }, rows: Out[];
        if (read === 'failed') { item.error = 'failed'; rows = [errorRow(path, 'failed')]; }
        else if (read === null) { item.error = 'not_found'; rows = [errorRow(path, 'not_found')]; }
        else if (read instanceof Denied) { item.error = 'denied'; rows = [errorRow(path, 'denied')]; }
        else {
          const mime = documentMime(path, read.bytes);
          if (read.bytes.byteLength > 16 * 1024 * 1024) { item.error = 'too_large'; rows = [errorRow(path, 'too_large')]; }
          else if (!mime) { item.error = 'unsupported'; rows = [errorRow(path, 'unsupported')]; }
          else {
            const out = await o.parse({ bytes: read.bytes, mimeType: mime, mode: claimed.mode, language: claimed.language });
            if (!out.ok) { item.error = out.error; rows = [errorRow(path, out.error)]; }
            else { item = { path, state: out.incomplete ? 'partial' : 'parsed', elements: out.elements.length, error: null, incomplete: out.incomplete?.error ?? null }; rows = rowsOf(path, item, out.elements); }
          }
        }
        let text = rows.map(r => JSON.stringify(r)).join('\n');
        if (size + Buffer.byteLength(text) + 1 > MAX_JSONL_BYTES) { item = { path, state: 'failed', elements: 0, error: 'limit', incomplete: null }; text = JSON.stringify(errorRow(path, 'limit')); rows = [errorRow(path, 'limit')]; }
        size += Buffer.byteLength(text) + 1; count += rows.length; lines.push(text); files.push(item);
      }
      return null;
    })();
    if (result) { await finish('failed', { files, error: result.error }); return 'failed'; }
    const published = await tx(async s => {
      const i = await o.identityFor(s, principal(o.tenantId, claimed));
      return i ? o.publish(s, i, { jobId: claimed.job_id, destination: claimed.destination, jsonl: Buffer.from(lines.join('\n') + '\n') }, ctx) : hidden();
    });
    if (published instanceof Denied) { await finish('failed', { files, rows: count, error: 'denied' }); return 'failed'; }
    await finish('succeeded', { files, rows: count, connector: published.connectorId, imported: published.importId });
    return 'succeeded';
  } catch (error) {
    const code = error instanceof Refusal && [400, 404, 409, 422].includes(error.status) ? 'destination_unavailable' : 'failed';
    await finish('failed', { error: code, retry: code === 'failed' });
    return 'failed';
  }
}
