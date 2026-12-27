import {phrase} from '../core/i18n.js';
import {sessionInfo} from '../core/session-info.js';
// Real persistence and execution for SQL Editor queries. The editor keeps a memory-only working copy
// of each query; the saved query, its versions, runs and results always live on the server.
import {request, mutate, pagePath, segment} from '../real/api.js';
import {runFailureText} from '../real/run-errors.js';
import {resources} from './resources.js';
import {loadPeople,personLabel} from './people.js';
import {workspaceApi} from './workspace-api.js';
import {activityApi} from './activity-api.js';
import {uid} from '../core/store.js';
import {defaultQueryName,renameFirstFree} from '../core/default-names.js';
import {sessionCompute} from './session-compute.js';
import {saveFields,runValues,entriesFromSaved,NO_PARAMETERS} from './query-parameters.js';

const budget = Object.freeze({cpuMillis:30000, memoryBytes:268435456, timeoutSeconds:60, inputBytes:1048576, outputBytes:1048576, egressHosts:[], maxCalls:0});
const options = Object.freeze({runAllStatements:true, limit1000:true, parametersPanel:true, topNavigation:true, lineNumbers:true});
// Names in SQL resolves against this catalog and schema. The catalog is the Default workspace catalog (Settings › Workspace admin ›
// Advanced, DAT-272, read from the session; no choice, workspace); schema is default.
export const DEFAULT_CONTEXT = Object.freeze({get catalog() { return sessionInfo.defaults().defaultCatalog; }, schema:'default'});
const FINAL = ['succeeded', 'failed', 'canceled', 'expired'];
const GOVERNANCE = /^\s*(create\s+(or\s+replace\s+)?(governed\s+tag|policy|function)|alter\s+governed\s+tag|drop\s+(governed\s+tag|policy|function)|show\s+(effective\s+)?policies|show\s+functions|show\s+views|describe\s+(policy|function)|alter\s+table\s+\S+\s+(set\s+row\s+filter|drop\s+row\s+filter|alter\s+column\s+\S+\s+(set|drop)\s+mask))\b/i;
// Splits SQL on semicolons outside quotes and $$ bodies.
const isGovernance = sql => { const list = splitStatements(sql); return list.length > 0 && list.every(s => GOVERNANCE.test(s)); };
const splitStatements = sql => {
  const out = []; let cur = '', quote = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote === '$$') { if (sql.startsWith('$$', i)) { cur += '$$'; i++; quote = null; } else cur += c; continue; }
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (sql.startsWith('$$', i)) { quote = '$$'; cur += '$$'; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { quote = c; cur += c; continue; }
    if (c === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); reject(new DOMException('Cancelled', 'AbortError')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', done); resolve(); }, ms);
  signal?.addEventListener('abort', done, {once:true});
});
const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14).replace(/^(\d{8})(\d{6})$/, '$1-$2');
const rowFrom = (saved, etag) => ({
  id:saved.ref.id, type:'Query', name:saved.ref.id, folder:'Home', language:'SQL', content:saved.sql,
  updatedAt:new Date().toISOString(), visualizations:structuredClone(saved.visualizations??[]), queryOptions:{...options}, parameters:entriesFromSaved(saved, uid),
  remote:{queryId:saved.ref.id, ref:saved.ref, version:saved.ref.version, etag, context:{catalog:saved.context?.catalog ?? DEFAULT_CONTEXT.catalog, schema:saved.context?.schema ?? DEFAULT_CONTEXT.schema}, parameterColumns:saved.parameters?.schema?.columns?.map(c => c.name) ?? [], parameterDeclared:(saved.parameters?.schema?.columns ?? []).filter(c => c.name !== NO_PARAMETERS).map(c => structuredClone(c)), lastEditedBy:saved.lastEditedBy ?? null, lastEditedAt:saved.lastEditedAt ?? null},
});

