import { Refusal, digest, assertValid, isValid } from '@datacube/contracts-ts';
import type { OntologyColumn, ResourceRef, TypedValue, ValueTypeConstraint } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { acceptsValue } from './typed.ts';
import { createHash } from 'node:crypto';
import { record } from '@datacube/audit';
import { beginIdempotent, finishIdempotent, Denied, hidden } from '@datacube/catalog';
import { publishPolicy } from '@datacube/policy';
import { propertyMediaReadable, searchVolume } from '@datacube/volumes';
import { assertOntologyColumn, sameOntologyShape } from './rich-columns.ts';
import type { ResolvedIdentity } from '@datacube/identity';
import type { ValueType, SharedProperty, ValueTypeRequest, SharedPropertyRequest } from '@datacube/contracts-ts';
import { authorize, policyRef } from './runtime.ts';
import type { Runtime, OntologyContext } from './runtime.ts';
import { listOptions, listPage } from './pagination.ts';
import type { ListOptions } from './pagination.ts';

export type PropertyDefinition = { ref: ResourceRef; definition: Record<string, unknown>; digest: string; createdBy: string; createdAt: Date };

/** Resolves only a pinned, same-tenant/workspace immutable definition. Null never distinguishes absent from another scope. */
export async function resolvePropertyDefinition(session: TenantSession, workspaceId: string, ref: ResourceRef): Promise<PropertyDefinition | null> {
  if (ref.tenantId !== session.tenantId || ref.workspaceId !== workspaceId || (ref.kind !== 'value-type' && ref.kind !== 'shared-property')) return null;
  const version = /^v([1-9][0-9]*)$/.exec(ref.version);
  if (!version) return null;
  const row = (await session.query<{ definition: Record<string, unknown>; definition_digest: string; created_by: string; created_at: Date }>(
    `SELECT definition, definition_digest, created_by, created_at FROM ontologia.rich_property_versions WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3 AND property_id=$4 AND version_no=$5`,
    [session.tenantId, workspaceId, ref.kind, ref.id, Number(version[1])])).rows[0];
  return row ? { ref, definition: row.definition, digest: row.definition_digest, createdBy: row.created_by, createdAt: row.created_at } : null;
}

export async function listPropertyDefinitions(session: TenantSession, workspaceId: string, kind: 'value-type' | 'shared-property'): Promise<PropertyDefinition[]> {
  const rows = (await session.query<{ property_id:string; version_no:number; definition:Record<string,unknown>; definition_digest:string; created_by:string; created_at:Date }>(`SELECT DISTINCT ON (property_id) property_id,version_no,definition,definition_digest,created_by,created_at FROM ontologia.rich_property_versions WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3 ORDER BY property_id,version_no DESC`, [session.tenantId, workspaceId, kind])).rows;
  return rows.map(row => ({ ref:{ tenantId:session.tenantId,workspaceId,kind,id:row.property_id,version:`v${row.version_no}` }, definition:row.definition,digest:row.definition_digest,createdBy:row.created_by,createdAt:row.created_at }));
}

/** Atomic immutable insert. The caller authorizes/audits; the PK is the CAS for version creation. */
export async function insertPropertyDefinition(session: TenantSession, workspaceId: string, kind: 'value-type' | 'shared-property', id: string, expectedVersion: number | null, definition: Record<string, unknown>, subjectId: string): Promise<PropertyDefinition> {
  await session.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`rich-property\n${session.tenantId}\n${workspaceId}\n${kind}\n${id}`]);
  const head = (await session.query<{ version_no:number }>('SELECT version_no FROM ontologia.rich_property_versions WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3 AND property_id=$4 ORDER BY version_no DESC LIMIT 1',[session.tenantId,workspaceId,kind,id])).rows[0];
  if ((expectedVersion === null && head) || (expectedVersion !== null && (!head || head.version_no !== expectedVersion))) throw new Refusal(409,'revision_conflict');
  const version = (head?.version_no ?? 0)+1, hash=digest(definition);
  const row=(await session.query<{created_at:Date }>('INSERT INTO ontologia.rich_property_versions(tenant_id,workspace_id,kind,property_id,version_no,definition,definition_digest,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING created_at',[session.tenantId,workspaceId,kind,id,version,JSON.stringify(definition),hash,subjectId]).catch((error: unknown) => { if ((error as {code?: string}).code === '23505') throw new Refusal(409, 'revision_conflict'); throw error; })).rows[0]!;
  return {ref:{tenantId:session.tenantId,workspaceId,kind,id,version:`v${version}`},definition,digest:hash,createdBy:subjectId,createdAt:row.created_at};
}

