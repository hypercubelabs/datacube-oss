// Data Classification Service (DAT-104): Catalog configuration, scans, detections, auto-tagging, exclusion, masked
// access and custom classifiers. Denied returns as Denied (404 without revealing existence) and leaves
// audit; the API launches them after commit.
import { createHash } from 'node:crypto';
import { record } from '@datacube/audit';
import { digest, Refusal } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { workspacePrincipalEmail } from '@datacube/identity';
import { catalogBindingAccess, createObjectMetadataService, currentPolicyVersion, decideCatalogAndAudit, operationsFor, ownsPermissionTargetAt, resolveCanonicalCatalog } from '@datacube/policy';
import { Denied, hidden } from '../outcome.ts';
import { beginIdempotent, finishIdempotent, assertIdempotencyKey } from '../idempotency.ts';
import { catalogPermissionTarget } from '../permissions.ts';
import { catalogMetadataTarget } from '../metadata-target.ts';
import { canCreateTags, canOnTag, createGovernedTagsService, governedTagDefinitions, isMetastoreAdmin } from '../governed-tags.ts';
import { dataPolicyGuard } from '../data-policy-guard.ts';
import { activeClassKeys, classByKey, classCatalog } from './classes.ts';
import { classifyColumn, cleanSamples, defaultThreshold, isInconclusive, shapeOf } from './classify.ts';
import { generateRule, matchColumn, maxClassifiers, maxSampleColumns, validRule } from './custom.ts';
import type { Rule } from './custom.ts';
import type { DataClassificationOptions } from './ports.ts';

type Ctx = { requestId: string };
type Mode = 'manage' | 'metadata' | 'select';
const DAY = 86_400_000;
const idOf = (...parts: string[]): string => createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32);
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
const iso = (d: Date | string | null | undefined): string | null => d ? new Date(d).toISOString() : null;
const schemaNamePattern = /^[a-z0-9][a-z0-9_]{0,62}$/;

interface ConfigRow { catalog_name: string; scope: 'all' | 'selected'; schemas: string[]; excluded_schemas: string[]; revision: number; updated_by: string; updated_by_kind: 'human' | 'service'; updated_at: Date; last_scan_at: Date | null; full_scan_requested: boolean; next_scan_at: Date; tables_scanned_total: number }
interface DetectionRow { detection_id: string; catalog_name: string; schema_name: string; table_name: string; dataset_id: string; column_name: string; class_key: string; classifier_id: string | null; confidence: number; first_detected_at: Date; last_detected_at: Date; excluded: boolean; review_status: 'tagged' | 'excluded' | null; tag_applied: boolean; masked_samples: string[]; tag_key: string; tag_value: string | null }
interface ScanRow { scan_id: string; catalog_name: string; kind: 'incremental' | 'full'; state: 'queued' | 'running' | 'succeeded' | 'failed'; requested_by: string; requested_by_kind: 'human' | 'service'; since: Date | null; started_at: Date | null; finished_at: Date | null; tables_scanned: number; errors: number; error_messages: string[]; work: WorkItem[] }
interface WorkItem { datasetId: string; schema: string; table: string; state: 'todo' | 'pending' | 'done' | 'error'; ref?: string; message?: string; startedAt?: string; waitingSince?: string }
interface ClassifierRow { classifier_id: string; tag_key: string; tag_value: string | null; description: string | null; columns: ColumnRef[]; rule: Rule & { governed?: boolean }; summary: string; preview: Array<{ name: string; values: string[] }>; state: 'active' | 'suspended'; suspended_reason: string | null; revision: number; created_by: string; created_at: Date; updated_by: string; updated_at: Date }
export interface ColumnRef { catalog: string; schema: string; table: string; column: string }

