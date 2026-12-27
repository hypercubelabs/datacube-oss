import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Refusal, digest, isValid } from '@datacube/contracts-ts';
import { beginIdempotent, finishIdempotent } from '@datacube/catalog';
import { record, NO_POLICY } from '@datacube/audit';
import type { Database, TenantSession } from '@datacube/db';
import type { ResolvedIdentity } from '@datacube/identity';
import { regionCatalog, regionDirectory, freeBytes, space, downloadArchive, extractRegion, inspectRegion, MapFileError } from './map-region-files.ts';

type Document = { name: string; source: string | null; bytes: number; sha256: string | null; bounds?: number[]; minZoom?: number; maxZoom?: number };
type Row = { region_id: string; created_by: string; revision: number; document: Document; state: string; received_bytes: string; total_bytes: string; error: string | null };
type Scope = { tenant: string; workspace: string; subject: string };
const invalid = () => new Refusal(400, 'invalid_schema');
const scope = (s: TenantSession, i: ResolvedIdentity): Scope => ({ tenant: s.tenantId, workspace: i.principal.workspaceId, subject: i.principal.subjectId });
const output = (r: Row) => ({ id: r.region_id, revision: r.revision, ...r.document, bounds: r.document.bounds ?? null, minZoom: r.document.minZoom ?? null, maxZoom: r.document.maxZoom ?? null, state: r.state, receivedBytes: Number(r.received_bytes), totalBytes: Number(r.total_bytes), error: r.error, url: r.state === 'installed' ? `/v1/map-regions/${r.region_id}/tiles` : null });
async function admin(s: TenantSession, c: Scope) {
  if (s.subject !== c.subject) throw new Refusal(404, 'not_found');
  const r = await s.query("SELECT 1 FROM fundacao.memberships WHERE tenant_id=$1 AND workspace_id=$2 AND subject_id=$3 AND subject_kind='human' AND state='active' AND 'admin'=ANY(groups)", [s.tenantId, c.workspace, c.subject]);
  if (!r.rows.length) throw new Refusal(404, 'not_found');
}
const load = async (s: TenantSession, c: Scope, id: string, lock = false) => (await s.query<Row>(`SELECT * FROM aplicacoes.map_regions WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=$3 ${lock ? 'FOR UPDATE' : ''}`, [s.tenantId, c.workspace, id])).rows[0];
async function audit(s: TenantSession, i: ResolvedIdentity, id: string, operation: string, requestId: string) {
  await record(s, { principal: i.principal, operation: `map.region.${operation}`, resource: { kind: 'map-region', id }, decision: 'allowed', policyVersion: NO_POLICY, requestId, payload: {} });
}
export function createMapRegions(db: Database, root: string) {
  const running = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  const tag = (c: Scope, id: string) => JSON.stringify([c.tenant, c.workspace, id]);
  const directory = (c: Scope) => regionDirectory(root, c.tenant, c.workspace);
  const file = (c: Scope, id: string, suffix = '.part') => path.join(directory(c), id + suffix);
  const tx = <T>(c: Scope, fn: (s: TenantSession) => Promise<T>) => db.withTenant(c.tenant, fn, { subject: c.subject });
  async function cleanup(c: Scope, id: string) { for (const suffix of ['.part', '.zip', '.pmtiles']) await fs.rm(file(c, id, suffix), { force: true }); }
  async function work(c: Scope, id: string, signal: AbortSignal) {
    try {
      const row = await tx(c, async s => { await admin(s, c); return load(s, c, id); });
      if (!row || !['downloading','verifying'].includes(row.state)) return;
      if (row.state === 'downloading') {
        const total = await downloadArchive(row.document.source!, file(c, id, '.zip'), signal, async (bytes, total) => {
          await tx(c, async s => {
            await admin(s, c);
            const live = await load(s, c, id, true);
            if (live?.state !== 'downloading') throw new MapFileError('interrupted');
            await s.query('UPDATE aplicacoes.map_regions SET received_bytes=$4,total_bytes=$5,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=$3', [c.tenant, c.workspace, id, bytes, total]);
          });
        });
        await tx(c, async s => { await admin(s, c); await s.query("UPDATE aplicacoes.map_regions SET state='verifying',updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=$3 AND state='downloading'", [c.tenant,c.workspace,id]); });
        await extractRegion(file(c,id,'.zip'), file(c,id), total * 5, signal);
      }
      const info = await inspectRegion(file(c, id), row.document.source ? undefined : { bytes: row.document.bytes, sha256: row.document.sha256! });
      if (signal.aborted) throw new MapFileError('interrupted');
      await tx(c, async s => {
        await admin(s, c);
        const live = await load(s, c, id, true);
        if (live?.state !== 'verifying') throw new MapFileError('interrupted');
        // Single name per operation: rename does not replace any installed region.
        await fs.rename(file(c,id),file(c,id,'.pmtiles'));
        await s.query("UPDATE aplicacoes.map_regions SET state='installed',revision=revision+1,document=$4,error=NULL,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=$3", [c.tenant,c.workspace,id,JSON.stringify({...row.document,...info})]);
      });
      // ZIP collection failed never undo the already confirmed publication.
      await fs.rm(file(c,id,'.zip'),{force:true}).catch(()=>{});
    } catch (error) {
      const discard = await tx(c, async s => {
        const live=await load(s,c,id,true);
        if(live?.state==='installed')return false;
        await s.query("UPDATE aplicacoes.map_regions SET state='failed',revision=revision+1,error=$4,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=$3 AND state IN ('downloading','verifying')", [c.tenant,c.workspace,id,error instanceof MapFileError ? error.message : 'source_unavailable']);
        return true;
      });
      if(discard)await cleanup(c,id);
    }
  }
  function launch(c: Scope, id: string) {
    const key = tag(c,id); if (running.has(key)) return;
    const controller = new AbortController();
    const promise = work(c,id,controller.signal).finally(()=>running.delete(key));
    running.set(key,{controller,promise});
    // A database failure is already represented as a aborted operation at the next reading.
    void promise.catch(()=>{});
  }
  return {
    async close() { for (const r of running.values()) r.controller.abort(); await Promise.allSettled([...running.values()].map(r=>r.promise)); },
    async list(s: TenantSession, i: ResolvedIdentity) {
      const c = scope(s,i), managing = !i.delegate && i.principal.subjectKind === 'human' && i.principal.groups.includes('admin');
      if (managing) {
        await admin(s,c);
        const pending = await s.query<Row>("SELECT * FROM aplicacoes.map_regions WHERE tenant_id=$1 AND workspace_id=$2 AND state IN ('downloading','verifying') FOR UPDATE", [c.tenant,c.workspace]);
        for (const r of pending.rows) if (!running.has(tag(c,r.region_id))) {
          // Restart does not start traffic. The administrator decides to repeat download/importation.
          const changed=await s.query("UPDATE aplicacoes.map_regions SET state='failed',revision=revision+1,error='interrupted',updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=$3 AND state IN ('downloading','verifying') RETURNING region_id",[c.tenant,c.workspace,r.region_id]);
          if(changed.rowCount)await cleanup(c,r.region_id);
        }
        // A fall after the tombstone doesn't leave the big orphaned files forever.
        await fs.mkdir(directory(c),{recursive:true});
        const ids=[...new Set((await fs.readdir(directory(c))).map(n=>/^([a-f0-9-]{36})\.(part|zip|pmtiles)$/.exec(n)?.[1]).filter((id):id is string=>!!id))];
        const obsolete=await s.query<{region_id:string}>("SELECT region_id FROM aplicacoes.map_regions WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=ANY($3::text[]) AND state IN ('removed','failed')",[c.tenant,c.workspace,ids]);
        for(const r of obsolete.rows)if(!running.has(tag(c,r.region_id)))await cleanup(c,r.region_id);
      }
      const {rows} = await s.query<Row>(`SELECT * FROM aplicacoes.map_regions WHERE tenant_id=$1 AND workspace_id=$2 AND state ${managing ? "<> 'removed'" : "= 'installed'"} ORDER BY created_at,region_id`,[c.tenant,c.workspace]);
      return { items: rows.map(output), catalog: managing ? regionCatalog : [], managing, freeBytes: managing ? await freeBytes(root) : null };
    },
    async create(s: TenantSession, i: ResolvedIdentity, body: unknown, key: string, requestId: string) {
      const c = scope(s,i); if (i.delegate) throw new Refusal(404,'not_found'); await admin(s,c);
      if (!isValid('MapRegionRequest',body)) throw invalid();
      const input = body as { catalogId?: string; name?: string; bytes?: number; sha256?: string };
      const catalog = regionCatalog.find(r=>r.id===input.catalogId);
      if (input.catalogId && !catalog) throw invalid();
      const hash = digest(input), op = `map-region.create:${c.workspace}`;
      const replay = await beginIdempotent<ReturnType<typeof output>>(s,c.subject,op,key,hash);
      if (replay.replay) return replay.replay;
      await s.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`map-regions:${c.tenant}:${c.workspace}`]);
      const count = await s.query<{document:Document;state:string}>("SELECT document,state FROM aplicacoes.map_regions WHERE tenant_id=$1 AND workspace_id=$2 AND state <> 'removed'",[c.tenant,c.workspace]);
      if (count.rows.length >= 100) throw new Refusal(429,'quota_exceeded');
      if(catalog&&count.rows.some(r=>r.document.source===catalog.source&&r.state!=='failed'))throw new Refusal(409,'revision_conflict');
      const dir=directory(c); await space(dir,input.bytes ?? 0);
      const id=randomUUID(), doc: Document={name:catalog?.name ?? input.name!,source:catalog?.source ?? null,bytes:input.bytes ?? 0,sha256:input.sha256 ?? null};
      if (!catalog) await fs.writeFile(file(c,id),Buffer.alloc(0),{flag:'wx'});
      const {rows}=await s.query<Row>('INSERT INTO aplicacoes.map_regions(tenant_id,workspace_id,region_id,created_by,document,state,total_bytes) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[c.tenant,c.workspace,id,c.subject,JSON.stringify(doc),catalog?'downloading':'uploading',input.bytes??0]);
      const result=output(rows[0]!); await audit(s,i,id,'create',requestId); await finishIdempotent(s,c.subject,op,key,hash,result); return result;
    },
    launch(s: TenantSession, i: ResolvedIdentity, id: string) { launch(scope(s,i),id); },
    async change(s: TenantSession,i: ResolvedIdentity,id: string,revision: number,key: string,action:'chunk'|'complete'|'remove',body: unknown,requestId: string) {
      const c=scope(s,i); if(i.delegate)throw new Refusal(404,'not_found');await admin(s,c);
      const row=await load(s,c,id,true);if(!row)throw new Refusal(404,'not_found');
      const hash=digest({revision,action,body:body??null}),op=`map-region.${action}:${c.workspace}:${id}`;
      const replay=await beginIdempotent<ReturnType<typeof output>>(s,c.subject,op,key,hash);if(replay.replay)return replay.replay;
      if(row.revision!==revision)throw new Refusal(409,'revision_conflict');
      if(row.state==='removed')throw new Refusal(404,'not_found');
      if(action==='chunk'){
        if(!isValid('MapRegionChunk',body))throw invalid();
        const chunk=body as {offset:number;data:string},data=Buffer.from(chunk.data,'base64');
        if(row.state!=='uploading'||chunk.offset!==Number(row.received_bytes)||!data.length||data.length>524288||data.toString('base64')!==chunk.data||chunk.offset+data.length>row.document.bytes)throw invalid();
        await space(directory(c),data.length);
        const fd=await fs.open(file(c,id),'r+');try{await fd.truncate(chunk.offset);await fd.write(data,0,data.length,chunk.offset);await fd.sync();}finally{await fd.close();}
        await s.query('UPDATE aplicacoes.map_regions SET received_bytes=$4,revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=$3',[c.tenant,c.workspace,id,chunk.offset+data.length]);
      }else if(action==='complete'){
        if(row.state!=='uploading'||Number(row.received_bytes)!==row.document.bytes)throw invalid();
        await s.query("UPDATE aplicacoes.map_regions SET state='verifying',revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=$3",[c.tenant,c.workspace,id]);
      }else{
        running.get(tag(c,id))?.controller.abort();
        await s.query("UPDATE aplicacoes.map_regions SET state='removed',revision=revision+1,updated_at=clock_timestamp() WHERE tenant_id=$1 AND workspace_id=$2 AND region_id=$3",[c.tenant,c.workspace,id]);
      }
      const result=output((await load(s,c,id))!);await audit(s,i,id,action,requestId);await finishIdempotent(s,c.subject,op,key,hash,result);return result;
    },
    async removed(s: TenantSession,i: ResolvedIdentity,id: string){const c=scope(s,i),r=running.get(tag(c,id));if(r)await r.promise;await cleanup(c,id);},
    async tiles(s: TenantSession,i: ResolvedIdentity,id: string){const c=scope(s,i),row=await load(s,c,id);if(row?.state!=='installed')throw new Refusal(404,'not_found');return {file:file(c,id,'.pmtiles'),...output(row)};},
  };
}