/** Constraint check shared by type-definition validation, projection and Actions. Values are validated before comparisons/casts. */
export function assertPropertyConstraints(value: unknown, column: OntologyColumn, constraints: ValueTypeConstraint): asserts value is TypedValue {
  if (!acceptsValue(column, value)) throw new Refusal(400, 'invalid_schema');
  const typed = value as TypedValue;
  // Empty list is valid and refuses all values, including null.
  if (constraints.allowedValues?.length===0) throw new Refusal(400, 'invalid_schema');
  if (typed.type === 'null') return;
  if (constraints.allowedValues !== undefined && !constraints.allowedValues.some(candidate => digest(candidate) === digest(typed))) throw new Refusal(400, 'invalid_schema');
  const text = typeof typed.value === 'string' ? typed.value : null;
  if (text !== null) {
    if (constraints.minLength !== undefined && text.length < constraints.minLength) throw new Refusal(400, 'invalid_schema');
    if (constraints.maxLength !== undefined && text.length > constraints.maxLength) throw new Refusal(400, 'invalid_schema');
    if (constraints.pattern !== undefined && (text.length > 4096 || !safePattern(constraints.pattern) || !(new RegExp(constraints.pattern).test(text)))) throw new Refusal(400, 'invalid_schema');
    if (constraints.minimum !== undefined && compareDecimal(text, constraints.minimum) < 0) throw new Refusal(400, 'invalid_schema');
    if (constraints.maximum !== undefined && compareDecimal(text, constraints.maximum) > 0) throw new Refusal(400, 'invalid_schema');
  }
  if (typed.type === 'array') { if (constraints.minItems !== undefined && typed.value.length < constraints.minItems) throw new Refusal(400, 'invalid_schema'); if (constraints.maxItems !== undefined && typed.value.length > constraints.maxItems) throw new Refusal(400, 'invalid_schema'); }
}


// Decimal comparison avoids IEEE-754 rounding. Input is already validated by the contract.
function compareDecimal(a: string, b: string): number {
  const parts = (s: string) => { const neg = s.startsWith('-'); const [whole, fraction = ''] = (neg ? s.slice(1) : s).split('.'); return { neg, whole: whole!, fraction }; };
  const x = parts(a), y = parts(b), scale = Math.max(x.fraction.length, y.fraction.length);
  const number = (v: typeof x) => BigInt((v.neg ? '-' : '') + v.whole + v.fraction.padEnd(scale, '0'));
  const left = number(x), right = number(y); return left < right ? -1 : left > right ? 1 : 0;
}
// Standards without grupos/alternativas/backrefs; a single repetition, anchored, avoids combinatorial backtracking.
function safePattern(pattern: string): boolean {
  if (/[()|{}]/.test(pattern) || /\\[1-9]/.test(pattern)) return false;
  const repetitions = (pattern.match(/[*+?]/g) ?? []).length;
  if (repetitions > 1 || (repetitions === 1 && !(pattern.startsWith('^') && pattern.endsWith('$')))) return false;
  try { new RegExp(pattern); return true; } catch { return false; }
}

