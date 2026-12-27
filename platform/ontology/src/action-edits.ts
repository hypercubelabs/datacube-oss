// DAT-108: only port of creation/exclusion/edit by Actions. SQL of Ontology remains in the owner.
import { randomUUID } from 'node:crypto';
import { currentPolicyVersion } from '@datacube/policy';
import { assertWritebackSupports } from './writeback-queue.ts';
import { assertCurrentKey } from './key-change.ts';
import { record } from '@datacube/audit';
import { Denied, hidden } from '@datacube/catalog';
import { Refusal, digest } from '@datacube/contracts-ts';
import type { ActionEdit, ObjectRecord, ObjectRef, ObjectTypeRequest, TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { indexUpsert, indexRemoveMany } from '@datacube/search';
import { derive, nullValue } from './derive.ts';
import { objectIdOf, relationIdOf, revisionLabel, typeOfObjectId } from './ids.ts';
import { objectColumns, objectRefOf, relationsOf } from './model.ts';
import type { ObjectRow } from './model.ts';
import { getObject, writeOperational } from './objects.ts';
import { Binder, policySql, scopeSql, sourceRedactor, typeAccess } from './query.ts';
import { getRelation, linkObjects, unlinkObjects } from './relations.ts';
import { objectIndexEntry } from './search.ts';
import { acceptsValue, keyOf } from './typed.ts';
import {validatePropertyValue} from './property-values.ts';
import {lockTypeShape} from './shape-lock.ts';
import { actionWritable, editOff, requiredMissing } from './user-edits.ts';
import { actionsAllowed, capabilityOff, editsAllowed } from './type-metadata.ts';
import type { OntologyContext, Runtime } from './runtime.ts';

const invalid = () => new Refusal(400, 'invalid_schema', [{ field: 'rules', reason: 'invalid' }]);
const conflict = () => new Refusal(409, 'revision_conflict', [{ field: 'readSet', reason: 'conflict' }]);

/**
 * * Current reading and, when requested, write permission of columns And line. Also lock read-only objects.
 * `removed`: an already deleted object does not return properties; then it is worth reading the columns, to review the proposal that excluded it (DAT-362).
 */
export async function actionObject(rt: Runtime, s: TenantSession, who: ResolvedIdentity, id: string, columns: string[] | null, lock: boolean, ctx: OntologyContext, removed = false): Promise<ObjectRecord | Denied> {
  const typeId = typeOfObjectId(id);
  if (!typeId) return hidden();
  const read = await getObject(rt, s, who, id, ctx);
  if (read instanceof Denied) return hidden();
  const access = await typeAccess(rt, s, who, typeId, undefined, columns === null ? 'read' : 'write', ctx);
  if (access instanceof Denied) return hidden();
  if (columns?.some(name => !access.visible.some(p => p.name === name))) return hidden();
  if (columns && !(removed && read.state === 'tombstone' ? await columnsReadable(rt, s, who, typeId, columns, ctx) : columns.every(name => name in read.properties))) return hidden();
  const b = new Binder(s, who.principal.workspaceId, typeId);
  const objectId = b.bind(id);
  const rows = await s.query<{ type_id: string; type_version_no: number }>('SELECT o.type_id, o.type_version_no FROM ontologia.objects o WHERE ' + scopeSql({ includeTombstone: true, byId: true }) + ' AND o.object_id = ' + objectId + ' AND ' + policySql(b, access.rowFilter) + (lock ? ' FOR UPDATE OF o' : ''), b.values);
  if (!rows.rows[0]) return hidden();
  if (lock) await assertCurrentKey(s, who.principal.workspaceId, rows.rows[0], access.head);
  return lock ? getObject(rt, s, who, id, ctx) : read;
}

async function columnsReadable(rt: Runtime, s: TenantSession, who: ResolvedIdentity, typeId: string, columns: string[], ctx: OntologyContext): Promise<boolean> {
  const access = await typeAccess(rt, s, who, typeId, undefined, 'read', ctx);
  return !(access instanceof Denied) && columns.every(name => access.visible.some(p => p.name === name));
}

async function creation(rt: Runtime, s: TenantSession, who: ResolvedIdentity, edit: ActionEdit, ctx: OntologyContext): Promise<ObjectRow | Denied> {
  const r = await typeAccess(rt, s, who, edit.typeId, undefined, 'read', ctx);
  const w = await typeAccess(rt, s, who, edit.typeId, undefined, 'write', ctx);
  if (r instanceof Denied || w instanceof Denied) return hidden();
  const properties: Record<string, TypedValue> = {};
  for (const [name, value] of Object.entries(edit.properties)) {
    if (!r.visible.some(p => p.name === name) || !w.visible.some(p => p.name === name)) return hidden();
    const p = w.properties.get(name);
    if (!p || p.owner === 'derived' || !acceptsValue(p.column, value)) throw invalid();
    await validatePropertyValue(rt,s,who,w.row.definition.properties.find(spec=>spec.column.name===name)!,value,ctx);
  }
  // DAT-248 (ONT-09): object created by Action is born with value in all mandatory property.
  const empty = requiredMissing(w.row.definition, edit.properties); if (empty) throw empty;
  for (const p of w.properties.values()) {
    if (p.owner === 'derived') continue;
    const value = edit.properties[p.name] ?? nullValue;
    if (!acceptsValue(p.column, value)) throw invalid();
    await validatePropertyValue(rt,s,who,w.row.definition.properties.find(spec=>spec.column.name===p.name)!,value,ctx);
    properties[p.name] = value;
  }
  for (const p of w.properties.values()) if (p.owner === 'derived' && p.derivation) properties[p.name] = derive(p.derivation, properties);
  const key = keyOf(properties[w.row.definition.identifierProperty]);
  if (key === null || objectIdOf(edit.typeId, key) !== edit.objectId) throw invalid();
  // The candidate line passes both filters and ledger before any INSERT or criterion message.
  for (const access of [r, w]) {
    const b = new Binder(s, who.principal.workspaceId, edit.typeId);
    const props = b.bind(JSON.stringify(properties));
    const id = b.bind(edit.objectId);
    const ds = b.bind(w.row.source_dataset_id);
    const where = scopeSql() + ' AND ' + policySql(b, access.rowFilter);
    const q = await s.query('WITH o AS (SELECT $1::text tenant_id, $2::text workspace_id, $3::text type_id, ' + props + '::jsonb properties, ' + id + '::text object_id, ' + ds + "::text source_dataset_id, 'live'::text lifecycle) SELECT 1 FROM o WHERE " + where, b.values);
    if (!q.rowCount) return hidden();
  }
  const snapshot = w.row.source_snapshot;
  return { object_id: edit.objectId, type_id: edit.typeId, type_version_no: w.row.version_no, key_text: key, revision: 1, properties,
    source_digest: digest(properties), source_dataset_id: w.row.source_dataset_id, source_version_no: Number(snapshot.resource.version.slice(1)), source_snapshot_id: snapshot.snapshotId, source_snapshot_digest: snapshot.digest, lifecycle: 'live', last_seen_run: randomUUID() };
}

/**
 * * Only authorization: used again for each preview reading, without trying to recreate already applied
 * objects. `reads` (only when showing a proposal): the columns read from each object, checked here also when it has been deleted. Without it, deleted object is refused.
 */
export async function authorizeActionEdits(rt: Runtime, s: TenantSession, who: ResolvedIdentity, edits: ActionEdit[], ctx: OntologyContext, reads?: Record<string, string[]>): Promise<void | Denied> {
  for (const [id, names] of Object.entries(reads ?? {})) {
    const read = await getObject(rt, s, who, id, ctx);
    if (read instanceof Denied || !(read.state === 'tombstone' ? await columnsReadable(rt, s, who, typeOfObjectId(id)!, names, ctx) : names.every(name => name in read.properties))) return hidden();
  }
  const allTypes=[...new Set(edits.flatMap(edit=>[edit.typeId,...('targetId' in edit && edit.targetId ? [typeOfObjectId(edit.targetId)].filter((x):x is string=>x!==null) : [])]))].sort();
  for(const type of allTypes)await lockTypeShape(s,who.principal.workspaceId,type);
  const created = new Set<string>();
  for (const edit of edits) {
    if (edit.kind === 'createObject') {
      const candidate = await creation(rt, s, who, edit, ctx);
      if (candidate instanceof Denied) return candidate;
      created.add(edit.objectId);
      continue;
    }
    const type = await typeAccess(rt, s, who, edit.typeId, undefined, 'read', ctx);
    if (type instanceof Denied) return hidden();
    // Link (createLink/deleteLink) follows the linkObjects rule: written in the TIPO of origin (any property) and line that the writing
    // filter lets pass, without a specific column. Demanding key writing refused to write only operational properties (404).
    const names = edit.kind === 'deleteObject' ? [...type.properties.keys()] : edit.kind === 'modifyObject' ? Object.keys(edit.properties) : [];
    if (!created.has(edit.objectId)) {
      const read = await actionObject(rt, s, who, edit.objectId, names, false, ctx, !!reads);
      if (read instanceof Denied) return hidden();
    }
    if (edit.kind === 'modifyObject') {
      // DAT-248 (ONT-07, ONT-09): "Users can edit through actions" disconnected on property and empty value in mandatory property refuse with name.
      for (const n of names) { const off = editOff(type.row.definition, n); if (off) throw off; }
      const empty = requiredMissing(type.row.definition, edit.properties, names); if (empty) throw empty;
      // Operational or editable source (user edit that is worth over the table); never key, FK of link designed, media or derivative.
      if (names.some(n => !actionWritable(type.row.definition, n))) throw invalid();
      if (names.some(n => !acceptsValue(type.properties.get(n)!.column, edit.properties[n]))) throw invalid();
      for(const name of names)await validatePropertyValue(rt,s,who,type.row.definition.properties.find(spec=>spec.column.name===name)!,edit.properties[name]!,ctx);
    }
    if (edit.kind === 'deleteObject') {
      const links=await s.query<{relation_id:string;source_object_id:string;target_object_id:string}>('SELECT relation_id,source_object_id,target_object_id FROM ontologia.relations WHERE tenant_id=$1 AND workspace_id=$2 AND (source_object_id=$3 OR target_object_id=$3) AND NOT tombstone',[s.tenantId,who.principal.workspaceId,edit.objectId]);
      for(const link of links.rows){
        if(await getRelation(rt,s,who,link.relation_id,ctx) instanceof Denied)return hidden();
        for(const id of [link.source_object_id,link.target_object_id]){
          const type=await typeAccess(rt,s,who,typeOfObjectId(id)!,undefined,'read',ctx);
          if(type instanceof Denied)return hidden();
          if(await actionObject(rt,s,who,id,[type.row.definition.identifierProperty],false,ctx) instanceof Denied)return hidden();
        }
      }
    }
    if (edit.kind === 'createLink' || edit.kind === 'deleteLink') {
      if (!edit.targetId || !edit.relation) throw invalid();
      const targetType = typeOfObjectId(edit.targetId);
      if (!targetType) return hidden();
      const target = await typeAccess(rt, s, who, targetType, undefined, 'read', ctx);
      if (target instanceof Denied) return hidden();
      // The target only needs to be read, as in linkObjects/unlinkObjects: the connection is saved from the source side.
      const read = await actionObject(rt, s, who, edit.targetId, null, false, ctx);
      if (read instanceof Denied) return hidden();
      const relation = relationsOf(type.row).find(r => r.name === edit.relation && r.targetType.id === targetType);
      if (!relation || (relation.projected && !edit.implicit)) throw invalid();
    }
  }
  for(const edit of edits)if(edit.kind!=='modifyObject')await assertWritebackSupports(s,who.principal.workspaceId,[edit.typeId,...('targetId' in edit && edit.targetId ? [typeOfObjectId(edit.targetId)].filter((x):x is string=>x!==null) : [])]);
}

export interface ActionEditsReceipt { refs: ObjectRef[]; eventIds: string[] }

/** Every failure undoes the set. simulate applies to savepoint and undoes it, to prove constraints without persisting effects. */
// Capabilities tab keys, in the proposal (simulation) and in the application: "User edits" disabled bar change object of type (property,
// creation, deletion, link that exits from it); "Actions" disconnected bar also be bond target. Link removed as a result of exclusion does not count.
async function assertCapabilities(rt: Runtime, s: TenantSession, who: ResolvedIdentity, edits: ActionEdit[], ctx: OntologyContext): Promise<void> {
  const types = new Map<string, ObjectTypeRequest>();
  const definition = async (typeId: string): Promise<ObjectTypeRequest> => {
    let found = types.get(typeId);
    if (!found) {
      const access = await typeAccess(rt, s, who, typeId, undefined, 'read', ctx);
      if (access instanceof Denied) throw hidden().refusal;
      found = access.row.definition; types.set(typeId, found);
    }
    return found;
  };
  for (const edit of edits) {
    if (edit.implicit) continue;
    const source = await definition(edit.typeId);
    if (!editsAllowed(source)) throw capabilityOff(source.displayName ?? source.typeId, actionsAllowed(source) ? 'edits' : 'actions');
    const targetType = (edit.kind === 'createLink' || edit.kind === 'deleteLink') && edit.targetId ? typeOfObjectId(edit.targetId) : null;
    if (!targetType) continue;
    const target = await definition(targetType);
    if (!actionsAllowed(target)) throw capabilityOff(target.displayName ?? target.typeId, 'actions');
  }
}
export async function applyActionEdits(rt: Runtime, s: TenantSession, who: ResolvedIdentity, edits: ActionEdit[], simulate: boolean, ctx: OntologyContext): Promise<ActionEditsReceipt | Denied> {
  const allowed = await authorizeActionEdits(rt, s, who, edits, ctx);
  if (allowed instanceof Denied) return allowed;
  await assertCapabilities(rt, s, who, edits, ctx);
  await s.query('SELECT type_id FROM ontologia.writeback_targets WHERE tenant_id=$1 AND workspace_id=$2 AND type_id=ANY($3::text[]) ORDER BY type_id FOR UPDATE',[s.tenantId,who.principal.workspaceId,[...new Set(edits.map(e=>e.typeId))]]);
  const refs = new Map<string, ObjectRef>();
  const eventIds: string[] = [];
  const writtenLinks=new Map<string,{source:string;target:string;revision:number}>();
  await s.query('SAVEPOINT action_edits');
  try {
    for (const [editIndex,edit] of edits.entries()) {
      let object: ObjectRef;
      if (edit.kind === 'createObject') {
        const candidate = await creation(rt, s, who, edit, ctx);
        if (candidate instanceof Denied) throw candidate.refusal;
        await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [s.tenantId + '/' + who.principal.workspaceId + '/' + edit.objectId]);
        const exists = await s.query('SELECT 1 FROM ontologia.objects WHERE tenant_id=$1 AND workspace_id=$2 AND object_id=$3', [s.tenantId, who.principal.workspaceId, edit.objectId]);
        if (exists.rowCount) {
          const current=await actionObject(rt,s,who,edit.objectId,Object.keys(edit.properties),false,ctx);
          if(current instanceof Denied)throw hidden().refusal;
          throw conflict();
        }
        await s.query("INSERT INTO ontologia.objects (tenant_id,workspace_id,object_id,type_id,type_version_no,key_text,revision,properties,source_digest,source_dataset_id,source_version_no,source_snapshot_id,source_snapshot_digest,lifecycle,last_seen_run,action_origin,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11,$12,'live',$13,'created',$14,$14)", [s.tenantId,who.principal.workspaceId,candidate.object_id,candidate.type_id,candidate.type_version_no,candidate.key_text,JSON.stringify(candidate.properties),candidate.source_digest,candidate.source_dataset_id,candidate.source_version_no,candidate.source_snapshot_id,candidate.source_snapshot_digest,candidate.last_seen_run,rt.now()]);
        const access = await typeAccess(rt, s, who, edit.typeId, undefined, 'read', ctx);
        if (access instanceof Denied) throw access.refusal;
        await indexUpsert(s, objectIndexEntry({workspaceId:who.principal.workspaceId,typeId:edit.typeId,definition:access.row.definition,objectId:edit.objectId,key:candidate.key_text,revision:1,properties:candidate.properties}));
        object = objectRefOf(s, who.principal.workspaceId, candidate, await sourceRedactor(rt,s,who,[candidate.source_dataset_id]));
      } else if (edit.kind === 'modifyObject') {
        const read = await getObject(rt,s,who,edit.objectId,ctx);
        if (read instanceof Denied) throw read.refusal;
        const written = await writeOperational(rt,s,who,edit.objectId,edit.properties,read.object.revision,ctx,{userEdits:true});
        if (written instanceof Denied) throw written.refusal;
        object = written.object;
        if (written.eventId) eventIds.push(written.eventId);
      } else if (edit.kind === 'deleteObject') {
        const access=await typeAccess(rt,s,who,edit.typeId,undefined,'read',ctx);
        if(access instanceof Denied)throw hidden().refusal;
        const locked=await actionObject(rt,s,who,edit.objectId,[...access.properties.keys()],true,ctx);
        if(locked instanceof Denied)throw hidden().refusal;
        const links = await s.query<{relation_id:string;source_object_id:string;target_object_id:string;on_delete:string;revision:number}>('SELECT relation_id,source_object_id,target_object_id,on_delete,revision FROM ontologia.relations WHERE tenant_id=$1 AND workspace_id=$2 AND (source_object_id=$3 OR target_object_id=$3) AND NOT tombstone FOR UPDATE', [s.tenantId,who.principal.workspaceId,edit.objectId]);
        const expected=new Map(edits.filter(e=>e.implicit&&e.kind==='deleteLink'&&(e.objectId===edit.objectId||e.targetId===edit.objectId)).map(e=>[relationIdOf(e.relation!,e.objectId,e.targetId!),{source:e.objectId,target:e.targetId!,revision:e.relationRevision}]));
        // Consumes only changes made by the prefix of this Action; external divergence remains conflict.
        for(const earlier of edits.slice(0,editIndex)){
          if(earlier.kind==='deleteLink'&&!earlier.implicit)expected.delete(relationIdOf(earlier.relation!,earlier.objectId,earlier.targetId!));
          if(earlier.kind==='deleteObject')for(const [id,link]of expected)if(link.source===earlier.objectId||link.target===earlier.objectId)expected.delete(id);
        }
        // writtenLinks contains only still living re-creations after the prefix, therefore prevails over previous removals.
        for(const [id,link]of writtenLinks)if(link.source===edit.objectId||link.target===edit.objectId)expected.set(id,link);
        if(expected.size!==links.rows.length || links.rows.some(link=>expected.get(link.relation_id)?.revision!==link.revision))throw conflict();
        // Check all tips before any change (includes links removed implicitly).
        for (const link of links.rows) {
          for (const id of [link.source_object_id,link.target_object_id]) {
            const t = await typeAccess(rt,s,who,typeOfObjectId(id)!,undefined,'read',ctx);
            if (t instanceof Denied) throw hidden().refusal;
            const a = await actionObject(rt,s,who,id,[t.row.definition.identifierProperty],true,ctx);
            if (a instanceof Denied) throw hidden().refusal;
          }
          if (link.target_object_id === edit.objectId && link.source_object_id !== edit.objectId && link.on_delete === 'restrict') throw conflict();
        }
        for (const link of links.rows) {
          if (link.target_object_id === edit.objectId && link.on_delete === 'unlink') await s.query('DELETE FROM ontologia.relations WHERE tenant_id=$1 AND workspace_id=$2 AND relation_id=$3',[s.tenantId,who.principal.workspaceId,link.relation_id]);
          else await s.query('UPDATE ontologia.relations SET tombstone=true,revision=revision+1,updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND relation_id=$3',[s.tenantId,who.principal.workspaceId,link.relation_id,rt.now()]);
          await record(s,{principal:who.principal,operation:'ontology.relation.delete',resource:{kind:'relation',id:link.relation_id},decision:'allowed',policyVersion:await currentPolicyVersion(s,who.principal.workspaceId,rt.policy.versionKey),requestId:ctx.requestId,payload:{cause:'action'}});
        }
        for(const [id,link]of writtenLinks)if(link.source===edit.objectId||link.target===edit.objectId)writtenLinks.delete(id);
        const row = (await s.query<ObjectRow>('UPDATE ontologia.objects o SET lifecycle=\'tombstone\', action_origin=\'deleted\', revision=revision+1,updated_at=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND object_id=$3 RETURNING '+objectColumns,[s.tenantId,who.principal.workspaceId,edit.objectId,rt.now()])).rows[0]!;
        object=objectRefOf(s,who.principal.workspaceId,row,await sourceRedactor(rt,s,who,[row.source_dataset_id]));
        await indexRemoveMany(s,{workspaceId:who.principal.workspaceId,kind:'object',ids:[edit.objectId]});
      } else {
        const request={source:edit.objectId,target:edit.targetId!,relation:edit.relation!};
        const result=edit.implicit?{removed:false}:edit.kind==='createLink'?await linkObjects(rt,s,who,request,ctx):await unlinkObjects(rt,s,who,request,ctx);
        if(result instanceof Denied)throw result.refusal;
        const id=relationIdOf(edit.relation!,edit.objectId,edit.targetId!);
        if(edit.kind==='createLink' && 'revision' in result)writtenLinks.set(id,{source:edit.objectId,target:edit.targetId!,revision:result.revision});
        if(edit.kind==='deleteLink'&&!edit.implicit)writtenLinks.delete(id);
        const read=await getObject(rt,s,who,edit.objectId,ctx);
        if(read instanceof Denied)throw read.refusal;
        object=read.object;
      }
      refs.set(object.objectId,object);
      const event=await s.query<{event_id:string}>("INSERT INTO fundacao.outbox (tenant_id,workspace_id,aggregate_id,aggregate_version,event_type,causation_id,correlation_id,payload) VALUES ($1,$2,$3,$4,'ontology.action_edit',$5,$5,$6) RETURNING event_id",[s.tenantId,who.principal.workspaceId,edit.objectId,object.revision,ctx.requestId,JSON.stringify({kind:edit.kind,rule:edit.rule,entry:edit.entry})]);
      eventIds.push(event.rows[0]!.event_id);
      const access=await typeAccess(rt,s,who,edit.typeId,undefined,'write',ctx);
      if(access instanceof Denied)throw access.refusal;
      for(const step of edit.steps??[{kind:edit.kind,entry:edit.entry,rule:edit.rule}])await record(s,{principal:who.principal,operation:'ontology.action.'+step.kind,resource:{kind:'object',id:edit.objectId,version:revisionLabel(object.revision)},decision:'allowed',policyVersion:access.decision.policyVersion,requestId:ctx.requestId,payload:{entry:step.entry,rule:step.rule,editDigest:digest(edit)}});
    }
    if(simulate)await s.query('ROLLBACK TO SAVEPOINT action_edits');
    await s.query('RELEASE SAVEPOINT action_edits');
    return {refs:[...refs.values()],eventIds};
  } catch(error) {
    await s.query('ROLLBACK TO SAVEPOINT action_edits');
    await s.query('RELEASE SAVEPOINT action_edits');
    if(error instanceof Refusal)return new Denied(error.status,error.code,error.details,error.extras);
    throw error;
  }
}
