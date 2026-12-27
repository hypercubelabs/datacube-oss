// Datacube Database Postgres by the actual API (DAT-279, CMP-05; LakebaseProject contract*). Each project is a PostgreSQL database itself on the server
// that the operator connected to Datacube. Token and password only arrive in credential() and are only in the Connect dialog: nothing is saved
// in this browser or repeated with the same key.
import {request,segment} from '../real/api.js';
import {t} from '../core/i18n.js';
import {dataApiPath} from './lakebase-data-api.js';

export const LB_VERSIONS=['16','17','18'];
export const LB_LIMITS={name:63,sql:20000};
// Reference name rule Datacube Database: starts with lowercase letter; only lowercase, numbers and hyphen.
const NAME_RULE=/^[a-z][a-z0-9-]*$/;
const fail=key=>{throw new Error(t(key));};
const key=()=>crypto.randomUUID();
const quoted=revision=>`"${revision}"`;
const base=project=>`/v1/lakebase/projects/${segment(project.id)}`;

export function validName(value){
 const name=String(value??'').trim();
 if(!name)fail('lakebase.error.nameRequired');
 if(name.length>LB_LIMITS.name)fail('lakebase.error.nameLong');
 if(!NAME_RULE.test(name))fail('lakebase.error.nameRule');
 return name;
}
const page=body=>{if(!Array.isArray(body?.items)||!body.host||typeof body.host.configured!=='boolean')fail('lakebase.error.incompatible');return body;};
const one=body=>{if(!body||typeof body.id!=='string'||!body.connection||!body.compute)fail('lakebase.error.incompatible');return body;};
const tablePage=body=>{
 if(!body||!Array.isArray(body.items)||typeof body.truncated!=='boolean'||typeof body.database!=='string'||typeof body.role!=='string'||typeof body.observedAt!=='string'||body.items.some(item=>typeof item.schema!=='string'||typeof item.name!=='string'||typeof item.kind!=='string'||!Number.isInteger(item.columnCount)||typeof item.columnsTruncated!=='boolean'||!Array.isArray(item.columns)||item.columns.some(column=>typeof column.name!=='string'||typeof column.dataType!=='string'||typeof column.notNull!=='boolean'||!Number.isInteger(column.position))))fail('lakebase.error.incompatible');
 return body;
};
const BRANCH_RULE=/^[a-z0-9-]{1,63}$/;
/** Branch name: lowercase, digits and hyphen, from 1 to 63 characters (the contract refuses the rest). */
export function validBranchName(value){
 const name=String(value??'').trim();
 if(!BRANCH_RULE.test(name))fail('lakebase.branches.error.name');
 return name;
}
const branchPage=body=>{if(!body||!Array.isArray(body.items)||body.items.some(item=>typeof item?.id!=='string'||typeof item.name!=='string'||typeof item.isDefault!=='boolean'||!item.compute))fail('lakebase.error.incompatible');return body;};
const oneBranch=body=>{if(!body||typeof body.id!=='string'||typeof body.name!=='string'||!body.compute)fail('lakebase.error.incompatible');return body;};
/** Only branches that are not the production travel by name (without name = production). */
const branchOnly=name=>name&&name!==DEFAULT_BRANCH?name:undefined;
const rowResult=(body,op)=>{if(!body||body.op!==op||body.rowCount!==1)fail('lakebase.error.incompatible');return body;};
const dataRows=body=>{if(!Array.isArray(body)||body.some(row=>!row||typeof row!=='object'||Array.isArray(row)||Object.values(row).some(v=>v!==null&&typeof v!=='string')))fail('lakebase.error.incompatible');return body;};
const metrics=body=>{
 const counters=['databaseSizeBytes','transactionsCommitted','transactionsRolledBack','blocksRead','blocksHit','rowsReturned','rowsFetched','rowsInserted','rowsUpdated','rowsDeleted','tempFiles','tempBytes','deadlocks'];
 if(!body||typeof body.database!=='string'||typeof body.observedAt!=='string'||!(body.statsResetAt===null||typeof body.statsResetAt==='string')||typeof body.trackCounts!=='boolean'||!Number.isInteger(body.connections)||body.connections<0||counters.some(key=>typeof body[key]!=='string'||!/^(0|[1-9][0-9]{0,18})$/.test(body[key])))fail('lakebase.error.incompatible');
 return body;
};