type Kind = 'value-type' | 'shared-property';
type DefinitionRequest = ValueTypeRequest | SharedPropertyRequest;
type RegistryValue = ValueType | SharedProperty;
const invalid = (field: string) => new Refusal(400, 'invalid_schema', [{ field, reason: 'invalid' }]);
function validate(kind: Kind, request: unknown): DefinitionRequest {
  if (!isValid(kind === 'value-type' ? 'ValueTypeRequest' : 'SharedPropertyRequest', request)) throw invalid('body');
  const body = request as DefinitionRequest, c = body.constraints;
  assertOntologyColumn(body.column);
  if ((c.minimum !== undefined || c.maximum !== undefined) && !['integer', 'decimal'].includes(body.column.type)) throw invalid('constraints');
  if (c.minimum !== undefined && c.maximum !== undefined && compareDecimal(c.minimum, c.maximum) > 0) throw invalid('constraints');
  if (c.minLength !== undefined && c.maxLength !== undefined && c.minLength > c.maxLength || c.minItems !== undefined && c.maxItems !== undefined && c.minItems > c.maxItems) throw invalid('constraints');
  if ((c.minLength !== undefined || c.maxLength !== undefined) && body.column.type !== 'string') throw invalid('constraints');
  if ((c.minItems !== undefined || c.maxItems !== undefined) && body.column.type !== 'array') throw invalid('constraints');
  if (c.pattern !== undefined && (body.column.type !== 'string' || !safePattern(c.pattern))) throw invalid('constraints');
  if (c.allowedValues?.some(v => !acceptsValue(body.column, v))) throw invalid('constraints');
  return body;
}
async function view(session: TenantSession, workspaceId: string, row: PropertyDefinition): Promise<RegistryValue> {
  const first = await resolvePropertyDefinition(session, workspaceId, { ...row.ref, version: 'v1' });
  const revision = Number(row.ref.version.slice(1));
  return assertValid<RegistryValue>(row.ref.kind === 'value-type' ? 'ValueType' : 'SharedProperty', { ...row.definition, ref: row.ref, revision, createdAt: (first?.createdAt ?? row.createdAt).toISOString(), updatedAt: row.createdAt.toISOString() } as RegistryValue);
}
async function referencedMediaVisible(rt:Runtime,session:TenantSession,identity:ResolvedIdentity,body:Record<string,unknown>,context:OntologyContext):Promise<boolean>{
  const column=body.column as OntologyColumn;
  if(column.type==='media'||column.type==='attachment')for(const ref of column.allowedVolumeIds){
    if(ref.tenantId!==session.tenantId||ref.workspaceId!==identity.principal.workspaceId||ref.kind!=='volume'||!await searchVolume(session,identity,ref.id,context,{...rt.policy,now:rt.now}))return false;
  }
  for(const value of (body.constraints as ValueTypeConstraint).allowedValues||[])if(!await propertyMediaReadable(session,identity,value,context,{...rt.policy,now:rt.now}))return false;
  const ref=body.valueType as ResourceRef|undefined;
  if(ref&&(ref.tenantId!==session.tenantId||ref.workspaceId!==identity.principal.workspaceId||ref.kind!=='value-type'||await getRegistry(rt,session,identity,'value-type',ref.id,context,ref.version) instanceof Denied))return false;
  return true;
}
async function head(session: TenantSession, workspaceId: string, kind: Kind, id: string): Promise<PropertyDefinition | null> {
  const row = (await session.query<{version_no: number}>('SELECT version_no FROM ontologia.rich_property_versions WHERE tenant_id=$1 AND workspace_id=$2 AND kind=$3 AND property_id=$4 ORDER BY version_no DESC LIMIT 1', [session.tenantId, workspaceId, kind, id])).rows[0];
  return row ? resolvePropertyDefinition(session, workspaceId, { tenantId: session.tenantId, workspaceId, kind, id, version: `v${row.version_no}` }) : null;
}
export async function getRegistry(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, kind: Kind, id: string, context: OntologyContext, version?: string): Promise<RegistryValue | Denied> {
  const ws = identity.principal.workspaceId;
  const row = version ? await resolvePropertyDefinition(session, ws, {tenantId: session.tenantId, workspaceId: ws, kind, id, version}) : await head(session, ws, kind, id);
  if (!row) return hidden();
  const decision = await authorize(rt, session, identity, policyRef(session, ws, kind, id, row.ref.version), 'read', context);
  if(decision instanceof Denied)return decision;
  return await referencedMediaVisible(rt,session,identity,row.definition,context)?view(session,ws,row):hidden();
}
export async function listRegistry(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, kind: Kind, options: ListOptions, context: OntologyContext): Promise<{items: RegistryValue[]; nextCursor: string | null}> {
  listOptions(options);
  const ws = identity.principal.workspaceId, visible: Array<{row: PropertyDefinition; policy: string}> = [];
  for (const row of await listPropertyDefinitions(session, ws, kind)) {
    const decision = await authorize(rt, session, identity, policyRef(session, ws, kind, row.ref.id, row.ref.version), 'read', context);
    if (!(decision instanceof Denied)&&await referencedMediaVisible(rt,session,identity,row.definition,context)) visible.push({row, policy: decision.policyVersion});
  }
  const page = listPage(rt, session, identity, options, { u: `registry-${kind}`, p: digest(visible.map(v => v.policy)), m: digest(visible.map(v => v.row.ref)) });
  const items = await Promise.all(visible.slice(page.offset, page.offset + page.limit).map(v => view(session, ws, v.row)));
  return assertValid(kind === 'value-type' ? 'ValueTypePage' : 'SharedPropertyPage', {items, nextCursor: page.next(visible.length > page.offset + page.limit)});
}
export async function saveRegistry(rt: Runtime, session: TenantSession, identity: ResolvedIdentity, kind: Kind, request: unknown, expected: number | null, id: string | null, key: string, context: OntologyContext): Promise<RegistryValue | Denied> {
  const body = validate(kind, request), {principal} = identity, ws = principal.workspaceId;
  if (id !== null && (body.id !== id || !Number.isSafeInteger(expected) || expected! < 1)) throw invalid('if-match');
  const existing = id === null ? null : await head(session, ws, kind, id);
  if (id !== null && !existing) return hidden();
  const decision = await authorize(rt, session, identity, policyRef(session, ws, kind, body.id), id === null ? 'create' : 'write', context, id === null ? () => new Denied(403, 'forbidden') : hidden);
  if (decision instanceof Denied) return decision;
  const operation = `ontology.${kind}.${id === null ? 'create' : 'version'}`, hash = digest({ws, body, expected});
  const started = await beginIdempotent<RegistryValue>(session, principal.subjectId, operation, key, hash);
  if (started.replay) return await referencedMediaVisible(rt,session,identity,body as unknown as Record<string,unknown>,context)?started.replay:hidden();
  if (body.column.type === 'media' || body.column.type === 'attachment') for (const ref of body.column.allowedVolumeIds) {
    if (ref.tenantId !== session.tenantId || ref.workspaceId !== ws || ref.kind !== 'volume') return hidden();
    if (!(await searchVolume(session, identity, ref.id, context, {...rt.policy,now:rt.now}))) return hidden();
  }
  for (const value of body.constraints.allowedValues ?? []) if (!(await propertyMediaReadable(session, identity, value, context, {...rt.policy,now:rt.now}))) return hidden();
  if (kind === 'shared-property') {
    const ref = (body as SharedPropertyRequest).valueType;
    if (ref) {
      if (ref.kind !== 'value-type' || ref.tenantId !== session.tenantId || ref.workspaceId !== ws || !/^v[1-9][0-9]*$/.test(ref.version)) throw invalid('valueType');
      const allowed = await getRegistry(rt, session, identity, 'value-type', ref.id, context, ref.version);
      if (allowed instanceof Denied) return hidden();
      if (!sameOntologyShape(allowed.column, body.column)) throw invalid('column');
    }
  }
  const row = await insertPropertyDefinition(session, ws, kind, body.id, expected, body as unknown as Record<string, unknown>, principal.subjectId);
  if (expected === null) await publishPolicy(session, {actor: principal, requestId: context.requestId}, {policyId: `owner-rich-${createHash('sha256').update(`${ws}\n${kind}\n${body.id}`).digest('hex').slice(0, 40)}`, workspaceId: ws, subject: {kind: principal.subjectKind, id: principal.subjectId}, resource: {kind, id: body.id}, operations: ['read', 'write', 'grant']});
  await record(session, {principal, operation, resource: {kind, id: body.id, version: row.ref.version}, decision: 'allowed', policyVersion: decision.policyVersion, requestId: context.requestId, ...(context.traceId ? {traceId: context.traceId} : {}), payload: {definition: row.digest}});
  const result = await view(session, ws, row);
  await finishIdempotent(session, principal.subjectId, operation, key, hash, result);
  return result;
}

