import { Refusal } from '@datacube/contracts-ts';
export type PermissionKind = 'metric_view' | 'file' | 'notebook' | 'query' | 'query_snippet' | 'hosted_app' | 'lakebase_project' | 'secret_scope' | 'clean_room' | 'app' | 'alert' | 'folder' | 'dataset' | 'schema' | 'catalog' | 'volume' | 'compute_pool' | 'tess_agent' | 'notification_destination' | 'job' | 'pipeline' | 'service_principal' | 'function' | 'object-type' | 'exploration' | 'discover' | 'skill' | 'mcp_service' | 'model_service';
export type PermissionLevel = 'view' | 'monitor' | 'use' | 'run' | 'edit' | 'manage' | 'SELECT' | 'MODIFY' | 'ALL PRIVILEGES' | 'READ VOLUME' | 'WRITE VOLUME' | 'CREATE VOLUME' | 'EXECUTE' | 'APPLY TAG' | 'MANAGE' | 'CREATE FUNCTION' | 'ASSIGN' | 'CREATE' | 'USE CATALOG' | 'USE SCHEMA' | 'CREATE TABLE' | 'BROWSE' | 'MODIFY CLEAN ROOM' | 'EXECUTE CLEAN ROOM TASK' | 'READ METADATA';
const manage = ['read', 'execute', 'write', 'delete', 'publish', 'grant'];
/** Resources where only politics grants power, including those who created them, and which only have the levels Can view, Can use (run) and Can manage. */
export const policyOnlyKinds: readonly string[] = ['compute_pool', 'notification_destination','service_principal','hosted_app','lakebase_project','secret_scope','clean_room'];
export const isPolicyOnly = (kind: string): boolean => policyOnlyKinds.includes(kind);
/**
 * * Object type roles, such as Palantir Foundry (type Security tab): Viewer sees type and objects; Editor also edits objects by the Type Actions
 * (propose, approve and apply); Owner also manages access and deletes the type. The columns of the rule are properties of the type.
 * `propose`, `approve` and `invoke` are valid for Actions whose definition uses the type (actions/src/runtime.ts); the four eyes continue to define.
 */
const objectTypeRoles = { view: ['read'], edit: ['read', 'write', 'propose', 'approve', 'invoke'], manage: ['read', 'write', 'propose', 'approve', 'invoke', 'delete', 'publish', 'grant'] } as const;
/**
 * * Object Explorer (DAT-248) exploration and list, such as in the Foundry: Can view reads; Can edit also changes the search, filters, graphics
 * and objects in the list; Can manage also deletes and shares.
 */
const explorationRoles = { view: ['read'], edit: ['read', 'write'], manage: ['read', 'write', 'delete', 'grant'] } as const;
/**
 * * Workspace Discover Page (DAT-248, GOV-05), as in the reference: a single level, Manage Discover, which creates and edits domains,
 * sections and pages and grants the Management Discover itself. discover/page feature; the workspace administrator already manages.
 */