const activity=(body,window)=>{
 if(!body||body.window!==window||!Array.isArray(body.items)||body.items.some(i=>typeof i?.observedAt!=='string'||!['total','active','idle','idleInTransaction'].every(k=>Number.isInteger(i[k])&&i[k]>=0)))fail('lakebase.error.incompatible');
 return body;
};
// ---- Restore from history: date and time in the local person's spindle, sent to the server in UTC with Z ----
const two=n=>String(n).padStart(2,'0');
/** Date -> value of <input type="datetime-local"> (local fuso, minute). */
export const localInput=d=>`${d.getFullYear()}-${two(d.getMonth()+1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
/** Field limits: the entire first minute inside the window and the last. */
export function restoreRange(win){
 if(!win?.restorableFrom||!win.restorableTo)return null;
 const from=new Date(win.restorableFrom),to=new Date(win.restorableTo);
 if(Number.isNaN(+from)||Number.isNaN(+to))return null;
 const min=new Date(from);if(min.getSeconds()||min.getMilliseconds())min.setMinutes(min.getMinutes()+1);min.setSeconds(0,0);
 const max=new Date(to);max.setSeconds(0,0);
 return {min:localInput(min),max:localInput(max),from,to};
}
/** Error key (empty = valid) from the chosen instant against the window. */
export function restoreCheck(value,win){
 const range=restoreRange(win);if(!range)return 'lakebase.restore.error.noWindow';
 if(!value)return 'lakebase.restore.error.required';
 const at=new Date(value);if(Number.isNaN(+at))return 'lakebase.restore.error.invalid';
 if(at<range.from)return 'lakebase.restore.error.before';
 if(at>range.to)return 'lakebase.restore.error.after';
 return '';
}
/** Instante to server: UTC, seconds, with Z. */
export const restoreAtUtc=value=>new Date(value).toISOString().replace(/\.\d+Z$/,'Z');
/** New branch default name: <origin>-restore-AAAAMMDD-HHMM (the origin shrinks to fit in 63 characters). */
export function restoreName(source,value){
 const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value||'');
 const suffix=m?`-restore-${m[1]}${m[2]}${m[3]}-${m[4]}${m[5]}`:'-restore';
 return `${String(source||DEFAULT_BRANCH).slice(0,63-suffix.length).replace(/-+$/,'')}${suffix}`;
}
export const ACTIVITY_WINDOWS=['hour','day','week'];

export const lakebaseApi={
 async list(signal){return page((await request('/v1/lakebase/projects',{signal})).body);},
 async get(id,signal){return one((await request(`/v1/lakebase/projects/${segment(id)}`,{signal})).body);},
 async tables(id,signal,branch){const only=branchOnly(branch);return tablePage((await request(`/v1/lakebase/projects/${segment(id)}/tables${only?`?branch=${encodeURIComponent(only)}`:''}`,{signal})).body);},
 async branches(id,signal){return branchPage((await request(`/v1/lakebase/projects/${segment(id)}/branches`,{signal})).body);},
 /** Create branch: copy of the production; If-Match in the project review. */
 async createBranch(project,name,parent=DEFAULT_BRANCH){return oneBranch((await request(`${base(project)}/branches`,{method:'POST',body:{name:validBranchName(name),parent:validBranchName(parent)},etag:quoted(project.revision),key:key(),timeout:120000})).body);},
 /** Restore from history (PITR): creates a new branch with the parent's state at `at` (UTC with Z); responds 202 with the CREATING branch. */
 async restoreBranch(project,name,parent,at){return oneBranch((await request(`${base(project)}/branches`,{method:'POST',body:{name:validBranchName(name),parent:validBranchName(parent),at},etag:quoted(project.revision),key:key(),timeout:120000})).body);},
 /** A branch only: serves as a restore monitor (state CREATING, ACTIVE or FAILED with the message). */
 async branch(project,branch,signal){return oneBranch((await request(`${base(project)}/branches/${segment(branch.id)}`,{signal})).body);},
 /** The restore window in time: restorableFrom and restorableTo (nil while there is no backup base) and retention in days. */
 async restoreWindow(id,signal){
  const body=(await request(`/v1/lakebase/projects/${segment(id)}/restore-window`,{signal})).body;
  if(!body||!['restorableFrom','restorableTo'].every(k=>body[k]===null||typeof body[k]==='string')||!Number.isInteger(body.retentionDays))fail('lakebase.error.incompatible');
  return body;
 },
 async removeBranch(project,branch){await request(`${base(project)}/branches/${segment(branch.id)}`,{method:'DELETE',etag:quoted(branch.revision),timeout:120000});},
 async resetBranch(project,branch){return oneBranch((await request(`${base(project)}/branches/${segment(branch.id)}/reset`,{method:'POST',body:{},etag:quoted(branch.revision),key:key(),timeout:120000})).body);},
 async setBranchCompute(project,branch,state){return oneBranch((await request(`${base(project)}/branches/${segment(branch.id)}/${state==='ACTIVE'?'start':'suspend'}`,{method:'POST',body:{},etag:quoted(branch.revision),key:key(),timeout:60000})).body);},
 /** Editing a line (insert/update/delete) by primary key; always text or null values. Each call takes new Idempotency-Key. */
 async writeRow(project,schema,name,{op,key:rowKey,values}){
  const body={op,...(rowKey?{key:rowKey}:{}),...(values?{values}:{})};
  return rowResult((await request(`${base(project)}/tables/${encodeURIComponent(schema)}/${encodeURIComponent(name)}/rows`,{method:'POST',body,key:key(),timeout:60000})).body,op);
 },
 /** API date: Turn on or off the REST reading of the project (Can manage); returns the project with the new revision. */
 async setDataApi(project,enabled){return one((await request(`${base(project)}/data-api/${enabled?'enable':'disable'}`,{method:'POST',body:{},etag:quoted(project.revision),key:key(),timeout:60000})).body);},
 /** API date: first rows of a table (text values, explicit null). */
 async dataApiRows(project,schema,table,options,signal){return dataRows((await request(dataApiPath(project.id,schema,table,options),{signal})).body);},
 async metrics(id,signal){return metrics((await request(`/v1/lakebase/projects/${segment(id)}/metrics`,{signal})).body);},
 async activity(id,window,signal){
  if(!ACTIVITY_WINDOWS.includes(window))fail('lakebase.error.incompatible');
  return activity((await request(`/v1/lakebase/projects/${segment(id)}/metrics/activity?window=${window}`,{signal})).body,window);
 },
 async create({name,pgVersion}){return one((await request('/v1/lakebase/projects',{method:'POST',body:{name:validName(name),...(pgVersion?{pgVersion}:{})},key:key(),timeout:120000})).body);},
 async remove(project){await request(base(project),{method:'DELETE',etag:quoted(project.revision)});},
 async setCompute(project,state){return one((await request(`${base(project)}/${state==='ACTIVE'?'start':'suspend'}`,{method:'POST',body:{},etag:quoted(project.revision),key:key(),timeout:60000})).body);},
 /** One hour token of the person's own role; with Can manage he already acts like the owner. */
 async credential(project,branch){const only=branchOnly(branch);return (await request(`${base(project)}/credentials`,{method:'POST',body:{role:'oauth',...(only?{branch:only}:{})},etag:quoted(project.revision),key:key()})).body;},
 async run(project,sql,branch){
  const text=String(sql??'');
  if(!text.trim())fail('lakebase.error.sqlEmpty');
  if(text.length>LB_LIMITS.sql)fail('lakebase.error.sqlLong');
  return (await request(`${base(project)}/statements`,{method:'POST',body:{sql:text,...(branchOnly(branch)?{branch:branchOnly(branch)}:{})},etag:quoted(project.revision),key:key(),timeout:120000})).body;
 }
};

// Connection text like the Reference Connect: the URI without password (the token goes on PGPASSWORD).
export const connectionUri=(c,user)=>`postgresql://${encodeURIComponent(user)}@${c.host}:${c.port}/${c.database}?sslmode=${c.sslmode}`;
export const psqlSnippet=(c,user)=>`psql '${connectionUri(c,user)}'`;
export const resourceName=project=>`projects/${project.id}`;
export const DEFAULT_BRANCH='production';