export function queryResultPage(page,queryRef,runId){
 if(page?.run?.kind!=='run'||page.run.id!==runId||page.run.tenantId!==queryRef.tenantId||page.run.workspaceId!==queryRef.workspaceId)throw Error(phrase('The result does not belong to this query run.'));
 const names=[],used=new Set();for(const column of page.schema.columns){let name=column.name,n=2;while(used.has(name))name=`${column.name}_${n++}`;used.add(name);names.push(name);}
 const rows=page.rows.map(row=>Object.fromEntries(names.map((name,i)=>[name,row[i].type==='null'?null:row[i].value])));
 return {runId,queryRef:structuredClone(queryRef),expiresAt:page.expiresAt,policyVersion:page.policyVersion,rows,columns:page.schema.columns.map((c,i)=>({name:names[i],type:c.type})),note:(page.page?.nextCursor?phrase('first page only; open the run in Runs for the rest'):'')+(page.page?.partial?phrase(' partial result'):'')};
}
// Run result: the first page (LIMIT 1000) or, with allRows (LIMIT 1000 off, Run and download all rows), all pages by the server cursor.
async function readResult(runId,queryRef,allRows,signal){
 const path=`/v1/results/${segment(runId)}`;let page=(await request(pagePath(path,undefined,1000),{signal})).body;
 const result=queryResultPage(page,queryRef,runId);if(!allRows)return result;
 let partial=!!page.page?.partial;
 while(page.page?.nextCursor){page=(await request(pagePath(path,page.page.nextCursor,1000),{signal})).body;const next=queryResultPage(page,queryRef,runId);if(next.columns.length!==result.columns.length)throw Error(phrase('The result changed while it was read. Run the query again.'));result.rows.push(...next.rows);partial||=!!page.page?.partial;}
 return {...result,allRows:true,note:partial?'partial result':''};
}
export const editorRemote = {
  refreshResult(data,signal){return readResult(data.runId,data.queryRef,!!data.allRows,signal);},
  isRemote: id => !!id && resources.get(id)?.remote?.queryId===id,
  // Loads a saved query into the editor. Resolves with the working copy id.
  async open(id) {
    if (this.isRemote(id)) return id;
    const found = await request(`/v1/queries/${segment(id)}`);
    await loadPeople();
    const now = new Date().toISOString();
    // DAT-143: the name given to the query lives in the workspace asset; without one (or if it cannot be read) the identifier stays as the name.
    let name=found.body.ref.id,owner=personLabel();
    try {
      const {body:asset}=await request(`/v1/assets/${segment(id)}`);
      name=asset.name||name;owner=personLabel(asset.ownerSubjectId);
    } catch { /* the identifier is the name */ }
    resources.adoptRemote({...rowFrom(found.body, found.etag), name,owner, createdAt:now, cells:[], comments:[], versions:[]});
    return id;
  },
  // Renames the query: saved ones go to the server (the asset); a draft keeps the name until its first save.
  async rename(id, name) {
    const row = resources.get(id), meta = row?.remote;
    if (!meta) throw new Error(phrase('This query is unavailable.'));
    const next = String(name ?? '').trim();
    if (!next) throw new Error(phrase('Enter a name.'));
    if (next.length > 128 || /[\\/\0-\x1f]/.test(next)) throw new Error(phrase('Use at most 128 characters, without slashes.'));
    if (!meta.version) { resources.update(id, {name:next}); return next; }
    const entry = await workspaceApi.renameAsset(id, next);
    resources.update(id, {name:entry.name});
    return entry.name;
  },
  // Another person saved a newer version: takes its revision in and resolves with its SQL (null when nothing changed).
  async refresh(id) {
    const meta = resources.get(id)?.remote;
    if (!meta?.version) return null;
    const identity=JSON.stringify(sessionInfo.get()),found=await request(`/v1/queries/${segment(id)}`);
    if(JSON.stringify(sessionInfo.get())!==identity)throw Error(phrase('The session changed. Reopen the query.'));
    if (found.etag === meta.etag) return null;
    return {saved:found.body,etag:found.etag,document:{content:found.body.sql,parameters:entriesFromSaved(found.body,uid),visualizations:structuredClone(found.body.visualizations??[])}};
  },
  // Takes the revision of a version the server just wrote (a restore) in; resolves with its SQL.
  adopt(id,saved,etag){const current=resources.get(id)?.remote;resources.adoptRemote({id,remote:{...rowFrom(saved,etag).remote,contextEdit:current?.contextEdit??0,contextDirty:false}});return saved.sql;},
  // New query already saved on the server, as in the reference: the address is valid from the beginning and Share and Version history work soon.
  // With SQL (the SELECT of the line coming from another screen), the first version already takes the text. Solve with the id of the query.
  async create({context = null, sql = ''} = {}) {
    const id = 'query-' + stamp() + '-' + crypto.randomUUID().slice(0, 4), now = new Date().toISOString(), scope = JSON.stringify(sessionInfo.get());
    const fields = await saveFields(sql, []);
    const result = await mutate('/v1/queries:save', {queryId:id, sql, dialect:'duckdb', parameters:fields.parameters, ...(fields.parameterDefaults ? {parameterDefaults:fields.parameterDefaults} : {}), visualizations:[], context:{...DEFAULT_CONTEXT, ...(context ?? {})}});
    if (JSON.stringify(sessionInfo.get()) !== scope) throw Error(phrase('The session changed. Reopen the query.'));
    const named = await renameFirstFree(async n => (await workspaceApi.renameAsset(id, n)).name, [defaultQueryName(), defaultQueryName(new Date(), true)]); resources.adoptRemote({...rowFrom(result.body, result.etag), name:named ?? id, owner:personLabel(sessionInfo.get().subjectId), createdAt:now, cells:[], comments:[], versions:[]});
    void activityApi.record('query', id);
    return id;
  },
  // New unsaved query (when the server could not create it). Its name is the identifier it will have on the server.
  draft({context = null, sql = ''} = {}) {
    const id = 'query-' + stamp(), now = new Date().toISOString();
    resources.adoptRemote({id, type:'Query', name:defaultQueryName(), folder:'Home', owner:personLabel(sessionInfo.get().subjectId), language:'SQL', content:sql, createdAt:now, updatedAt:now, cells:[], parameters:[], comments:[], versions:[], queryOptions:{...options}, remote:{queryId:id, version:null, etag:null, context:{...DEFAULT_CONTEXT, ...(context ?? {})}, parameterColumns:[]}});
    return id;
  },
  // Move to Trash of a saved query. A draft that was never saved has nothing on the server.
  async trash(id) {
    const meta = resources.get(id)?.remote;
    if (!meta) throw new Error(phrase('This query is unavailable.'));
    if (meta.version) await request(`/v1/assets/${segment(id)}/trash`, {method: 'POST', body: {}, key: crypto.randomUUID()});
  },
  // The default catalog and schema for names in this query's SQL; it travels with the next save.
  setContext(id, context) { const meta = resources.get(id)?.remote; if (!meta) throw new Error(phrase('This query is unavailable.')); resources.adoptRemote({id, remote:{...meta, context:{catalog:context.catalog, schema:context.schema}, contextEdit:(meta.contextEdit??0)+1, contextDirty:true}}); },
  async save(id, sql, draft) {
    const row = structuredClone(resources.get(id)),doc=structuredClone(draft??row),meta=row?.remote,scope=JSON.stringify(sessionInfo.get());
    if (!meta) throw new Error(phrase('This query is unavailable.'));
    // Saving keeps the SQL text; only Run sends governance commands to the catalog owner.
    if (!sql.trim() || sql.length > 100000) throw new Error(phrase('Enter SQL with at most 100,000 characters.'));
    // Tables are named in the SQL itself (catalog.schema.table, schema.table or table); the server resolves them and keeps the text.
    const fields = await saveFields(sql, doc.parameters);
    const body = {queryId:meta.queryId, sql, dialect:'duckdb', parameters:fields.parameters, ...(fields.parameterDefaults ? {parameterDefaults:fields.parameterDefaults} : {}),...(fields.parameterLabels?{parameterLabels:fields.parameterLabels}:{}), visualizations:doc.visualizations??[],context:meta.context};
    if (meta.version && !meta.etag) throw new Error(phrase('Reopen the query to obtain its revision.'));
    const result = await mutate(meta.version ? `/v1/queries/${segment(id)}/versions` : '/v1/queries:save', body, {etag:meta.version ? meta.etag : undefined});
    if(JSON.stringify(sessionInfo.get())!==scope)throw Error(phrase('The session changed. Reopen the query.'));
    const current=resources.get(id)?.remote;if(!current)throw Error(phrase('The query was closed or removed.'));
    resources.adoptRemote({id, remote:{...rowFrom(result.body,result.etag).remote,context:current.context,contextEdit:current.contextEdit??0,contextDirty:JSON.stringify(current.context)!==JSON.stringify(meta.context)}});
    // A draft renamed before its first save takes the chosen name now that its asset exists.
    if (!meta.version && row.name && row.name !== id) { try { const entry = await workspaceApi.renameAsset(id, row.name); resources.update(id, {name:entry.name}); } catch { /* the identifier stays as the name until the next rename */ } }
    // The first save creates the query on the server: from now on it is a recent item, as an opened or created query is in the reference.
    if (!meta.version) void activityApi.record('query', id);
    return result.body;
  },
  isGovernance: sql => isGovernance(sql),
  // Runs governance statements (governed tags, policies, functions, row filters and masks) one by one in the catalog owner.
  async runGovernance(id, sql) {
    const meta = resources.get(id)?.remote;
    let last;
    for (const statement of splitStatements(sql)) last = (await mutate('/v1/sql-commands', {statement, catalog:meta?.context?.catalog, schema:meta?.context?.schema})).body;
    const columns = last.columns?.length ? last.columns : [{name:'result', type:'string'}];
    const rows = last.columns?.length ? last.rows.map(row => Object.fromEntries(columns.map((c, i) => [c.name, row[i]]))) : [{result:last.message || 'OK'}];
    return {kind:'command',runId:null,rows,columns,note:''};
  },
  // Runs the saved version of the query, or one statement of its text (SQL-04: Run selected, statement at the cursor, Run all statements),
  // with the catalog and schema of the editor; resolves with the first result page or, with allRows, every page.
  async run(id, signal, onProgress, {statement = null, allRows = false} = {}) {
    const meta = resources.get(id)?.remote;
    if (!meta?.version) throw new Error(phrase('Save the query before running it.'));
    const values = runValues(meta.parameterDeclared, resources.get(id)?.parameters);
    const context = {catalog:meta.context?.catalog ?? DEFAULT_CONTEXT.catalog, schema:meta.context?.schema ?? DEFAULT_CONTEXT.schema};
    let created;
    // SQL-18: the SQL warehouse chosen for this session; without a choice the server picks one.
    const pool = sessionCompute.poolId();
    try { created = (await mutate('/v1/queries', {query:meta.ref, parameters:values, budget, ...(statement ? {statement:{sql:statement, context}} : {}), ...(pool ? {computePoolId:pool} : {})})).body; }
    catch (error) {
      // 409 invalid_transition: the compute pool is stopped.
      if (error?.status === 409 && error.code === 'invalid_transition') throw Object.assign(new Error(phrase('The SQL warehouse is stopped. Start it, then run the query again.')), {warehouseStopped:true});
      throw error;
    }
    let run = created;
    const started = Date.now();
    while (!FINAL.includes(run.state)) {
      try { onProgress?.({state:run.state, seconds:Math.round((Date.now() - started) / 1000)}); } catch { /* DAT-149: information only */ }
      if (Date.now() - started > 180000) throw new Error(phrase('This query is taking longer than usual because the compute is busy. It keeps running in the background: open Runs to see the result when it finishes (') + run.ref.id + ').');
      await wait(1000, signal);
      run = (await request(`/v1/runs/${segment(run.ref.id)}`, {signal})).body;
    }
    if (run.state !== 'succeeded') throw new Error(runFailureText(run));
    return readResult(run.ref.id, meta.ref, allRows, signal);
  },
};
