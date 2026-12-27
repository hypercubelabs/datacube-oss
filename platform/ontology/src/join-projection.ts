import { randomUUID } from 'node:crypto';
import type { TypedValue } from '@datacube/contracts-ts';
import type { TenantSession } from '@datacube/db';
import { objectIdOf, relationIdOf } from './ids.ts';
import { loadHeads, loadType, propertiesOf, relationsOf } from './model.ts';
import type { RelationInfo, TypeRow } from './model.ts';
import type { Runtime } from './runtime.ts';
import { acceptsValue, keyOf } from './typed.ts';
import { sameOntologyShape } from './rich-columns.ts';
import { maxProjectedRows, ProjectionError } from './projection.ts';
import { KeySet } from './key-set.ts';
import { phaseTimer } from './timing.ts';
import type { OntologyTimingObserver } from './timing.ts';

const batchSize = 500;
type JoinRow = {id:string;source_id:string;target_id:string;props:Record<string,TypedValue>};

/** Rebuild from the current immutable join snapshot, in batches: the whole junction does not fit in the heap. Whoever calls undoes the transaction (or savepoint) if reading fails in half. */
export async function reconcileJoin(rt: Runtime, s: TenantSession, ws: string, source: TypeRow, relation: RelationInfo, onTiming?: OntologyTimingObserver): Promise<void> {
  const backing = relation.backing!;
  const timing = phaseTimer(onTiming, 'join.lock');
  try {
  await s.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`ontology-join\n${s.tenantId}\n${ws}\n${source.type_id}\n${relation.name}`]);
  timing.next('join.catalog');
  const dataset = await rt.catalog.datasetHeadDetail(s, ws, backing.dataset.id);
  if (!dataset) {
    timing.next('join.write');
    await s.query('DELETE FROM ontologia.relations WHERE tenant_id=$1 AND workspace_id=$2 AND source_type_id=$3 AND relation_type=$4 AND backing_dataset_id=$5',[s.tenantId,ws,source.type_id,relation.name,backing.dataset.id]);
    return;
  }
  timing.next('join.read_validate');
  if (!rt.reader) throw new ProjectionError('no_reader');
  const target = relation.targetType.id === source.type_id ? source : await loadType(s,ws,relation.targetType.id);
  if (!target) throw new ProjectionError('unknown_type');
  const sourceKey=propertiesOf(source).find(p=>p.name===source.definition.identifierProperty)!.column;
  const targetKey=propertiesOf(target).find(p=>p.name===target.definition.identifierProperty)!.column;
  const columns=dataset.schema.columns, positions=new Map(columns.map((column,i)=>[column.name,i]));
  const left=columns[positions.get(backing.sourceColumn) ?? -1], right=columns[positions.get(backing.targetColumn) ?? -1];
  if (!left || !right || left.type!==sourceKey.type || right.type!==targetKey.type || backing.properties.some(p=>{const c=columns[positions.get(p.name) ?? -1];return !c || !sameOntologyShape(c,p,true);})) throw new ProjectionError('schema_mismatch');
  const seen = new KeySet(), run=randomUUID(), now=rt.now();
  const write = async (rows: JoinRow[]): Promise<void> => {
  // The junction line still exists, but the tip has been removed: it preserves historical as onDelete.
  // Never create a new relationship to a tip in tombstone and never change the attributes of history.
  await s.query(`
    WITH desired AS (SELECT * FROM jsonb_to_recordset($4::jsonb) AS x(id text,source_id text,target_id text,props jsonb))
    UPDATE ontologia.relations r SET tombstone=true,last_seen_run=$5::uuid,
      revision=r.revision + CASE WHEN r.tombstone THEN 0 ELSE 1 END,
      updated_at=CASE WHEN r.tombstone THEN r.updated_at ELSE $6::timestamptz END
    FROM desired d,ontologia.objects so,ontologia.objects ta
    WHERE r.tenant_id=$1 AND r.workspace_id=$2 AND r.backing_dataset_id=$3 AND r.relation_id=d.id
      AND so.tenant_id=$1 AND so.workspace_id=$2 AND so.object_id=d.source_id
      AND ta.tenant_id=$1 AND ta.workspace_id=$2 AND ta.object_id=d.target_id
      AND (so.lifecycle='tombstone' OR (ta.lifecycle='tombstone' AND r.on_delete<>'unlink'))`,
    [s.tenantId,ws,backing.dataset.id,JSON.stringify(rows),run,now]);
  await s.query(`
    WITH desired AS (SELECT * FROM jsonb_to_recordset($6::jsonb) AS x(id text,source_id text,target_id text,props jsonb))
    INSERT INTO ontologia.relations (tenant_id,workspace_id,relation_id,relation_type,source_object_id,target_object_id,source_type_id,target_type_id,on_delete,single,last_seen_run,created_at,updated_at,backing_dataset_id,backing_properties,backing_snapshot)
    SELECT $1,$2,d.id,$4,d.source_id,d.target_id,$3,$5,$7,false,$8,$9,$9,$10,d.props,$11::jsonb FROM desired d
    JOIN ontologia.objects so ON so.tenant_id=$1 AND so.workspace_id=$2 AND so.object_id=d.source_id AND so.lifecycle <> 'tombstone'
    JOIN ontologia.objects ta ON ta.tenant_id=$1 AND ta.workspace_id=$2 AND ta.object_id=d.target_id AND ta.lifecycle <> 'tombstone'
    ON CONFLICT (tenant_id,workspace_id,relation_id) DO UPDATE SET
      tombstone=false,on_delete=EXCLUDED.on_delete,last_seen_run=EXCLUDED.last_seen_run,backing_dataset_id=EXCLUDED.backing_dataset_id,backing_properties=EXCLUDED.backing_properties,backing_snapshot=EXCLUDED.backing_snapshot,
      revision=ontologia.relations.revision + CASE WHEN ontologia.relations.tombstone OR ontologia.relations.on_delete IS DISTINCT FROM EXCLUDED.on_delete OR ontologia.relations.backing_properties IS DISTINCT FROM EXCLUDED.backing_properties OR ontologia.relations.backing_snapshot IS DISTINCT FROM EXCLUDED.backing_snapshot THEN 1 ELSE 0 END,
      updated_at=CASE WHEN ontologia.relations.tombstone OR ontologia.relations.on_delete IS DISTINCT FROM EXCLUDED.on_delete OR ontologia.relations.backing_properties IS DISTINCT FROM EXCLUDED.backing_properties OR ontologia.relations.backing_snapshot IS DISTINCT FROM EXCLUDED.backing_snapshot THEN EXCLUDED.updated_at ELSE ontologia.relations.updated_at END
    WHERE ontologia.relations.backing_dataset_id=EXCLUDED.backing_dataset_id`,[s.tenantId,ws,source.type_id,relation.name,target.type_id,JSON.stringify(rows),relation.onDelete,run,now,backing.dataset.id,JSON.stringify(dataset.snapshot)]);
  };
  let rows: JoinRow[] = [];
  let count=0;
  for await (const batch of rt.reader.read({tenantId:s.tenantId,workspaceId:ws,dataset:dataset.snapshot.resource,snapshot:dataset.snapshot,schema:dataset.schema})) for (const cells of batch) {
    if (++count>maxProjectedRows) throw new ProjectionError('too_large');
    if (cells.length!==columns.length) throw new ProjectionError('invalid_row');
    const a=cells[positions.get(backing.sourceColumn)!], b=cells[positions.get(backing.targetColumn)!];
    if (!acceptsValue(left,a) || !acceptsValue(right,b)) throw new ProjectionError('invalid_row');
    const akey=keyOf(a), bkey=keyOf(b);
    if (akey===null || bkey===null) throw new ProjectionError('invalid_row');
    const sourceId=objectIdOf(source.type_id,akey), targetId=objectIdOf(target.type_id,bkey), id=relationIdOf(relation.name,sourceId,targetId);
    if (!seen.add(id)) throw new ProjectionError('duplicate_key');
    const props:Record<string,TypedValue>={};
    for(const column of backing.properties){const cell=cells[positions.get(column.name)!];if(!acceptsValue(column,cell))throw new ProjectionError('invalid_row');props[column.name]=cell as TypedValue;}
    rows.push({id,source_id:sourceId,target_id:targetId,props});
    if (rows.length===batchSize) { await write(rows); rows=[]; }
  }
  timing.next('join.write');
  if (rows.length) await write(rows);
  await s.query('DELETE FROM ontologia.relations WHERE tenant_id=$1 AND workspace_id=$2 AND source_type_id=$3 AND relation_type=$4 AND backing_dataset_id=$5 AND (last_seen_run IS NULL OR last_seen_run<>$6::uuid)',[s.tenantId,ws,source.type_id,relation.name,backing.dataset.id,run]);
  } finally { timing.finish(); }
}
export async function reconcileJoins(rt:Runtime,s:TenantSession,ws:string,touched:Set<string>):Promise<void>{
  for(const head of await loadHeads(s,ws)) for(const relation of relationsOf(head)) if(relation.backing && (touched.has(head.type_id)||touched.has(relation.targetType.id))) await reconcileJoin(rt,s,ws,head,relation);
}