export function createDataClassificationService(o: DataClassificationOptions) {
  const now = () => o.now?.() ?? new Date();
  const threshold = o.threshold ?? defaultThreshold;
  const allowed = activeClassKeys(o.regions);
  const interval = o.intervalMs ?? DAY;
  const tags = createObjectMetadataService(o.policy, catalogMetadataTarget);

  async function audit(s: TenantSession, i: ResolvedIdentity, operation: string, id: string, decision: 'allowed' | 'denied', ctx: Ctx, payload: object = {}) {
    await record(s, { principal: i.principal, operation, resource: { kind: 'data_classification', id }, decision, policyVersion: await currentPolicyVersion(s, i.principal.workspaceId, o.policy.versionKey), requestId: ctx.requestId, payload });
  }
  async function deny(s: TenantSession, i: ResolvedIdentity, operation: string, id: string, ctx: Ctx): Promise<Denied> {
    await audit(s, i, operation, id, 'denied', ctx);
    return hidden();
  }
  const decideOn = async (s: TenantSession, i: ResolvedIdentity, ws: string, kind: string, id: string, operation: string, ctx: Ctx) => {
    const { decision } = await decideCatalogAndAudit(s, i, { resource: { tenantId: s.tenantId, workspaceId: ws, kind, id, version: 'current' }, operation, purpose: i.principal.purpose }, ctx, o.policy);
    return decision;
  };
  async function scopeOf(s: TenantSession, i: ResolvedIdentity, catalog: string) {
    return resolveCanonicalCatalog(s, i.principal.workspaceId, catalog);
  }
  /** Habilitar/configurar: catalogue, administrator or MANAGE owner. See results: MANAGE, READ METADATA or USE CATALOG (+ table reading). */
  async function access(s: TenantSession, i: ResolvedIdentity, catalog: string, need: 'manage' | 'view', ctx: Ctx): Promise<{ ws: string; name: string; mode: Mode } | Denied> {
    const scope = await scopeOf(s, i, catalog);
    const op = need === 'manage' ? 'data_classification.configure' : 'data_classification.read';
    if (!scope) return deny(s, i, op, catalog, ctx);
    const { storageWorkspaceId: ws, catalogName: name } = scope;
    const target = await catalogPermissionTarget(s, ws, 'catalog', name);
    if (!target || !await catalogBindingAccess(s, i, { tenantId: s.tenantId, workspaceId: ws, kind: 'catalog', id: name, version: target.revision }, need === 'manage' ? 'write' : 'read')) return deny(s, i, op, name, ctx);
    let manage = await ownsPermissionTargetAt(s, i, target) || await isMetastoreAdmin(s, i);
    if (!manage) {
      manage = true;
      for (const operation of operationsFor('catalog', 'manage')) if (!(await decideOn(s, i, ws, 'catalog', name, operation, ctx)).allow) { manage = false; break; }
    }
    if (manage) return { ws, name, mode: 'manage' };
    if (need === 'manage') return deny(s, i, op, name, ctx);
    if ((await decideOn(s, i, ws, 'catalog', name, 'read_metadata', ctx)).allow) return { ws, name, mode: 'metadata' };
    if ((await decideOn(s, i, ws, 'catalog', name, 'use_catalog', ctx)).allow) return { ws, name, mode: 'select' };
    return deny(s, i, op, name, ctx);
  }
  const readable = async (s: TenantSession, i: ResolvedIdentity, ws: string, dataset: string, ctx: Ctx, column?: string): Promise<boolean> => {
    // The table owner reads all (the same rule of the tag service and permissions).
    const target = await catalogPermissionTarget(s, ws, 'dataset', dataset);
    if (target && await ownsPermissionTargetAt(s, i, target)) return true;
    const d = await decideOn(s, i, ws, 'dataset', dataset, 'read', ctx);
    return d.allow && d.rowFilterDigest === null && (!column || d.allowedColumns.includes(column));
  };
  const lock = (s: TenantSession, ws: string, catalog: string) => s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`data-classification/${s.tenantId}/${ws}/${catalog}`]);
  const configOf = async (s: TenantSession, ws: string, catalog: string): Promise<ConfigRow | null> =>
    (await s.query<ConfigRow>('SELECT * FROM dados.data_classification_configs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, ws, catalog])).rows[0] ?? null;
  const configView = (catalog: string, c: ConfigRow | null, open: { started: Date | null; remaining: number } | null = null) => ({
    catalog, enabled: !!c, scope: c?.scope ?? 'all', schemas: c?.schemas ?? [], excludedSchemas: c?.excluded_schemas ?? [], revision: c?.revision ?? 0,
    updatedBy: c?.updated_by ?? null, updatedAt: iso(c?.updated_at), lastScanAt: iso(c?.last_scan_at), fullScanRequested: c?.full_scan_requested ?? false,
    scanInProgress: !!open, scanStartedAt: iso(open?.started), estimatedMinutes: open ? Math.min(600, Math.max(1, open.remaining)) : null,
  });
  /** Open catalog scan: front shows "in progress" with estimate (~1 min per table remaining; 15 min while list was not mounted). */
  async function openScan(s: TenantSession, ws: string, catalog: string) {
    const r = (await s.query<ScanRow>("SELECT * FROM dados.data_classification_scans WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND state IN('queued','running') ORDER BY created_at LIMIT 1", [s.tenantId, ws, catalog])).rows[0];
    if (!r) return null;
    return { started: r.started_at, remaining: r.state === 'queued' ? 15 : r.work.filter(w => w.state === 'todo' || w.state === 'pending').length };
  }
  const schemasOf = async (s: TenantSession, ws: string, catalog: string): Promise<string[]> =>
    (await s.query<{ schema_name: string }>("SELECT schema_name FROM dados.schemas WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name<>'information_schema' ORDER BY schema_name", [s.tenantId, ws, catalog])).rows.map(r => r.schema_name);

  async function queueScan(s: TenantSession, ws: string, catalog: string, kind: 'incremental' | 'full', by: { subjectId: string; subjectKind: 'human' | 'service' }, since: Date | null) {
    const open = (await s.query<ScanRow>("SELECT * FROM dados.data_classification_scans WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND state IN('queued','running') ORDER BY created_at LIMIT 1", [s.tenantId, ws, catalog])).rows[0];
    if (open) {
      // An open scan is enough; a full request promotes the incremental that has not yet begun.
      if (kind === 'full' && open.kind !== 'full' && open.state === 'queued') await s.query("UPDATE dados.data_classification_scans SET kind='full',since=NULL WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3", [s.tenantId, ws, open.scan_id]);
      return open.scan_id;
    }
    const id = 'scan-' + idOf(ws, catalog, String(now().getTime()), String(Math.random()));
    await s.query('INSERT INTO dados.data_classification_scans(tenant_id,workspace_id,scan_id,catalog_name,kind,state,requested_by,requested_by_kind,since,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [s.tenantId, ws, id, catalog, kind, 'queued', by.subjectId, by.subjectKind, kind === 'full' ? null : since, now()]);
    return id;
  }
  const scanView = (r: ScanRow, catalog = r.catalog_name) => ({ id: r.scan_id, catalog, kind: r.kind, state: r.state, startedAt: iso(r.started_at), finishedAt: iso(r.finished_at), tablesScanned: r.tables_scanned, errors: r.errors, errorMessages: r.error_messages.slice(0, 20) });

  // -------------------------------------------------------------------------------- configuration
  async function getConfig(s: TenantSession, i: ResolvedIdentity, catalog: string, ctx: Ctx) {
    const a = await access(s, i, catalog, 'view', ctx);
    if (a instanceof Denied) return a;
    return configView(a.name, await configOf(s, a.ws, a.name), await openScan(s, a.ws, a.name));
  }
  async function applyConfig(s: TenantSession, i: ResolvedIdentity, a: { ws: string; name: string }, body: { enabled: boolean; scope?: 'all' | 'selected'; schemas?: string[]; excludedSchemas?: string[] }, expected: number | null, ctx: Ctx) {
    await lock(s, a.ws, a.name);
    const current = await configOf(s, a.ws, a.name);
    if (expected !== null && (current?.revision ?? 0) !== expected) throw new Refusal(409, 'revision_conflict');
    if (!body.enabled) {
      if (current) {
        await s.query('DELETE FROM dados.data_classification_configs WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, a.ws, a.name]);
        await s.query('DELETE FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, a.ws, a.name]);
        await s.query("DELETE FROM dados.data_classification_auto_tagging WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3", [s.tenantId, a.ws, a.name]);
        await s.query("UPDATE dados.data_classification_scans SET state='failed',finished_at=$4,error_messages='[\"catalog_disabled\"]'::jsonb,work='[]'::jsonb WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND state IN('queued','running')", [s.tenantId, a.ws, a.name, now()]);
      }
      await audit(s, i, 'data_classification.disable', a.name, 'allowed', ctx, { hadConfig: !!current });
      return configView(a.name, null);
    }
    const scope = body.scope ?? 'all', known = new Set(await schemasOf(s, a.ws, a.name));
    const schemas = [...new Set(body.schemas ?? [])], excluded = [...new Set(body.excludedSchemas ?? [])];
    for (const name of [...schemas, ...excluded]) if (!schemaNamePattern.test(name) || !known.has(name)) throw invalid('schemas');
    if (scope === 'selected' && !schemas.length) throw invalid('schemas');
    if (scope === 'all' && schemas.length) throw invalid('schemas');
    if (scope === 'selected' && excluded.length) throw invalid('excludedSchemas');
    const revision = (current?.revision ?? 0) + 1, at = now();
    await s.query(`INSERT INTO dados.data_classification_configs(tenant_id,workspace_id,catalog_name,scope,schemas,excluded_schemas,revision,updated_by,updated_by_kind,updated_at,full_scan_requested,next_scan_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$10)
      ON CONFLICT(tenant_id,workspace_id,catalog_name) DO UPDATE SET scope=EXCLUDED.scope,schemas=EXCLUDED.schemas,excluded_schemas=EXCLUDED.excluded_schemas,revision=EXCLUDED.revision,updated_by=EXCLUDED.updated_by,updated_by_kind=EXCLUDED.updated_by_kind,updated_at=EXCLUDED.updated_at,
        full_scan_requested=dados.data_classification_configs.full_scan_requested OR NOT dados.data_classification_configs.scope=EXCLUDED.scope OR dados.data_classification_configs.schemas<>EXCLUDED.schemas`,
    [s.tenantId, a.ws, a.name, scope, schemas, excluded, revision, i.principal.subjectId, i.principal.subjectKind, at]);
    if (!current) await queueScan(s, a.ws, a.name, 'full', i.principal, null);
    await audit(s, i, current ? 'data_classification.update' : 'data_classification.enable', a.name, 'allowed', ctx, { scope, schemas: schemas.length, excluded: excluded.length, revision });
    return configView(a.name, await configOf(s, a.ws, a.name), await openScan(s, a.ws, a.name));
  }
  async function putConfig(s: TenantSession, i: ResolvedIdentity, catalog: string, body: { enabled: boolean; scope?: 'all' | 'selected'; schemas?: string[]; excludedSchemas?: string[] }, expected: number, key: string, ctx: Ctx) {
    assertIdempotencyKey(key);
    const a = await access(s, i, catalog, 'manage', ctx);
    if (a instanceof Denied) return a;
    const hash = digest({ catalog: a.name, body, expected }), op = 'data_classification.config';
    const previous = await beginIdempotent<ReturnType<typeof configView>>(s, i.principal.subjectId, op, key, hash);
    if (previous.replay) return previous.replay;
    const result = await applyConfig(s, i, a, body, expected, ctx);
    await finishIdempotent(s, i.principal.subjectId, op, key, hash, result);
    return result;
  }
  async function listCatalogs(s: TenantSession, i: ResolvedIdentity, ctx: Ctx) {
    const rows = (await s.query<{ catalog_name: string }>('SELECT catalog_name FROM dados.catalogs WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY catalog_name LIMIT 500', [s.tenantId, i.principal.workspaceId])).rows;
    const items = [];
    for (const row of rows) {
      const a = await access(s, i, row.catalog_name, 'manage', ctx);
      if (a instanceof Denied) continue;
      const c = await configOf(s, a.ws, a.name);
      items.push({ catalog: a.name, enabled: !!c, scope: c?.scope ?? 'all', canConfigure: true, schemas: await schemasOf(s, a.ws, a.name), selectedSchemas: c?.schemas ?? [], excludedSchemas: c?.excluded_schemas ?? [] });
    }
    return { items };
  }
  async function batchCatalogs(s: TenantSession, i: ResolvedIdentity, body: { catalogs: Array<{ catalog: string; enabled: boolean }> }, key: string, ctx: Ctx) {
    assertIdempotencyKey(key);
    const resolved = [];
    for (const item of body.catalogs) {
      const a = await access(s, i, item.catalog, 'manage', ctx);
      if (a instanceof Denied) return a;
      resolved.push({ a, enabled: item.enabled });
    }
    const hash = digest(body), op = 'data_classification.batch';
    const previous = await beginIdempotent<{ items: unknown[] }>(s, i.principal.subjectId, op, key, hash);
    if (previous.replay) return previous.replay;
    for (const { a, enabled } of resolved) {
      const current = await configOf(s, a.ws, a.name);
      if (enabled && current) continue;
      if (!enabled && !current) continue;
      await applyConfig(s, i, a, { enabled }, null, ctx);
    }
    const result = await listCatalogs(s, i, ctx);
    await finishIdempotent(s, i.principal.subjectId, op, key, hash, result);
    return result;
  }

  // ---------------------------------------------------------------- auto-tagging
  async function effectiveState(s: TenantSession, ws: string, classKey: string, catalog: string): Promise<'active' | 'inactive'> {
    const rows = (await s.query<{ catalog_name: string; state: 'active' | 'inactive' }>("SELECT catalog_name,state FROM dados.data_classification_auto_tagging WHERE tenant_id=$1 AND workspace_id=$2 AND class_key=$3 AND catalog_name IN('',$4)", [s.tenantId, ws, classKey, catalog])).rows;
    return rows.find(r => r.catalog_name === catalog)?.state ?? rows.find(r => r.catalog_name === '')?.state ?? 'inactive';
  }
  async function setAutoTagging(s: TenantSession, i: ResolvedIdentity, classKey: string, body: { catalog?: string | null; state: 'default' | 'active' | 'inactive' }, ctx: Ctx) {
    if (!classByKey.has(classKey)) return deny(s, i, 'data_classification.auto_tagging', classKey, ctx);
    const ws = i.principal.workspaceId;
    let catalog = '';
    if (body.catalog) {
      const a = await access(s, i, body.catalog, 'manage', ctx);
      if (a instanceof Denied) return a;
      catalog = a.name;
    } else {
      if (body.state === 'default') throw invalid('state');
      if (!await isMetastoreAdmin(s, i)) return deny(s, i, 'data_classification.auto_tagging', classKey, ctx);
    }
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`data-classification-tagging/${s.tenantId}/${ws}/${classKey}/${catalog}`]);
    if (body.state === 'default') await s.query('DELETE FROM dados.data_classification_auto_tagging WHERE tenant_id=$1 AND workspace_id=$2 AND class_key=$3 AND catalog_name=$4', [s.tenantId, ws, classKey, catalog]);
    else await s.query(`INSERT INTO dados.data_classification_auto_tagging(tenant_id,workspace_id,class_key,catalog_name,state,updated_by,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(tenant_id,workspace_id,class_key,catalog_name) DO UPDATE SET state=EXCLUDED.state,updated_by=EXCLUDED.updated_by,updated_at=EXCLUDED.updated_at`, [s.tenantId, ws, classKey, catalog, body.state, i.principal.subjectId, now()]);
    // Activate applies the tag to current detections (and the scan goes on applying new ones); disable to apply and maintain existing ones.
    const targets = catalog ? [catalog] : (await s.query<{ catalog_name: string }>('SELECT catalog_name FROM dados.data_classification_configs WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, ws])).rows.map(r => r.catalog_name);
    let applied = 0, failed = 0;
    for (const target of targets) {
      if (await effectiveState(s, ws, classKey, target) !== 'active') continue;
      const pending = (await s.query<DetectionRow>('SELECT * FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND class_key=$4 AND NOT excluded AND NOT tag_applied ORDER BY detection_id LIMIT 1000', [s.tenantId, ws, target, classKey])).rows;
      for (const d of pending) {
        await s.query('SAVEPOINT dc_activate');
        try { await applyTag(s, i, d, ctx); await s.query('RELEASE SAVEPOINT dc_activate'); await s.query('UPDATE dados.data_classification_detections SET tag_applied=true WHERE tenant_id=$1 AND workspace_id=$2 AND detection_id=$3', [s.tenantId, ws, d.detection_id]); applied++; }
        catch { await s.query('ROLLBACK TO SAVEPOINT dc_activate'); await s.query('RELEASE SAVEPOINT dc_activate'); failed++; }
      }
    }
    await audit(s, i, 'data_classification.auto_tagging', classKey, 'allowed', ctx, { catalog, state: body.state, applied, failed });
    return { classKey, catalog: catalog || null, state: body.state, effective: catalog ? await effectiveState(s, ws, classKey, catalog) : (body.state === 'active' ? 'active' as const : 'inactive' as const), applied, failed };
  }

  // ---------------------------------------------------------------- tags
  async function applyTag(s: TenantSession, i: ResolvedIdentity, d: DetectionRow, ctx: Ctx): Promise<void> {
    const id = `${d.dataset_id}#${d.column_name}`;
    const before = await tags.get(s, i, 'tags', 'column', id, { tags: [] }, ctx) as { tags: Array<{ key: string; value?: string }>; revision: number };
    const tag = d.tag_value === null ? { key: d.tag_key } : { key: d.tag_key, value: d.tag_value };
    if (before.tags.some(t => t.key === tag.key && (t.value ?? null) === (tag.value ?? null))) return;
    const next = [...before.tags.filter(t => t.key !== tag.key), tag];
    if (next.length > 50) throw invalid('tags');
    await tags.put(s, i, 'tags', 'column', id, { tags: next }, before.revision, 'dc-' + digest({ id, next }).slice(7, 47), ctx);
  }
  async function removeTag(s: TenantSession, i: ResolvedIdentity, d: DetectionRow, ctx: Ctx): Promise<void> {
    const id = `${d.dataset_id}#${d.column_name}`;
    const before = await tags.get(s, i, 'tags', 'column', id, { tags: [] }, ctx) as { tags: Array<{ key: string; value?: string }>; revision: number };
    const next = before.tags.filter(t => !(t.key === d.tag_key && (d.tag_value === null || t.value === d.tag_value)));
    if (next.length === before.tags.length) return;
    await tags.put(s, i, 'tags', 'column', id, { tags: next }, before.revision, 'dc-' + digest({ id, next }).slice(7, 47), ctx);
  }
  /** Detection review: tagged (apply the tag on time), excluded (remove and prevent) or none (undo). The line remains listed. */
  async function review(s: TenantSession, i: ResolvedIdentity, detectionId: string, status: 'tagged' | 'excluded' | null, ctx: Ctx) {
    const d = (await s.query<DetectionRow>('SELECT * FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND detection_id=$3', [s.tenantId, i.principal.workspaceId, detectionId])).rows[0];
    if (!d) return deny(s, i, 'data_classification.review', detectionId, ctx);
    const a = await access(s, i, d.catalog_name, 'manage', ctx);
    if (a instanceof Denied) return a;
    let applied = d.tag_applied;
    try {
      if (status === 'tagged') { await applyTag(s, i, d, ctx); applied = true; }
      else if (d.tag_applied && (status === 'excluded' || d.review_status === 'tagged')) { await removeTag(s, i, d, ctx); applied = false; }
    } catch (error) { if (error instanceof Refusal && error.status < 500) return deny(s, i, 'data_classification.review', detectionId, ctx); throw error; }
    await s.query('UPDATE dados.data_classification_detections SET excluded=$4,review_status=$5,tag_applied=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND detection_id=$3', [s.tenantId, a.ws, detectionId, status === 'excluded', status, applied]);
    await audit(s, i, 'data_classification.review', detectionId, 'allowed', ctx, { class: d.class_key, status, tagApplied: applied });
    return detectionView({ ...d, excluded: status === 'excluded', review_status: status, tag_applied: applied }, null);
  }
  const exclude = (s: TenantSession, i: ResolvedIdentity, detectionId: string, ctx: Ctx) => review(s, i, detectionId, 'excluded', ctx);
  const detectionView = (d: DetectionRow, samples: string[] | null) => ({ id: d.detection_id, catalog: d.catalog_name, schema: d.schema_name, table: d.table_name, column: d.column_name, confidence: Math.round(d.confidence * 100) / 100,
    firstDetectedAt: iso(d.first_detected_at)!, lastDetectedAt: iso(d.last_detected_at)!, excluded: d.excluded, reviewStatus: d.review_status, tagApplied: d.tag_applied, samples });

  // ---------------------------------------------------------------- Results
  async function visibleCatalogs(s: TenantSession, i: ResolvedIdentity, only: string | undefined, ctx: Ctx): Promise<Array<{ ws: string; name: string; mode: Mode; config: ConfigRow }> | Denied> {
    const out = [];
    if (only !== undefined) {
      const a = await access(s, i, only, 'view', ctx);
      if (a instanceof Denied) return a;
      const config = await configOf(s, a.ws, a.name);
      if (!config) return deny(s, i, 'data_classification.read', a.name, ctx);
      return [{ ...a, config }];
    }
    const rows = (await s.query<ConfigRow & { workspace_id: string }>('SELECT * FROM dados.data_classification_configs WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY catalog_name LIMIT 500', [s.tenantId, i.principal.workspaceId])).rows;
    for (const config of rows) {
      const a = await access(s, i, config.catalog_name, 'view', ctx);
      if (!(a instanceof Denied)) out.push({ ...a, config });
    }
    return out;
  }
  const classMeta = (classKey: string, classifiers: Map<string, ClassifierRow>) => {
    const info = classByKey.get(classKey);
    if (info) return { name: info.name, kind: 'builtin' as const, region: info.region, frameworks: info.frameworks };
    const c = classifiers.get(classKey.slice('custom:'.length));
    return { name: c ? (c.tag_value ? `${c.tag_key}: ${c.tag_value}` : c.tag_key) : classKey, kind: 'custom' as const, region: 'Custom', frameworks: [] as string[] };
  };
  const classifiersMap = async (s: TenantSession, ws: string) => new Map((await s.query<ClassifierRow>('SELECT * FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, ws])).rows.map(r => [r.classifier_id, r]));
  /** Filters reading detections of the table for those who only have USE CATALOG. */
  async function filterReadable(s: TenantSession, i: ResolvedIdentity, ws: string, mode: Mode, rows: DetectionRow[], ctx: Ctx): Promise<DetectionRow[]> {
    if (mode !== 'select') return rows;
    const cache = new Map<string, boolean>(), out = [];
    for (const row of rows) {
      if (!cache.has(row.dataset_id)) cache.set(row.dataset_id, await readable(s, i, ws, row.dataset_id, ctx));
      if (cache.get(row.dataset_id)) out.push(row);
    }
    return out;
  }
  async function unmasked(s: TenantSession, ws: string, detections: DetectionRow[], i: ResolvedIdentity, ctx: Ctx): Promise<Array<{ subjectId: string; subjectKind: 'human' | 'service'; unmasked: boolean; lastReadAt: string | null; reads: number }> | null> {
    if (!o.readers) return null;
    const since = new Date(now().getTime() - 7 * DAY), users = new Map<string, { subjectId: string; subjectKind: 'human' | 'service'; unmasked: boolean; lastReadAt: Date; reads: number }>();
    const byDataset = new Map<string, DetectionRow[]>();
    for (const d of detections) byDataset.set(d.dataset_id, [...(byDataset.get(d.dataset_id) ?? []), d]);
    for (const [dataset, columns] of byDataset) {
      const readers = await o.readers(s, ws, dataset, since);
      const schema = (await s.query<{ schema_def: { columns: Array<{ name: string; type: string; nullable: boolean }>; schemaVersion: string } }>('SELECT schema_def FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 ORDER BY version_no DESC LIMIT 1', [s.tenantId, ws, dataset])).rows[0]?.schema_def;
      for (const reader of readers) {
        let masked = new Set<string>(), known = false;
        if (schema) {
          const actor = await o.actor(s, { tenantId: s.tenantId, workspaceId: ws, subjectId: reader.subjectId, subjectKind: reader.subjectKind, groups: [], purpose: 'interactive', sessionExpiresAt: new Date(now().getTime() + 300_000).toISOString() });
          if (actor) {
            try { masked = new Set((await dataPolicyGuard({ policy: o.policy }, s, actor, dataset, schema as never, ws)).maskedColumns); known = true; } catch { known = false; }
          }
        }
        const open = known && columns.some(c => !masked.has(c.column_name));
        const key = reader.subjectKind + '/' + reader.subjectId, old = users.get(key);
        users.set(key, { subjectId: reader.subjectId, subjectKind: reader.subjectKind, unmasked: (old?.unmasked ?? false) || open, lastReadAt: old && old.lastReadAt > reader.lastReadAt ? old.lastReadAt : reader.lastReadAt, reads: (old?.reads ?? 0) + reader.reads });
      }
    }
    void i; void ctx;
    return [...users.values()].map(u => ({ ...u, lastReadAt: iso(u.lastReadAt) })).sort((a, b) => a.subjectId.localeCompare(b.subjectId));
  }
  async function results(s: TenantSession, i: ResolvedIdentity, q: { catalog?: string; framework?: string }, ctx: Ctx) {
    const catalogs = await visibleCatalogs(s, i, q.catalog, ctx);
    if (catalogs instanceof Denied) return catalogs;
    const ws = i.principal.workspaceId, classifiers = await classifiersMap(s, ws), rows = new Map<string, DetectionRow[]>();
    for (const c of catalogs) {
      const found = (await s.query<DetectionRow>('SELECT * FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND NOT excluded', [s.tenantId, c.ws, c.name])).rows;
      for (const d of await filterReadable(s, i, c.ws, c.mode, found, ctx)) rows.set(d.class_key, [...(rows.get(d.class_key) ?? []), d]);
    }
    const items = [];
    for (const [classKey, found] of rows) {
      const meta = classMeta(classKey, classifiers);
      if (q.framework && !meta.frameworks.includes(q.framework)) continue;
      let autoTagging: 'active' | 'inactive' | 'partially_active' = 'active';
      if (meta.kind === 'builtin') {
        const states = new Set<string>();
        for (const c of catalogs) states.add(await effectiveState(s, c.ws, classKey, c.name));
        autoTagging = states.size > 1 ? 'partially_active' : states.has('active') ? 'active' : 'inactive';
      }
      const manageable = catalogs.some(c => c.mode === 'manage');
      const access = manageable ? await unmasked(s, ws, found, i, ctx) : null;
      items.push({ classKey, name: meta.name, kind: meta.kind, region: meta.region, frameworks: meta.frameworks, detectedColumns: found.length, autoTagging, unmaskedUsers: access ? access.filter(u => u.unmasked).length : null });
    }
    items.sort((a, b) => b.detectedColumns - a.detectedColumns || a.classKey.localeCompare(b.classKey));
    const suspended = [...classifiers.values()].filter(c => c.state === 'suspended').map(c => ({ id: c.classifier_id, name: c.tag_value ? `${c.tag_key}: ${c.tag_value}` : c.tag_key, reason: c.suspended_reason ?? 'suspended' }));
    const last = catalogs.map(c => c.config.last_scan_at).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    const byDay = new Map<string, number>();
    let open = false;
    for (const c of catalogs) {
      if (await openScan(s, c.ws, c.name)) open = true;
      for (const r of (await s.query<{ day: string; n: string }>("SELECT to_char(finished_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,sum(tables_scanned)::text AS n FROM dados.data_classification_scans WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND state='succeeded' AND finished_at>=$4 GROUP BY 1", [s.tenantId, c.ws, c.name, new Date(now().getTime() - 30 * DAY)])).rows) byDay.set(r.day, (byDay.get(r.day) ?? 0) + Number(r.n));
    }
    return { items, suspended, lastScanAt: iso(last), enabledCatalogs: catalogs.length, tablesScanned: catalogs.reduce((n, c) => n + c.config.tables_scanned_total, 0),
      scanState: open ? 'in_progress' as const : last ? 'complete' as const : 'not_started' as const, tablesScannedByDay: [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => ({ day, count })) };
  }
  async function classDetail(s: TenantSession, i: ResolvedIdentity, classKey: string, q: { catalog?: string }, ctx: Ctx) {
    const catalogs = await visibleCatalogs(s, i, q.catalog, ctx);
    if (catalogs instanceof Denied) return catalogs;
    const ws = i.principal.workspaceId, classifiers = await classifiersMap(s, ws);
    if (!classByKey.has(classKey) && !(classKey.startsWith('custom:') && classifiers.has(classKey.slice(7)))) return deny(s, i, 'data_classification.read', classKey, ctx);
    const meta = classMeta(classKey, classifiers);
    let detections: DetectionRow[] = [];
    for (const c of catalogs) {
      const found = (await s.query<DetectionRow>('SELECT * FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND class_key=$4 ORDER BY catalog_name,schema_name,table_name,column_name LIMIT 1000', [s.tenantId, c.ws, c.name, classKey])).rows;
      detections = detections.concat(await filterReadable(s, i, c.ws, c.mode, found, ctx));
    }
    const readableCache = new Map<string, boolean>(), columns = [];
    for (const d of detections) {
      if (!readableCache.has(d.dataset_id + '#' + d.column_name)) readableCache.set(d.dataset_id + '#' + d.column_name, await readable(s, i, ws, d.dataset_id, ctx, d.column_name));
      columns.push(detectionView(d, readableCache.get(d.dataset_id + '#' + d.column_name) ? d.masked_samples.slice(0, 5) : null));
    }
    const live = detections.filter(d => !d.excluded);
    const byDay = new Map<string, number>();
    for (const d of live) { const day = d.first_detected_at.toISOString().slice(0, 10); byDay.set(day, (byDay.get(day) ?? 0) + 1); }
    const manageable = catalogs.some(c => c.mode === 'manage');
    const policies = manageable ? (await s.query<{ policy_id: string; name: string; securable_kind: string; securable_id: string }>(`SELECT policy_id,name,securable_kind,securable_id FROM dados.data_policies WHERE tenant_id=$1 AND workspace_id=$2 AND deleted_at IS NULL AND definition->>'type'='column_mask'
      AND ((securable_kind='catalog' AND securable_id=ANY($3::text[])) OR (securable_kind='schema' AND split_part(securable_id,'.',1)=ANY($3::text[])) OR (securable_kind='dataset' AND securable_id=ANY($4::text[])) OR securable_kind='metastore')
      AND (position($5 IN definition::text)>0 OR (securable_kind='dataset' AND definition->'columns' ?| $6::text[])) ORDER BY name LIMIT 200`, [s.tenantId, ws, catalogs.map(c => c.name), [...new Set(live.map(d => d.dataset_id))], classKey, [...new Set(live.map(d => d.column_name))]])).rows.map(r => ({ id: r.policy_id, name: r.name, securable: r.securable_kind + ':' + r.securable_id })) : [];
    let autoTagging: 'active' | 'inactive' | 'partially_active' = 'active';
    if (meta.kind === 'builtin') {
      const states = new Set<string>();
      for (const c of catalogs) states.add(await effectiveState(s, c.ws, classKey, c.name));
      autoTagging = states.size > 1 ? 'partially_active' : states.has('active') ? 'active' : 'inactive';
    }
    return { classKey, name: meta.name, kind: meta.kind, frameworks: meta.frameworks, autoTagging, columns,
      detectionsByDay: [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => ({ day, count })),
      userAccess: manageable ? await unmasked(s, ws, live, i, ctx) : null, policies };
  }
  async function listScans(s: TenantSession, i: ResolvedIdentity, q: { status?: string; catalog?: string }, ctx: Ctx) {
    const catalogs = await visibleCatalogs(s, i, q.catalog, ctx);
    if (catalogs instanceof Denied) return catalogs;
    const items = [];
    for (const c of catalogs) {
      const rows = (await s.query<ScanRow>('SELECT * FROM dados.data_classification_scans WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 ORDER BY created_at DESC LIMIT 50', [s.tenantId, c.ws, c.name])).rows;
      for (const r of rows) if (!q.status || (q.status === 'error' ? r.errors > 0 || r.state === 'failed' : r.state === q.status)) items.push(r);
    }
    items.sort((a, b) => b.scan_id.localeCompare(a.scan_id));
    return { items: items.slice(0, 200).map(r => scanView(r)) };
  }
  async function triggerScan(s: TenantSession, i: ResolvedIdentity, catalog: string | undefined, ctx: Ctx) {
    const targets: Array<{ ws: string; name: string }> = [];
    if (catalog !== undefined) {
      const a = await access(s, i, catalog, 'manage', ctx);
      if (a instanceof Denied) return a;
      if (!await configOf(s, a.ws, a.name)) return deny(s, i, 'data_classification.scan', a.name, ctx);
      targets.push(a);
    } else {
      const rows = (await s.query<{ catalog_name: string }>('SELECT catalog_name FROM dados.data_classification_configs WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY catalog_name', [s.tenantId, i.principal.workspaceId])).rows;
      for (const r of rows) { const a = await access(s, i, r.catalog_name, 'manage', ctx); if (!(a instanceof Denied)) targets.push(a); }
      if (!targets.length) return deny(s, i, 'data_classification.scan', 'all', ctx);
    }
    let last = '';
    for (const t of targets) {
      await lock(s, t.ws, t.name);
      await s.query('UPDATE dados.data_classification_configs SET full_scan_requested=true WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, t.ws, t.name]);
      last = await queueScan(s, t.ws, t.name, 'full', i.principal, null);
      await audit(s, i, 'data_classification.scan', t.name, 'allowed', ctx, { kind: 'full' });
    }
    const row = (await s.query<ScanRow>('SELECT * FROM dados.data_classification_scans WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3', [s.tenantId, targets[targets.length - 1]!.ws, last])).rows[0]!;
    return scanView(row);
  }

  // ----- Scan
  async function recordScanError(s: TenantSession, scan: ScanRow, message: string) {
    scan.errors++;
    if (scan.error_messages.length < 20) scan.error_messages.push(message.slice(0, 200));
  }
  async function persistDetections(s: TenantSession, ws: string, config: ConfigRow, item: WorkItem, columns: Array<{ name: string; type: string }>, rows: Record<string, Array<string | null>>, classifiers: ClassifierRow[], actor: ResolvedIdentity, ctx: Ctx, scan: ScanRow, maskedColumns: ReadonlySet<string> = new Set()) {
    const seen = new Set<string>(), at = now();
    const upsert = async (column: string, classKey: string, classifier: ClassifierRow | null, confidence: number, samples: string[]) => {
      const id = 'det-' + idOf(ws, item.datasetId, column, classKey), key = classifier ? classifier.tag_key : classKey, value = classifier ? classifier.tag_value : null;
      seen.add(id);
      await s.query(`INSERT INTO dados.data_classification_detections(tenant_id,workspace_id,detection_id,catalog_name,schema_name,table_name,dataset_id,column_name,class_key,classifier_id,confidence,first_detected_at,last_detected_at,masked_samples,tag_key,tag_value)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14,$15)
        ON CONFLICT(tenant_id,workspace_id,dataset_id,column_name,class_key) DO UPDATE SET confidence=EXCLUDED.confidence,last_detected_at=EXCLUDED.last_detected_at,masked_samples=EXCLUDED.masked_samples,schema_name=EXCLUDED.schema_name,table_name=EXCLUDED.table_name,catalog_name=EXCLUDED.catalog_name,tag_key=EXCLUDED.tag_key,tag_value=EXCLUDED.tag_value`,
      [s.tenantId, ws, id, config.catalog_name, item.schema, item.table, item.datasetId, column, classKey, classifier?.classifier_id ?? null, confidence, at, samples, key, value]);
      const d = (await s.query<DetectionRow>('SELECT * FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND detection_id=$3', [s.tenantId, ws, id])).rows[0]!;
      const auto = classifier ? true : await effectiveState(s, ws, classKey, config.catalog_name) === 'active';
      if ((auto || d.review_status === 'tagged') && !d.excluded && !d.tag_applied) {
        try {
          await s.query('SAVEPOINT dc_tag');
          await applyTag(s, actor, d, ctx);
          await s.query('RELEASE SAVEPOINT dc_tag');
          await s.query('UPDATE dados.data_classification_detections SET tag_applied=true WHERE tenant_id=$1 AND workspace_id=$2 AND detection_id=$3', [s.tenantId, ws, id]);
        } catch (error) {
          await s.query('ROLLBACK TO SAVEPOINT dc_tag'); await s.query('RELEASE SAVEPOINT dc_tag');
          await recordScanError(s, scan, `tag ${key} em ${item.table}.${column}: ${error instanceof Refusal ? error.code : 'erro'}`);
        }
      }
    };
    for (const column of columns) {
      // Column masked by policy for those who enabled: the values read are the mask, not the data; the previous detection stays as it is.
      if (maskedColumns.has(column.name)) continue;
      const values = rows[column.name];
      if (!values) continue;
      const clean = cleanSamples(values), masked = clean.slice(0, 5); // Sample values as in the reference: only return to those who read the column (readable).
      let hit = classifyColumn(column, values, { threshold, allowed });
      if (!hit && o.ai && isInconclusive(column, values)) {
        try {
          const guess = await o.ai({ column: column.name, type: column.type, shapes: [...new Set(clean.map(shapeOf))].slice(0, 5) });
          if (guess && allowed.has(guess)) hit = { classKey: guess, confidence: 0.5 };
        } catch { /* engine works without IA */ }
      }
      if (hit) await upsert(column.name, hit.classKey, null, hit.confidence, masked);
      for (const classifier of classifiers) {
        const confidence = matchColumn(classifier.rule, column.name, values, threshold);
        if (confidence !== null) await upsert(column.name, 'custom:' + classifier.classifier_id, classifier, confidence, masked);
      }
    }
    const keep = [...seen];
    await s.query("DELETE FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 AND NOT excluded AND NOT (detection_id=ANY($4::text[])) AND NOT (column_name=ANY($5::text[]))", [s.tenantId, ws, item.datasetId, keep, [...maskedColumns]]);
  }
  async function refreshClassifierStates(s: TenantSession, ws: string) {
    const defs = await governedTagDefinitions(s, ws);
    for (const c of (await s.query<ClassifierRow>('SELECT * FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, ws])).rows) {
      const reason = suspensionOf(c.tag_key, c.tag_value, defs, !!c.rule.governed, validRule(c.rule));
      if ((reason ?? null) !== c.suspended_reason) await s.query('UPDATE dados.data_classifiers SET state=$4,suspended_reason=$5,updated_at=$6 WHERE tenant_id=$1 AND workspace_id=$2 AND classifier_id=$3', [s.tenantId, ws, c.classifier_id, reason ? 'suspended' : 'active', reason ?? null, now()]);
    }
  }
  async function advance(s: TenantSession, scan: ScanRow, ws: string, ctx: Ctx) {
    const config = await configOf(s, ws, scan.catalog_name);
    const finish = async (state: 'succeeded' | 'failed') => {
      await s.query('UPDATE dados.data_classification_scans SET state=$4,finished_at=$5,tables_scanned=$6,errors=$7,error_messages=$8,work=$9 WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3',
        [s.tenantId, ws, scan.scan_id, state, now(), scan.work.filter(w => w.state === 'done').length, scan.errors, JSON.stringify(scan.error_messages), JSON.stringify(scan.work.map(w => ({ ...w })))]);
      if (config && state === 'succeeded') {
        const done = scan.work.filter(w => w.state === 'done').length;
        const inScope = Number((await s.query<{ n: string }>("SELECT count(*) AS n FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name<>'information_schema' AND (($4='selected' AND schema_name=ANY($5::text[])) OR ($4='all' AND NOT schema_name=ANY($6::text[])))", [s.tenantId, ws, scan.catalog_name, config.scope, config.schemas, config.excluded_schemas])).rows[0]!.n);
        const total = scan.kind === 'full' ? done : Math.min(inScope, config.tables_scanned_total + done);
        await s.query('UPDATE dados.data_classification_configs SET last_scan_at=$4,full_scan_requested=CASE WHEN $5 THEN false ELSE full_scan_requested END,next_scan_at=$6,tables_scanned_total=$7 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, ws, scan.catalog_name, scan.started_at ?? now(), scan.kind === 'full', new Date(now().getTime() + interval), total]);
      }
    };
    if (!config) { scan.error_messages = ['catalog_disabled']; scan.errors++; return finish('failed'); }
    if (scan.state === 'queued') {
      const tables = (await s.query<{ dataset_id: string; schema_name: string; table_name: string; committed_at: Date }>(`SELECT n.dataset_id,n.schema_name,n.table_name,d.committed_at FROM dados.table_names n
        JOIN LATERAL (SELECT committed_at FROM dados.datasets d WHERE d.tenant_id=n.tenant_id AND d.workspace_id=n.workspace_id AND d.dataset_id=n.dataset_id ORDER BY version_no DESC LIMIT 1) d ON true
        WHERE n.tenant_id=$1 AND n.workspace_id=$2 AND n.catalog_name=$3 AND n.schema_name<>'information_schema' ORDER BY n.schema_name,n.table_name LIMIT 5000`, [s.tenantId, ws, scan.catalog_name])).rows;
      const since = scan.kind === 'incremental' ? (scan.since ?? config.last_scan_at) : null;
      scan.work = tables.filter(t => config.scope === 'selected' ? config.schemas.includes(t.schema_name) : !config.excluded_schemas.includes(t.schema_name))
        .filter(t => !since || t.committed_at > since).map(t => ({ datasetId: t.dataset_id, schema: t.schema_name, table: t.table_name, state: 'todo' as const }));
      scan.state = 'running'; scan.started_at = now();
      await s.query("UPDATE dados.data_classification_scans SET state='running',started_at=$4,work=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3", [s.tenantId, ws, scan.scan_id, scan.started_at, JSON.stringify(scan.work)]);
    }
    const owner = await o.actor(s, { tenantId: s.tenantId, workspaceId: ws, subjectId: scan.requested_by, subjectKind: scan.requested_by_kind, groups: [], purpose: 'interactive', sessionExpiresAt: new Date(now().getTime() + 300_000).toISOString() });
    if (!owner || !o.sample) { scan.error_messages = [!owner ? 'actor_unavailable' : 'sample_reader_unavailable']; scan.errors++; return finish('failed'); }
    await refreshClassifierStates(s, ws);
    const classifiers = (await s.query<ClassifierRow>("SELECT * FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2 AND state='active'", [s.tenantId, ws])).rows.filter(c => validRule(c.rule));
    let budget = o.tablesPerTick ?? 20;
    // Vacancies for new readings. Without vacancy, the table continues 'all' and the turn just picks what is already in progress.
    let slots = (o.maxPendingSamples ?? 5) - scan.work.filter(w => w.state === 'pending').length;
    for (const item of scan.work) {
      if (item.state === 'done' || item.state === 'error' || budget <= 0 || (item.state === 'todo' && slots <= 0)) continue;
      budget--;
      const schema = (await s.query<{ schema_def: { columns: Array<{ name: string; type: string }> } }>('SELECT schema_def FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 ORDER BY version_no DESC LIMIT 1', [s.tenantId, ws, item.datasetId])).rows[0]?.schema_def;
      const columns = (schema?.columns ?? []).filter(c => !['binary', 'geometry'].includes(c.type));
      if (!columns.length) { item.state = 'done'; continue; }
      let result;
      try { result = await o.sample(s, owner, { datasetId: item.datasetId, catalog: scan.catalog_name, schema: item.schema, table: item.table, columns, ref: item.ref ?? null }, ctx); }
      catch (error) { result = error instanceof Refusal && error.status === 429 ? { status: 'busy' as const } : { status: 'failed' as const, message: error instanceof Refusal ? error.code : 'the read failed' }; }
      if (result.status === 'busy') {
        slots = 0;
        item.waitingSince ??= now().toISOString();
        // Half an hour without opening a spot: the scan ends and says the right reason, instead of staying open forever.
        if (now().getTime() - new Date(item.waitingSince).getTime() > 30 * 60_000) for (const left of scan.work.filter(w => w === item || w.state === 'todo')) { left.state = 'error'; await recordScanError(s, scan, `${left.table}: no compute capacity`); }
        continue;
      }
      if (result.status === 'pending') {
        if (item.state === 'todo') slots--;
        delete item.waitingSince;
        item.state = 'pending'; item.ref = result.ref; item.startedAt ??= now().toISOString();
        if (now().getTime() - new Date(item.startedAt).getTime() > 30 * 60_000) { item.state = 'error'; await recordScanError(s, scan, `${item.table}: the read timed out`); }
      } else if (result.status === 'ready') {
        await persistDetections(s, ws, config, item, columns, result.rows, classifiers, owner, ctx, scan, new Set(result.masked ?? []));
        item.state = 'done'; delete item.ref;
      } else { item.state = 'error'; await recordScanError(s, scan, `${item.table}: ${result.status === 'denied' ? 'no permission to read' : result.message}`); }
    }
    scan.tables_scanned = scan.work.filter(w => w.state === 'done').length;
    if (scan.work.every(w => w.state === 'done' || w.state === 'error')) return finish(scan.work.length && scan.work.every(w => w.state === 'error') ? 'failed' : 'succeeded');
    await s.query('UPDATE dados.data_classification_scans SET tables_scanned=$4,errors=$5,error_messages=$6,work=$7 WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3', [s.tenantId, ws, scan.scan_id, scan.tables_scanned, scan.errors, JSON.stringify(scan.error_messages), JSON.stringify(scan.work)]);
  }
  /** Scheduler step (a tenant): open the expired scans (~24 h) and advance the open ones. */
  async function tick(s: TenantSession, ctx: Ctx) {
    const due = (await s.query<ConfigRow & { workspace_id: string }>('SELECT * FROM dados.data_classification_configs WHERE tenant_id=$1 AND next_scan_at<=$2 LIMIT 50', [s.tenantId, now()])).rows;
    for (const c of due) {
      await lock(s, c.workspace_id, c.catalog_name);
      await queueScan(s, c.workspace_id, c.catalog_name, c.full_scan_requested ? 'full' : 'incremental', { subjectId: c.updated_by, subjectKind: c.updated_by_kind }, c.last_scan_at);
      await s.query('UPDATE dados.data_classification_configs SET next_scan_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, c.workspace_id, c.catalog_name, new Date(now().getTime() + interval)]);
    }
    const open = (await s.query<ScanRow & { workspace_id: string }>("SELECT * FROM dados.data_classification_scans WHERE tenant_id=$1 AND state IN('queued','running') ORDER BY created_at LIMIT 10", [s.tenantId])).rows;
    let advanced = 0;
    for (const scan of open) {
      await s.query('SAVEPOINT dc_scan');
      try { await advance(s, scan, scan.workspace_id, ctx); await s.query('RELEASE SAVEPOINT dc_scan'); advanced++; }
      catch (error) {
        await s.query('ROLLBACK TO SAVEPOINT dc_scan'); await s.query('RELEASE SAVEPOINT dc_scan');
        await s.query("UPDATE dados.data_classification_scans SET state='failed',finished_at=$4,errors=errors+1,error_messages=$5 WHERE tenant_id=$1 AND workspace_id=$2 AND scan_id=$3", [s.tenantId, scan.workspace_id, scan.scan_id, now(), JSON.stringify([`falha: ${error instanceof Refusal ? error.code : 'erro interno'}`])]);
      }
    }
    return { due: due.length, advanced };
  }

  /** "Run a full scan after creating": complete scanning of all enabled catalogs that the user manages. */
  async function fullScanAll(s: TenantSession, i: ResolvedIdentity, ctx: Ctx) {
    const rows = (await s.query<{ catalog_name: string }>('SELECT catalog_name FROM dados.data_classification_configs WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY catalog_name', [s.tenantId, i.principal.workspaceId])).rows;
    for (const r of rows) {
      const a = await access(s, i, r.catalog_name, 'manage', ctx);
      if (a instanceof Denied) continue;
      await s.query('UPDATE dados.data_classification_configs SET full_scan_requested=true WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3', [s.tenantId, a.ws, a.name]);
      await queueScan(s, a.ws, a.name, 'full', i.principal, null);
    }
  }

  // ---------------------------------------------------------------- Custom classifiers
  function suspensionOf(tagKey: string, tagValue: string | null, defs: Map<string, { definition: { allowedValues?: string[] | null } }>, wasGoverned: boolean, ruleOk: boolean): string | null {
    if (!ruleOk) return 'rule_generation_failed';
    const def = defs.get(tagKey);
    if (!def) return wasGoverned ? 'tag_deleted' : null;
    const allowed = def.definition.allowedValues;
    if (allowed && allowed.length) {
      if (tagValue === null) return 'tag_value_required';
      if (!allowed.includes(tagValue)) return 'tag_value_deleted';
    }
    return null;
  }
  type Who = Map<string, { name: string; email: string | null }>;
  async function whoIs(s: TenantSession, ws: string, ids: string[]): Promise<Who> {
    const out: Who = new Map();
    for (const id of new Set(ids)) { const email = await workspacePrincipalEmail(s, ws, id); out.set(id, { name: email ?? id, email }); }
    return out;
  }
  const classifierView = (c: ClassifierRow, detected: number, who: Who) => ({ id: c.classifier_id, tagKey: c.tag_key, tagValue: c.tag_value, description: c.description, columns: c.columns, summary: c.summary, previewColumns: c.preview, state: c.state, suspendedReason: c.suspended_reason, detectedColumns: detected, revision: c.revision,
    createdBy: c.created_by, createdByName: who.get(c.created_by)?.name ?? c.created_by, createdByEmail: who.get(c.created_by)?.email ?? null, createdAt: iso(c.created_at)!, updatedBy: c.updated_by, updatedByName: who.get(c.updated_by)?.name ?? c.updated_by, updatedByEmail: who.get(c.updated_by)?.email ?? null, updatedAt: iso(c.updated_at)! });
  type ClassifierBody = { tagKey: string; tagValue?: string; description?: string; columns?: ColumnRef[]; createTag?: boolean; runFullScan?: boolean };
  /** Single point of government tag validation: ASSIGN or MANAGE in tag (DAT-102 rule: MANAGE includes ASSIGN); system key only administrator. */
  async function authorizeTag(s: TenantSession, i: ResolvedIdentity, tagKey: string, ctx: Ctx): Promise<boolean> {
    if (await isMetastoreAdmin(s, i)) return true;
    const def = (await governedTagDefinitions(s, i.principal.workspaceId)).get(tagKey);
    return !!def && await canOnTag(s, i, o.policy, def, 'assign', ctx);
  }
  async function sampleColumns(s: TenantSession, i: ResolvedIdentity, columns: ColumnRef[], ctx: Ctx): Promise<{ ok: Array<{ name: string; values: string[] }> } | { pending: true } | Denied> {
    if (!columns.length) return { ok: [] };
    if (!o.sample) throw new Refusal(503, 'dependency_unavailable');
    const out: Array<{ name: string; values: string[] }> = [];
    let pending = false;
    for (const col of columns) {
      const a = await scopeOf(s, i, col.catalog);
      if (!a) return deny(s, i, 'data_classification.classifier_sample', col.catalog, ctx);
      const t = (await s.query<{ dataset_id: string }>('SELECT dataset_id FROM dados.table_names WHERE tenant_id=$1 AND workspace_id=$2 AND catalog_name=$3 AND schema_name=$4 AND table_name=$5', [s.tenantId, a.storageWorkspaceId, a.catalogName, col.schema, col.table])).rows[0];
      const schema = t ? (await s.query<{ schema_def: { columns: Array<{ name: string; type: string }> } }>('SELECT schema_def FROM dados.datasets WHERE tenant_id=$1 AND workspace_id=$2 AND dataset_id=$3 ORDER BY version_no DESC LIMIT 1', [s.tenantId, a.storageWorkspaceId, t.dataset_id])).rows[0]?.schema_def : null;
      const def = schema?.columns.find(c => c.name === col.column);
      if (!t || !def || !await readable(s, i, a.storageWorkspaceId, t.dataset_id, ctx, col.column)) return deny(s, i, 'data_classification.classifier_sample', `${col.catalog}.${col.schema}.${col.table}`, ctx);
      const r = await o.sample(s, i, { datasetId: t.dataset_id, catalog: a.catalogName, schema: col.schema, table: col.table, columns: [def], ref: null }, ctx);
      if (r.status === 'pending' || r.status === 'busy') { pending = true; continue; }
      if (r.status === 'denied') return deny(s, i, 'data_classification.classifier_sample', `${col.catalog}.${col.schema}.${col.table}`, ctx);
      if (r.status === 'failed') throw new Refusal(503, 'dependency_unavailable');
      out.push({ name: col.column, values: cleanSamples(r.rows[col.column] ?? []).slice(0, 200) });
    }
    return pending ? { pending: true } : { ok: out };
  }
  const checkBody = (b: ClassifierBody) => {
    if (!b.tagKey || b.tagKey.length > 256) throw invalid('tagKey');
    const columns = b.columns ?? [];
    if (!b.description?.trim() && !columns.length) throw invalid('description');
    if (columns.length > maxSampleColumns) throw invalid('columns');
  };
  async function previewClassifier(s: TenantSession, i: ResolvedIdentity, body: ClassifierBody, ctx: Ctx) {
    checkBody(body);
    if (!await authorizeTag(s, i, body.tagKey, ctx)) return deny(s, i, 'data_classification.classifier', body.tagKey, ctx);
    const sampled = await sampleColumns(s, i, body.columns ?? [], ctx);
    if (sampled instanceof Denied) return sampled;
    if ('pending' in sampled) return { pending: true, summary: 'Lendo as colunas de exemplo.', previewColumns: [], ruleValid: false };
    const g = generateRule(body.description?.trim() || null, sampled.ok, [body.tagValue ?? '', body.tagKey]);
    return { pending: false, summary: g.summary, previewColumns: g.preview, ruleValid: g.rule !== null };
  }
  async function writeClassifier(s: TenantSession, i: ResolvedIdentity, id: string | null, body: ClassifierBody, expected: number | null, key: string, ctx: Ctx) {
    assertIdempotencyKey(key);
    checkBody(body);
    const ws = i.principal.workspaceId;
    // Create the government tag on time by the DAT-102 service, with the same permission (CREATE in account); the reported value turns Allowed value.
    if (!id && body.createTag && !(await governedTagDefinitions(s, i.principal.workspaceId)).has(body.tagKey)) {
      if (!await canCreateTags(s, i, o.policy, ctx)) return deny(s, i, 'data_classification.classifier', body.tagKey, ctx);
      await createGovernedTagsService(o.policy).save(s, i, { key: body.tagKey, ...(body.tagValue ? { allowedValues: [body.tagValue] } : {}) }, null, 'dc-tag-' + digest(body.tagKey).slice(7, 40), ctx);
    }
    if (!await authorizeTag(s, i, body.tagKey, ctx)) return deny(s, i, 'data_classification.classifier', body.tagKey, ctx);
    await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`data-classifiers/${s.tenantId}/${ws}`]);
    const current = id ? (await s.query<ClassifierRow>('SELECT * FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2 AND classifier_id=$3', [s.tenantId, ws, id])).rows[0] : null;
    if (id && !current) return deny(s, i, 'data_classification.classifier', id, ctx);
    if (current && (body.tagKey !== current.tag_key || (body.tagValue ?? null) !== current.tag_value)) throw invalid('tagKey');
    if (current && expected !== current.revision) throw new Refusal(409, 'revision_conflict');
    const defs = await governedTagDefinitions(s, ws), governed = defs.has(body.tagKey);
    const hash = digest({ id, body, expected }), op = 'data_classification.classifier.' + (id ?? 'new');
    const previous = await beginIdempotent<ReturnType<typeof classifierView>>(s, i.principal.subjectId, op, key, hash);
    if (previous.replay) return previous.replay;
    if (!current && Number((await s.query<{ n: string }>('SELECT count(*) AS n FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2', [s.tenantId, ws])).rows[0]!.n) >= maxClassifiers) throw new Refusal(429, 'quota_exceeded');
    const sampled = await sampleColumns(s, i, body.columns ?? [], ctx);
    if (sampled instanceof Denied) return sampled;
    if ('pending' in sampled) return { pending: true as const };
    const g = generateRule(body.description?.trim() || null, sampled.ok, [body.tagValue ?? '', body.tagKey]);
    const rule = g.rule ? { ...g.rule, governed } : { v: 1, keywords: [], nameTokens: [], patterns: [], examples: [], governed };
    const reason = suspensionOf(body.tagKey, body.tagValue ?? null, defs, governed, g.rule !== null);
    const classifierId = id ?? 'clf-' + idOf(ws, body.tagKey, body.tagValue ?? '', String(now().getTime()), String(Math.random()));
    if (current) await s.query('UPDATE dados.data_classifiers SET description=$4,columns=$5,rule=$6,summary=$7,preview=$8,state=$9,suspended_reason=$10,revision=revision+1,updated_at=$11,updated_by=$12 WHERE tenant_id=$1 AND workspace_id=$2 AND classifier_id=$3',
      [s.tenantId, ws, classifierId, body.description?.trim() || null, JSON.stringify(body.columns ?? []), JSON.stringify(rule), g.summary, JSON.stringify(g.preview), reason ? 'suspended' : 'active', reason, now(), i.principal.subjectId]);
    else await s.query('INSERT INTO dados.data_classifiers(tenant_id,workspace_id,classifier_id,tag_key,tag_value,description,columns,rule,summary,preview,state,suspended_reason,created_by,created_at,updated_at,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$13)',
      [s.tenantId, ws, classifierId, body.tagKey, body.tagValue ?? null, body.description?.trim() || null, JSON.stringify(body.columns ?? []), JSON.stringify(rule), g.summary, JSON.stringify(g.preview), reason ? 'suspended' : 'active', reason, i.principal.subjectId, now()]);
    await audit(s, i, current ? 'data_classification.classifier.update' : 'data_classification.classifier.create', classifierId, 'allowed', ctx, { tagKey: body.tagKey, columns: (body.columns ?? []).length });
    if (body.runFullScan) await fullScanAll(s, i, ctx);
    const view = await getClassifierRow(s, ws, classifierId);
    await finishIdempotent(s, i.principal.subjectId, op, key, hash, view);
    return view;
  }
  const detectedCount = async (s: TenantSession, ws: string, id: string) => Number((await s.query<{ n: string }>("SELECT count(*) AS n FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND class_key=$3 AND NOT excluded", [s.tenantId, ws, 'custom:' + id])).rows[0]!.n);
  async function getClassifierRow(s: TenantSession, ws: string, id: string) {
    const c = (await s.query<ClassifierRow>('SELECT * FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2 AND classifier_id=$3', [s.tenantId, ws, id])).rows[0]!;
    return classifierView(c, await detectedCount(s, ws, id), await whoIs(s, ws, [c.created_by, c.updated_by]));
  }
  async function listClassifiers(s: TenantSession, i: ResolvedIdentity, q: { tag?: string }) {
    const ws = i.principal.workspaceId;
    await refreshClassifierStates(s, ws);
    const rows = (await s.query<ClassifierRow>("SELECT * FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2 AND ($3::text IS NULL OR position(lower($3) IN lower(tag_key||' '||coalesce(tag_value,'')))>0) ORDER BY tag_key,tag_value,classifier_id LIMIT 50", [s.tenantId, ws, q.tag ?? null])).rows;
    return { items: await Promise.all(rows.map(async r => classifierView(r, await detectedCount(s, ws, r.classifier_id), await whoIs(s, ws, [r.created_by, r.updated_by])))) };
  }
  async function getClassifier(s: TenantSession, i: ResolvedIdentity, id: string, ctx: Ctx) {
    const ws = i.principal.workspaceId;
    await refreshClassifierStates(s, ws);
    if (!(await s.query('SELECT 1 FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2 AND classifier_id=$3', [s.tenantId, ws, id])).rowCount) return deny(s, i, 'data_classification.classifier', id, ctx);
    return getClassifierRow(s, ws, id);
  }
  async function deleteClassifier(s: TenantSession, i: ResolvedIdentity, id: string, expected: number, key: string, ctx: Ctx) {
    assertIdempotencyKey(key);
    const ws = i.principal.workspaceId;
    const c = (await s.query<ClassifierRow>('SELECT * FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2 AND classifier_id=$3', [s.tenantId, ws, id])).rows[0];
    if (!c || !await authorizeTag(s, i, c.tag_key, ctx)) return deny(s, i, 'data_classification.classifier', id, ctx);
    if (c.revision !== expected) throw new Refusal(409, 'revision_conflict');
    const view = classifierView(c, await detectedCount(s, ws, id), await whoIs(s, ws, [c.created_by, c.updated_by]));
    // New detections stop and existing ones come out of the results; the tags already applied stay.
    await s.query("DELETE FROM dados.data_classification_detections WHERE tenant_id=$1 AND workspace_id=$2 AND class_key=$3", [s.tenantId, ws, 'custom:' + id]);
    await s.query('DELETE FROM dados.data_classifiers WHERE tenant_id=$1 AND workspace_id=$2 AND classifier_id=$3', [s.tenantId, ws, id]);
    await audit(s, i, 'data_classification.classifier.delete', id, 'allowed', ctx, { tagKey: c.tag_key });
    return view;
  }

  return { review, getConfig, putConfig, listCatalogs, batchCatalogs, setAutoTagging, exclude, results, classDetail, listScans, triggerScan, tick, effectiveState,
    previewClassifier, createClassifier: (s: TenantSession, i: ResolvedIdentity, b: ClassifierBody, key: string, ctx: Ctx) => writeClassifier(s, i, null, b, null, key, ctx),
    updateClassifier: (s: TenantSession, i: ResolvedIdentity, id: string, b: ClassifierBody, expected: number, key: string, ctx: Ctx) => writeClassifier(s, i, id, b, expected, key, ctx),
    listClassifiers, getClassifier, deleteClassifier, classes: classCatalog };
}
export type DataClassificationService = ReturnType<typeof createDataClassificationService>;