const discoverRoles = { manage: ['read', 'write', 'grant'] } as const;
/** Clean Rooms (CAT-08), as in the reference: BROWSE sees, MODIFY CLEAN ROOM also edits actives, EXECUTE CLEAN ROOM TASK also performs tasks, MANAGE also invites, swaps owner and deletes. */
const cleanRoomLevels = ['MANAGE', 'EXECUTE CLEAN ROOM TASK', 'MODIFY CLEAN ROOM', 'BROWSE'] as const;
const cleanRoomOps: Record<string, string[]> = { 'BROWSE': ['read'], 'MODIFY CLEAN ROOM': ['read', 'write'], 'EXECUTE CLEAN ROOM TASK': ['read', 'execute'], 'MANAGE': ['read', 'write', 'execute', 'delete', 'grant'] };
export function operationsFor(kind: PermissionKind, level: PermissionLevel): string[] {
  if(kind==='clean_room'){
    const ops=cleanRoomOps[level==='manage'?'MANAGE':level];
    if(!ops)throw new Refusal(400,'invalid_schema');
    return [...ops];
  }
  // Model Service of AI Gateway (DAT-248, AIM-09): The feature of the policy is the model; Can view reads, Can use also invokes, Can manage also edits, deletes, publishes and grants.
  if(kind==='model_service'){
    if(level==='view')return ['read'];
    if(level==='use')return ['read','invoke'];
    if(level==='manage'||level==='MANAGE')return ['read','invoke','write','delete','publish','grant'];
    throw new Refusal(400,'invalid_schema');
  }
  if(kind==='secret_scope'){
    if(level==='view'||level==='edit')return [...explorationRoles[level]];
    if(level==='manage'||level==='MANAGE')return [...explorationRoles.manage];
    throw new Refusal(400,'invalid_schema');
  }
  if(kind==='hosted_app'||kind==='lakebase_project'){
    if(level==='use')return ['read','execute'];
    if(level==='manage'||level==='MANAGE')return ['read','execute','write','delete','grant'];
    throw new Refusal(400,'invalid_schema');
  }
  if (kind === 'metric_view') {
    if (level === 'SELECT' || level === 'view') return ['read'];
    if (level === 'MANAGE' || level === 'manage') return ['read','grant'];
    throw new Refusal(400, 'invalid_schema');
  }
  if (kind === 'discover') {
    if (level === 'manage' || level === 'MANAGE') return [...discoverRoles.manage];
    throw new Refusal(400, 'invalid_schema');
  }
  if ((kind === 'exploration' || kind === 'query_snippet')) {
    if (level === 'view' || level === 'edit') return [...explorationRoles[level]];
    if (level === 'manage' || level === 'MANAGE') return [...explorationRoles.manage];
    throw new Refusal(400, 'invalid_schema');
  }
  if (level === 'APPLY TAG') {
    if (!['dataset', 'schema', 'catalog', 'function', 'volume'].includes(kind)) throw new Refusal(400, 'invalid_schema');
    return ['apply_tag'];
  }
  if (kind === 'object-type') {
    if (level === 'view' || level === 'edit') return [...objectTypeRoles[level]];
    if (level === 'manage' || level === 'MANAGE') return [...objectTypeRoles.manage];
    throw new Refusal(400, 'invalid_schema');
  }
  // MCP schema service (Datacube Catalog): EXECUTE flame, READ METADATA only sees the configuration, MANAGE manages.
  if (kind === 'mcp_service') {
    if (level === 'EXECUTE') return ['read', 'execute'];
    if (level === 'READ METADATA') return ['read'];
    if (level === 'MANAGE' || level === 'manage') return [...manage];
    throw new Refusal(400, 'invalid_schema');
  }
  if (kind === 'function') {
    if (level === 'EXECUTE') return ['read', 'execute'];
    if (level === 'MANAGE' || level === 'manage') return [...manage];
    throw new Refusal(400, 'invalid_schema');
  }
  if (level === 'EXECUTE' || level === 'ASSIGN' || level === 'CREATE') throw new Refusal(400, 'invalid_schema');
  if (level === 'MANAGE') level = 'manage';
  if(kind==='service_principal'){if(level==='use')return ['use'];throw new Refusal(400,'invalid_schema');}
  if (kind === 'compute_pool') {
    if (level === 'view') return ['read'];
    // CAN MONITOR and CAN USE have the same powers in the warehouse. run is alias v1.
    if (['monitor','use','run'].includes(level)) return ['read','execute'];
    if (level === 'manage') return [...manage];
    throw new Refusal(400,'invalid_schema');
  }
  if (['monitor','use'].includes(level) || (['job','pipeline','notification_destination'].includes(kind) && !['view','run','manage'].includes(level))) throw new Refusal(400,'invalid_schema');
  // Prerequisites of Datacube Catalog: USE CATALOG only in the catalog; USE SCHEMA in the scheme or catalog (value for all of his schemes).
  // Do not read data alone: read a table asks USE CATALOG in the catalog, USE SCHEMA in the scheme and SELECT in the table (catalog/src/namespace-use.ts).
  if (level === 'USE CATALOG') {
    if (kind !== 'catalog') throw new Refusal(400, 'invalid_schema');
    return ['use_catalog'];
  }
  if (level === 'USE SCHEMA') {
    if (kind !== 'schema' && kind !== 'catalog') throw new Refusal(400, 'invalid_schema');
    return ['use_schema'];
  }
  // CREATE TABLE in the scheme: the `create` operation that creates table checks in the scheme (SQL CREATE TABLE, seat load in new table).
  // Only in the scheme: `create` does not come down from the catalog (fundacao.item_policy_targets), and in the catalogue it is the creation of schema.
  if (level === 'CREATE TABLE') {
    if (kind !== 'schema') throw new Refusal(400, 'invalid_schema');
    return ['create'];
  }
  if (level === 'CREATE FUNCTION') {
    if (kind !== 'schema' && kind !== 'catalog') throw new Refusal(400, 'invalid_schema');
    return ['create_function'];
  }
  if (level === 'CREATE VOLUME') {
    if (kind !== 'schema' && kind !== 'catalog') throw new Refusal(400, 'invalid_schema');
    return ['create_volume'];
  }
  if (level === 'READ VOLUME' || level === 'WRITE VOLUME') {
    if (kind !== 'volume' && kind !== 'skill') throw new Refusal(400, 'invalid_schema');
    return [level === 'READ VOLUME' ? 'read' : 'write'];
  }
  const tabular = ['dataset', 'schema', 'catalog'].includes(kind);
  if (['SELECT', 'MODIFY', 'ALL PRIVILEGES'].includes(level) && !tabular) throw new Refusal(400, 'invalid_schema');
  if (level === 'SELECT') return ['read'];
  if (level === 'MODIFY') return ['write', 'replace_snapshot'];
  if (level === 'ALL PRIVILEGES' || level === 'manage') return tabular ? [...manage, 'replace_snapshot', ...(['schema','catalog'].includes(kind) ? ['create_volume','create_function'] : [])] : [...manage];
  if (level === 'view') return ['read'];
  if (level === 'run') return ['read', 'execute'];
  // What remains is only `edit`: BROWSE, CREATE SCHEMA and the other privileges that the installation does not guard are refused, never seen written.
  if (level !== 'edit') throw new Refusal(400, 'invalid_schema');
  return tabular ? ['read', 'execute', 'write', 'replace_snapshot'] : ['read', 'execute', 'write'];
}
// It only labels exact sets: a partial rule never appears as Can manage.
export function levelFor(kind: PermissionKind, operations: string[], effective = false): PermissionLevel | null {
  if(kind==='clean_room')return cleanRoomLevels.find(level=>{const expected=operationsFor(kind,level);return (effective||expected.length===operations.length)&&expected.every(op=>operations.includes(op));})??null;
  if(kind==='model_service')return (['manage','use','view'] as const).find(level=>{const expected=operationsFor(kind,level);return (effective||expected.length===operations.length)&&expected.every(op=>operations.includes(op));})??null;
  if(kind==='secret_scope')return (['manage','edit','view'] as const).find(level=>{const expected=operationsFor(kind,level);return (effective||expected.length===operations.length)&&expected.every(op=>operations.includes(op));})??null;
  if(kind==='hosted_app'||kind==='lakebase_project')return (['manage','use'] as const).find(level=>{const expected=operationsFor(kind,level);return (effective||expected.length===operations.length)&&expected.every(op=>operations.includes(op));})??null;
  if (kind === 'metric_view') return (['MANAGE', 'SELECT'] as const).find(level => { const expected = operationsFor(kind, level); return (effective || expected.length === operations.length) && expected.every(op => operations.includes(op)); }) ?? null;
  if (kind === 'mcp_service') return (['MANAGE', 'EXECUTE', 'READ METADATA'] as const).find(level => { const expected = operationsFor(kind, level); return (effective || expected.length === operations.length) && expected.every(op => operations.includes(op)); }) ?? null;
  if (kind === 'function') return (['MANAGE', 'EXECUTE', 'APPLY TAG'] as const).find(level => { const expected = operationsFor(kind, level); return (effective || expected.length === operations.length) && expected.every(op => operations.includes(op)); }) ?? null;
  if (operations.length === 1 && operations[0] === 'apply_tag' && ['dataset', 'schema', 'catalog', 'volume'].includes(kind)) return 'APPLY TAG';
  if (kind === 'discover') return (effective || operations.length === 3) && discoverRoles.manage.every(op => operations.includes(op)) ? 'manage' : null;
  if (kind === 'object-type' || (kind === 'exploration' || kind === 'query_snippet')) return (['manage', 'edit', 'view'] as const).find(level => { const expected = operationsFor(kind, level); return (effective || expected.length === operations.length) && expected.every(op => operations.includes(op)); }) ?? null;
  if(effective){const exact=levelFor(kind,operations);if(exact!==null)return exact;}
  if(kind==='service_principal')return operations.length===1&&operations[0]==='use'?'use':null;
  // Store the alias run in the v1 response, already used by the warehouses dialogue.
  if (kind === 'compute_pool') return (['manage','run','view'] as const).find(level => { const expected=operationsFor(kind,level);return (effective||expected.length===operations.length)&&expected.every(op=>operations.includes(op)); }) ?? null;
  const levels: PermissionLevel[] = kind === 'skill' ? ['manage', 'READ VOLUME', 'WRITE VOLUME'] : kind === 'volume' ? ['manage', 'edit', 'run', 'READ VOLUME', 'WRITE VOLUME'] : ['dataset', 'schema', 'catalog'].includes(kind)
    ? ['ALL PRIVILEGES', 'MODIFY', 'SELECT', 'edit', 'run', ...(['schema','catalog'].includes(kind) ? ['CREATE VOLUME' as const,'CREATE FUNCTION' as const,'USE SCHEMA' as const] : []), ...(kind === 'schema' ? ['CREATE TABLE' as const] : []), ...(kind === 'catalog' ? ['USE CATALOG' as const] : [])] : ['manage', 'edit', 'run', 'view'];
  const candidates=isPolicyOnly(kind) || ['job','pipeline'].includes(kind) ? levels.filter(level => level !== 'edit') : levels;
  if(effective)candidates.sort((a,b)=>operationsFor(kind,b).length-operationsFor(kind,a).length);
  return candidates.find(level => { const expected = operationsFor(kind, level); return (effective||expected.length === operations.length) && expected.every(op => operations.includes(op)); }) ?? null;
}
