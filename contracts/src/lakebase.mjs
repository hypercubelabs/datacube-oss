// DAT-279 (CMP-05, SHL-07, E6-25). Datacube Database projects run on PostgreSQL.
// Each project has a separate database on the PostgreSQL server configured by the operator (DATACUBE_LAKEBASE_ADMIN_URL),
// an owner role with a password in the Datacube vault, and individual roles with one-hour tokens ("Copy OAuth token").
// The Data group owns this contract. Only authorized POST .../credentials responses contain a password or token. Never log or audit those values.
import { arr, bool, dictionary, en, id, int, nullable, obj, ref, str, time } from './common.mjs';

export const lakebaseVersions = ['16', '17', '18'];
const version = en(...lakebaseVersions);
const name = { type: 'string', minLength: 1, maxLength: 63, pattern: '^[^\\u0000-\\u001f\\u007f]+$' };
const role = { type: 'string', pattern: '^[a-z_][a-z0-9_]{0,62}$' };
const database = { type: 'string', pattern: '^[a-z_][a-z0-9_]{0,62}$' };
const host = { type: 'string', minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9][A-Za-z0-9.:-]*$' };
const cell = nullable({ type: 'string', maxLength: 100000 });
// PostgreSQL identifiers may contain quotes and line breaks; NUL is not accepted by the server.
const pgIdentifier = { type: 'string', minLength: 1, maxLength: 63, pattern: '^[^\\u0000]+$' };
// Bigint counters travel as exact decimals, without rounding in JSON/JavaScript.
const counter = { type: 'string', pattern: '^(0|[1-9][0-9]{0,18})$' };
// Branch name: lowercase, digits and hyphen. "production" is the default branch (the project's own database) and cannot be created.
const branchName = { type: 'string', pattern: '^[a-z0-9-]{1,63}$' };
// Point-in-time recovery timestamp in ISO 8601 UTC (Z), with up to microsecond precision.
const restoreInstant = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,6})?Z$' };
const activityWindow = en('hour', 'day', 'week');
const connectionActivity = obj({ observedAt: time, total: int(0), active: int(0), idle: int(0),
  idleInTransaction: int(0), unclassified: int(0), databaseLimit: nullable(int(0)) });
export const schemas = {
  LakebaseProjectCreateRequest: obj({ name, pgVersion: version }, ['pgVersion']),
  LakebaseRole: obj({ name: role, kind: en('oauth', 'no_login'), identity: nullable(str(320)) }),
  LakebaseProject: obj({
    id, name, resourceName: str(200), pgVersion: version,
    // provisioning creates the database and roles. A failed project includes a message from PostgreSQL.
    state: en('provisioning', 'ready', 'failed'), message: nullable(str(2000)),
    // The read-only Data API is off by default. Can manage toggles it. Can use reads under the caller’s own role.
    dataApiEnabled: bool,
    // Total branch count including production. A count of one means production only.
    branchCount: int(1, 11),
    compute: obj({ name: en('primary'), state: en('ACTIVE', 'SUSPENDED'), changedAt: time }),
    connection: obj({ host, port: int(1, 65535), database, sslmode: en('require', 'prefer', 'disable') }),
    roles: arr(ref('LakebaseRole'), 0, 200),
    owner: obj({ subjectId: id, displayName: str(320) }),
    access: obj({ canUse: bool, canManage: bool }),
    createdAt: time, updatedAt: time, revision: int(1),
  }),
  // parent: 'production' (default) or the name of another branch of the project.
  // The optional at timestamp selects a historical state of the parent branch for point-in-time recovery.
  LakebaseBranchCreateRequest: obj({ name: branchName, parent: { type: 'string', pattern: '^[a-z0-9-]{1,63}$' }, at: restoreInstant }, ['parent', 'at']),
  // Branch = copied parent database (production or other branch) on the same server. Production is the project's own database (id and name "production", isDefault).
  LakebaseBranch: obj({
    id: str(36), name: str(63), resourceName: str(200), isDefault: bool, parent: nullable(str(63)), database,
    compute: obj({ name: en('primary'), state: en('ACTIVE', 'SUSPENDED'), changedAt: time }),
    // State is CREATING during point-in-time recovery, then ACTIVE or FAILED. A failed branch includes a message and permits DELETE.
    // The origin of a branch created by point-in-time recovery is "restore@<instant>".
    state: en('CREATING', 'ACTIVE', 'FAILED'), message: nullable(str(2000)), origin: nullable(str(100)),
    createdAt: time, revision: int(1),
  }),
  LakebaseRestoreWindow: obj({ restorableFrom: nullable(time), restorableTo: nullable(time), retentionDays: int(1) }),
  LakebaseBranchPage: obj({ items: arr(ref('LakebaseBranch'), 1, 11) }),
  LakebaseHost: obj({ configured: bool, pgVersion: nullable(version), message: nullable(str(2000)) }),
  LakebaseProjectPage: obj({ items: arr(ref('LakebaseProject'), 0, 50), host: ref('LakebaseHost') }),
  // The optional branch field selects the database. Omit it or specify production to connect to the project database.
  LakebaseCredentialRequest: obj({ role: en('oauth'), branch: branchName }, ['branch']),
  LakebaseCredential: obj({ role: en('oauth'), username: role, password: { type: 'string', minLength: 16, maxLength: 256 }, expiresAt: nullable(time), host, port: int(1, 65535), database, sslmode: en('require', 'prefer', 'disable') }),
  LakebaseStatementRequest: obj({ sql: { type: 'string', minLength: 1, maxLength: 20000 }, branch: branchName }, ['branch']),
  LakebaseStatementResult: obj({
    results: arr(obj({ command: str(64), rowCount: nullable(int(0, Number.MAX_SAFE_INTEGER)), columns: arr(obj({ name: { type: 'string', maxLength: 128 }, type: str(128) }), 0, 200), rows: arr(arr(cell, 0, 200), 0, 1000), truncated: bool }), 1, 50),
    durationMs: int(0),
  }),
  LakebaseColumnMetadata: obj({ name: pgIdentifier, dataType: str(512), position: int(1), notNull: bool }),
  LakebaseTableMetadata: obj({
    schema: pgIdentifier, name: pgIdentifier,
    kind: en('table', 'partitioned_table', 'view', 'materialized_view', 'foreign_table'),
    columnCount: int(0), columns: arr(ref('LakebaseColumnMetadata'), 0, 100), columnsTruncated: bool,
    // Primary key columns in key order. An empty list means the table is read-only for row editing.
    primaryKey: arr(pgIdentifier, 0, 32),
  }),
  // Values always as text (or null): Postgres converts by column type. key = columns of the primary key.
  LakebaseRowWriteRequest: obj({ op: en('insert', 'update', 'delete'), key: dictionary(cell), values: dictionary(cell) }, ['key', 'values']),
  LakebaseRowWriteResult: obj({ op: en('insert', 'update', 'delete'), rowCount: int(1, 1) }),
  // The Data API returns one object per row, with text values as in Preview and explicit nulls.
  LakebaseDataApiRows: arr(dictionary(cell), 0, 1000),
  LakebaseTablePage: obj({ database, role, observedAt: time, items: arr(ref('LakebaseTableMetadata'), 0, 100), truncated: bool }),
  LakebaseMetrics: obj({
    database, observedAt: time, statsResetAt: nullable(time), trackCounts: bool,
    databaseSizeBytes: counter, connections: int(0), transactionsCommitted: counter, transactionsRolledBack: counter,
    blocksRead: counter, blocksHit: counter, rowsReturned: counter, rowsFetched: counter,
    rowsInserted: counter, rowsUpdated: counter, rowsDeleted: counter, tempFiles: counter, tempBytes: counter, deadlocks: counter,
    connectionActivity,
  }, ['connectionActivity']),
  LakebaseConnectionActivityHistory: obj({ window: activityWindow, items: arr(connectionActivity, 0, 2016) }),
};
const at = '2026-11-02T12:00:00Z';
const activitySample = { observedAt: at, total: 1, active: 0, idle: 1, idleInTransaction: 0, unclassified: 0, databaseLimit: null };
const project = { id: 'b1f0c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d', name: 'pedidos-app', resourceName: 'projects/b1f0c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d', pgVersion: '18', state: 'ready', message: null, dataApiEnabled: false, branchCount: 2,
  compute: { name: 'primary', state: 'ACTIVE', changedAt: at }, connection: { host: 'lakebase.example.invalid', port: 5432, database: 'lb_b1f0c2d45e6f4a7b', sslmode: 'require' },
  roles: [{ name: 'lb_b1f0c2d45e6f4a7b_owner', kind: 'no_login', identity: null }, { name: 'lb_b1f0c2d45e6f4a7b_u_0a1b2c3d4e5f', kind: 'oauth', identity: 'ana@example.invalid' }],
  owner: { subjectId: 'ana', displayName: 'ana@example.invalid' }, access: { canUse: true, canManage: true }, createdAt: at, updatedAt: at, revision: 1 };
const branchExample = { id: '7a1d3c5e-9b2f-4e68-a0c4-1d2e3f4a5b6c', name: 'dev', resourceName: 'projects/b1f0c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/branches/7a1d3c5e-9b2f-4e68-a0c4-1d2e3f4a5b6c', isDefault: false, parent: 'production',
  database: 'lb_b1f0c2d45e6f4a7b_b_7a1d3c5e9b2f', compute: { name: 'primary', state: 'ACTIVE', changedAt: at }, state: 'ACTIVE', message: null, origin: null, createdAt: at, revision: 1 };
export const examples = {
  LakebaseProjectCreateRequest: { name: 'pedidos-app', pgVersion: '18' },
  LakebaseRole: project.roles[0], LakebaseProject: project,
  LakebaseHost: { configured: true, pgVersion: '18', message: null },
  LakebaseProjectPage: { items: [project], host: { configured: true, pgVersion: '18', message: null } },
  LakebaseCredentialRequest: { role: 'oauth', branch: 'dev' },
  LakebaseBranchCreateRequest: { name: 'dev', parent: 'production' },
  LakebaseRestoreWindow: { restorableFrom: '2026-11-01T12:00:00Z', restorableTo: at, retentionDays: 7 },
  LakebaseBranch: branchExample,
  LakebaseBranchPage: { items: [{ ...branchExample, id: 'production', name: 'production', resourceName: 'projects/b1f0c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d/branches/production', isDefault: true, parent: null, database: 'lb_b1f0c2d45e6f4a7b' }, branchExample] },
  LakebaseCredential: { role: 'oauth', username: 'lb_b1f0c2d45e6f4a7b_u_0a1b2c3d4e5f', password: 'exemplo-de-token-sintetico-0000', expiresAt: '2026-11-02T13:00:00Z', host: 'lakebase.example.invalid', port: 5432, database: 'lb_b1f0c2d45e6f4a7b', sslmode: 'require' },
  LakebaseStatementRequest: { sql: 'SELECT 1 AS um' },
  LakebaseStatementResult: { results: [{ command: 'SELECT', rowCount: 1, columns: [{ name: 'um', type: 'int4' }], rows: [['1']], truncated: false }], durationMs: 3 },
  LakebaseColumnMetadata: { name: 'total', dataType: 'numeric(12,2)', position: 2, notNull: false },
  LakebaseTableMetadata: { schema: 'public', name: 'pedidos "atuais"\n2026', kind: 'table', columnCount: 1, columns: [{ name: 'id', dataType: 'integer', position: 1, notNull: true }], columnsTruncated: false, primaryKey: ['id'] },
  LakebaseRowWriteRequest: { op: 'update', key: { id: '1' }, values: { total: '12.5' } },
  LakebaseRowWriteResult: { op: 'update', rowCount: 1 },
  LakebaseDataApiRows: [{ id: '1', total: '12.50', note: null }],
  LakebaseTablePage: { database: 'lb_b1f0c2d45e6f4a7b', role: 'lb_b1f0c2d45e6f4a7b_owner', observedAt: at, items: [], truncated: false },
  LakebaseMetrics: { database: 'lb_b1f0c2d45e6f4a7b', observedAt: at, statsResetAt: null, trackCounts: true,
    databaseSizeBytes: '8388608', connections: 1, transactionsCommitted: '9007199254740993', transactionsRolledBack: '0',
    blocksRead: '2', blocksHit: '15', rowsReturned: '20', rowsFetched: '1', rowsInserted: '1', rowsUpdated: '0', rowsDeleted: '0', tempFiles: '0', tempBytes: '0', deadlocks: '0',
    connectionActivity: activitySample },
  LakebaseConnectionActivityHistory: { window: 'hour', items: [activitySample] },
};
export const rejected = [
  ...Object.keys(schemas).filter(k => schemas[k].required?.length).map(schema => ({ schema, name: schema + ': obrigatório', data: {} })),
  { schema: 'LakebaseProjectCreateRequest', name: 'versão sem suporte', data: { name: 'p', pgVersion: '15' } },
  { schema: 'LakebaseProjectCreateRequest', name: 'nome com quebra de linha', data: { name: 'a\nb' } },
  { schema: 'LakebaseCredentialRequest', name: 'papel desconhecido', data: { role: 'superuser' } },
  { schema: 'LakebaseStatementRequest', name: 'SQL vazio', data: { sql: '' } },
  { schema: 'LakebaseStatementRequest', name: 'branch com maiúscula', data: { sql: 'SELECT 1', branch: 'Dev' } },
  { schema: 'LakebaseBranchCreateRequest', name: 'nome com maiúscula', data: { name: 'Dev' } },
  { schema: 'LakebaseBranchCreateRequest', name: 'nome com espaço', data: { name: 'meu branch' } },
  { schema: 'LakebaseBranchCreateRequest', name: 'instante sem fuso UTC', data: { name: 'dev', parent: 'production', at: '2026-11-08T12:00:00-03:00' } },
  { schema: 'LakebaseBranchCreateRequest', name: 'instante sem hora', data: { name: 'dev', parent: 'production', at: '2026-11-08' } },
  { schema: 'LakebaseBranchCreateRequest', name: 'pai com maiúscula', data: { name: 'dev', parent: 'Dev' } },
  { schema: 'LakebaseRowWriteRequest', name: 'operação desconhecida', data: { op: 'truncate' } },
  { schema: 'LakebaseRowWriteRequest', name: 'valor não textual', data: { op: 'insert', values: { id: 1 } } },
  { schema: 'LakebaseDataApiRows', name: 'valor não textual', data: [{ id: 1 }] },
  { schema: 'LakebaseTablePage', name: 'metadados não transportam credenciais', data: { database: 'lb_b1f0c2d45e6f4a7b', role: 'lb_b1f0c2d45e6f4a7b_owner', observedAt: at, items: [], truncated: false, password: 'exemplo-que-nao-pode-sair' } },
  { schema: 'LakebaseColumnMetadata', name: 'identificador PostgreSQL com NUL', data: { name: 'x\u0000y', dataType: 'text', position: 1, notNull: false } },
  { schema: 'LakebaseMetrics', name: 'contador não arredonda para número JSON', data: { ...examples.LakebaseMetrics, transactionsCommitted: 9007199254740992 } },
  { schema: 'LakebaseMetrics', name: 'métricas não transportam SQL ou credencial', data: { ...examples.LakebaseMetrics, query: 'SELECT segredo', password: 'nao-pode-sair' } },
];
const g = 'dados';
export const endpoints = [
  ['get', '/v1/lakebase/projects', g, 'LakebaseProjectPage'],
  ['post', '/v1/lakebase/projects', g, 'LakebaseProject', 'LakebaseProjectCreateRequest'],
  ['get', '/v1/lakebase/projects/{id}', g, 'LakebaseProject'],
  ['delete', '/v1/lakebase/projects/{id}', g, 'LakebaseProject'],
  ['post', '/v1/lakebase/projects/{id}/suspend', g, 'LakebaseProject'],
  ['post', '/v1/lakebase/projects/{id}/start', g, 'LakebaseProject'],
  ['get', '/v1/lakebase/projects/{id}/branches', g, 'LakebaseBranchPage'],
  ['get', '/v1/lakebase/projects/{id}/restore-window', g, 'LakebaseRestoreWindow'],
  ['post', '/v1/lakebase/projects/{id}/branches', g, 'LakebaseBranch', 'LakebaseBranchCreateRequest'],
  ['get', '/v1/lakebase/projects/{id}/branches/{branchId}', g, 'LakebaseBranch'],
  ['delete', '/v1/lakebase/projects/{id}/branches/{branchId}', g, 'LakebaseBranch'],
  ['post', '/v1/lakebase/projects/{id}/branches/{branchId}/reset', g, 'LakebaseBranch'],
  ['post', '/v1/lakebase/projects/{id}/branches/{branchId}/start', g, 'LakebaseBranch'],
  ['post', '/v1/lakebase/projects/{id}/branches/{branchId}/suspend', g, 'LakebaseBranch'],
  ['post', '/v1/lakebase/projects/{id}/credentials', g, 'LakebaseCredential', 'LakebaseCredentialRequest'],
  ['post', '/v1/lakebase/projects/{id}/statements', g, 'LakebaseStatementResult', 'LakebaseStatementRequest'],
  ['get', '/v1/lakebase/projects/{id}/tables', g, 'LakebaseTablePage'],
  ['post', '/v1/lakebase/projects/{id}/tables/{schema}/{name}/rows', g, 'LakebaseRowWriteResult', 'LakebaseRowWriteRequest'],
  ['post', '/v1/lakebase/projects/{id}/data-api/enable', g, 'LakebaseProject'],
  ['post', '/v1/lakebase/projects/{id}/data-api/disable', g, 'LakebaseProject'],
  ['get', '/v1/lakebase/projects/{id}/data-api/{schema}/{table}', g, 'LakebaseDataApiRows'],
  ['get', '/v1/lakebase/projects/{id}/metrics', g, 'LakebaseMetrics'],
  ['get', '/v1/lakebase/projects/{id}/metrics/activity', g, 'LakebaseConnectionActivityHistory'],
];
export function decorateOperation(method, route, op) {
  if (!route.startsWith('/v1/lakebase/projects')) return;
  op['x-implementation-status'] = 'implemented';
  const drop = ['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'];
  op.parameters = (op.parameters ?? []).filter(p => !drop.includes(p.$ref));
  const ok = (description) => { op.responses['200'] = { ...(op.responses['201'] ?? op.responses['200'] ?? op.responses['204']), description }; delete op.responses['201']; delete op.responses['204']; };
  if (route === '/v1/lakebase/projects' && method === 'get') { op.description = 'Lists projects for which the caller has Can use or Can manage. Workspace administrators see all projects. Includes the connection status and version of the configured PostgreSQL server. Without a configured server, the response still lists projects and includes host.configured=false and a message.'; return; }
  if (route === '/v1/lakebase/projects' && method === 'post') {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    op.description = 'Creates the project database, an owner role with a password stored in the vault, and the production branch with primary compute ACTIVE. The creator receives Can manage. Requires workspace administrator privileges or the create rule for lakebase_project. The requested version must match the connected PostgreSQL server. A mismatch returns 422 with the available version. An unavailable server or locked vault returns 503 with a message.';
    return;
  }
  if (route === '/v1/lakebase/projects/{id}' && method === 'get') { op.description = 'Returns the project. Callers without Can use receive 404.'; return; }
  if (route.includes('/branches')) {
    const limit = ' Creating or resetting a branch briefly closes connections to the parent because PostgreSQL requires exclusive access to copy a database.';
    if (route.endsWith('/branches') && method === 'get') { op.description = 'Lists up to 10 branches per project, including production (the project database, marked isDefault, with the project compute state). Requires Can use. Inaccessible projects return 404. The response uses no-store. Audit event: lakebase.branch.read.'; return; }
    if (route.endsWith('/branches') && method === 'post') {
      op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
      op.responses['201'] = { ...(op.responses['201'] ?? op.responses['200']), description: 'Branch created from the current state of its parent.' };
      op.responses['202'] = { ...op.responses['201'], description: 'Point-in-time recovery accepted. The branch starts in CREATING and becomes ACTIVE or FAILED with a message when loading finishes. Poll GET .../branches/{branchId}.',
        headers: { ...op.responses['201'].headers, Location: { description: 'Branch monitor.', schema: { type: 'string', format: 'uri-reference' } } },
        links: { status: { operationId: 'get__v1_lakebase_projects_id_branches_branchId_', parameters: { id: '$request.path.id', branchId: '$response.body#/id' } } } };
      op.description = 'Copies the current data and schema of the parent branch into a separate database. Later writes to the parent are excluded. Set `parent` to production (default) or another branch name in the same project. A missing parent returns 404. Branch names must be unique within the project and contain 1 to 63 lowercase letters, digits, or hyphens. The name production is reserved. Requires Can manage, If-Match with the project revision (which advances), Idempotency-Key, and ACTIVE parent compute (otherwise 409). The project limit is 10 branches in total. Creating an eleventh returns 409. For point-in-time recovery (PITR), supply `at` in ISO 8601 UTC to copy the state of the parent at that time without modifying it. Requires Can manage and the same branch limit. A timestamp outside the range from restorableFrom through the latest archived instant returns 400. If the parent did not exist at `at`, the request returns 409. PITR returns 202 with the branch in CREATING state. Audit event: lakebase.branch.create.' + limit;
      return;
    }
    if (method === 'get') { op.description = 'Returns a project branch. The production branch is available through the list endpoint only. Use this route to monitor point-in-time recovery through CREATING, ACTIVE, or FAILED with a message. Requires Can use. Missing branches and inaccessible projects return 404. The response uses no-store.'; return; }
    if (method === 'delete') {
      op.parameters.push({ $ref: '#/components/parameters/IfMatch' });
      op.responses['204'] = { description: 'Branch deleted and database removed from the PostgreSQL server.' };
      op.description = 'Closes open connections and drops the branch database. Requires Can manage and If-Match with the branch revision. Deleting production returns 409. A branch with children returns 409 and the message "Delete its child branches first." Audit event: lakebase.branch.delete.';
      return;
    }
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    ok(route.endsWith('/reset') ? 'Branch reset to the current state of its parent.' : route.endsWith('/suspend') ? 'Branch compute suspended.' : 'Branch compute active.');
    if (route.endsWith('/reset')) op.description = 'Drops the branch database and replaces it with a fresh copy of its parent (production or another branch). All writes made to the branch are lost. Requires Can manage, If-Match with the branch revision, Idempotency-Key, and ACTIVE parent compute. Audit event: lakebase.branch.reset.' + limit;
    else op.description = (route.endsWith('/suspend') ? 'Suspends branch compute, closing existing connections and refusing new ones.' : 'Starts branch compute so the database accepts connections again.') + ' Production and other branches are unaffected. Requires Can manage, If-Match with the branch revision, and Idempotency-Key.';
    return;
  }
  if (route.endsWith('/restore-window') && method === 'get') {
    op.description = 'Returns the point-in-time recovery window (restorableFrom through restorableTo in UTC) and retention in days from the WAL archiving sidecar. Both timestamps are null when the sidecar or base backup is unavailable. Requires Can use. Audit event: lakebase.restore.window.';
    return;
  }
  if (route.endsWith('/tables') && method === 'get') {
    op.parameters.push({ name: 'branch', in: 'query', required: false, description: 'Branch to query. Defaults to production.', schema: branchName });
    op.description = 'Returns current metadata for up to 100 relations in user schemas and 100 columns per relation, indicating truncation. Runs a fixed read-only PostgreSQL catalog query as the owner role. Requires Can manage and ACTIVE compute. Accepts no SQL, reads no row contents, defaults, or comments, and returns no credentials. An inaccessible project or missing branch returns 404. Can use without Can manage returns 403. Suspended branch compute returns 409. No If-Match or Idempotency-Key is required.';
    return;
  }
  if (route.endsWith('/metrics') && method === 'get') {
    op.description = 'Returns cumulative PostgreSQL counters, size, and connection counts for this project database only. Runs a fixed READ ONLY query as the owner. Requires Can manage and ACTIVE compute. Bigint counters use exact decimal strings. The statsResetAt field can be null. Cumulative counters include the monitoring connection, but the optional activity sample excludes it. Accepts no SQL and returns no commands, identities, credentials, or global metrics. Uses no-store and requires neither If-Match nor Idempotency-Key.';
    return;
  }
  if (route.endsWith('/metrics/activity') && method === 'get') {
    op.parameters.push({ name: 'window', in: 'query', required: false, schema: { ...activityWindow, default: 'hour' } });
    op.description = 'Returns observed session counts for the project database over a rolling window of 1, 24, or 168 hours, sampled at most once every five minutes. Collection uses no owner credentials. Failures and suspension leave gaps. Earlier samples remain accessible during suspension. Requires Can manage. The response uses no-store and contains no SQL or individual session data.';
    return;
  }
  if (route === '/v1/lakebase/projects/{id}' && method === 'delete') {
    op.parameters.push({ $ref: '#/components/parameters/IfMatch' });
    op.responses['204'] = { description: 'Project database and roles removed from PostgreSQL and password revoked in the vault.' };
    op.description = 'Deletes the project through Settings > Delete project. Closes open connections, drops the database and project roles, and revokes the password in the vault. Requires Can manage and If-Match.';
    return;
  }
  if (route.includes('/data-api/') && method === 'get') {
    for (const [name, description] of [['select', 'Comma-separated columns, for example select=id,name. Defaults to all columns.'], ['order', 'Comma-separated sort keys in col.asc or col.desc form, optionally followed by .nullsfirst or .nullslast.'], ['limit', 'Rows per page, from 1 to 1000. Defaults to 100.'], ['offset', 'Rows to skip. Defaults to 0.']])
      op.parameters.push({ name, in: 'query', required: false, description, schema: { type: 'string' } });
    op.responses['200'] = { ...op.responses['200'], description: 'Rows as JSON objects with text values and explicit nulls. Content-Range uses start-end/total, with * as the total while more pages are available.' };
    op.description = 'Exposes a read-only subset of PostgREST for tables and views in the project database. Use column=operator.value filters with eq, neq, lt, lte, gt, gte, like, ilike (* is a wildcard), is (null, true, false), and in.(a,b,c). Repeated filters on the same column are combined with AND. The catalog validates schemas, tables, and columns. Unknown tables return 404 and unknown columns return 400. Access to pg_catalog and information_schema is blocked. Values are always parameterized. Requires Can use or Can manage. A disabled Data API or inactive compute returns 409. Each request runs in a READ ONLY transaction under the PostgreSQL role of the caller (SET LOCAL ROLE). Can use allows only columns authorized by GRANT and rows allowed by RLS. A table with no SELECT privilege on any column returns 404. An unauthorized column returns 403. Can manage acts as the project owner, as in Connect. The first read creates the user role without LOGIN or a password. Connect activates it later. If a page exceeds 8 MiB, the server returns fewer rows and Content-Range ends in /*. Writes are unavailable. The lakebase.data_api.read audit event excludes filters and values. No If-Match or Idempotency-Key is required.';
    return;
  }
  if (route.endsWith('/data-api/enable') || route.endsWith('/data-api/disable')) {
    const on = route.endsWith('/enable');
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    ok(on ? 'Data API enabled.' : 'Data API disabled.');
    op.description = (on ? 'Enables' : 'Disables') + ' REST reads for the project (dataApiEnabled). Requires Can manage, If-Match, and Idempotency-Key. Requesting the current state returns 409. Audit events are lakebase.data_api.enable and lakebase.data_api.disable.';
    return;
  }
  if (route.endsWith('/rows') && method === 'post') {
    op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    ok('One row written (rowCount 1).');
    op.description = 'In Tables > Preview, insert, update, or delete one row. PostgreSQL converts parameterized values to column types and accepts explicit nulls. Names are checked against the project database catalog. Tables without a primary key are read-only (409). Updates and deletes require the complete key and must affect exactly one row. No matching row returns 409. Requires Can manage (as in SQL Editor), ACTIVE compute, and Idempotency-Key. If-Match is unnecessary. The lakebase.rows.write audit event excludes values. PostgreSQL constraint and type errors return 422 with the database message.';
    return;
  }
  // POST on the project: Idempotency-Key and If-Match (project revision). The same repeated key does not run again.
  if (method === 'post') op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
  if (route.endsWith('/suspend') || route.endsWith('/start')) {
    const suspend = route.endsWith('/suspend');
    ok(suspend ? 'Compute suspended. The database closes existing connections and refuses new ones.' : 'Compute active. The database accepts connections again.');
    op.description = suspend ? 'Suspends compute, disables new connections to the project database (ALLOW_CONNECTIONS false), and closes existing connections. Requires Can manage and If-Match.' : 'Starts compute so the database accepts connections again. Requires Can manage and If-Match.';
    return;
  }
  if (route.endsWith('/credentials')) {
    ok('Connection credential returned once. Reusing the same Idempotency-Key returns 409 without reissuing the credential.');
    op.description = 'With Can use, role oauth issues a one-hour token for the PostgreSQL role of the caller (Copy OAuth token). A new token replaces the previous one. Users with Can manage connect as members of the owner role. The optional branch field selects the branch database, returned in database. A missing branch returns 404. Only users with Can manage may request role password to retrieve the owner password from the vault. Service accounts and delegated requests receive 403.';
    return;
  }
  if (route.endsWith('/statements')) {
    ok('Results in statement order, up to 1000 rows and 200 columns per statement. The truncated flag indicates omitted data. Reusing the same Idempotency-Key returns 409 without executing again.');
    op.description = 'Executes SQL in a transaction as the owner role using the password from the vault. The optional branch field selects the target database. Omit it or specify production to use the project database. Missing branches return 404. Requires Can manage and ACTIVE compute (409 when suspended). Execution times out after 30 seconds. PostgreSQL errors return 422 with the database message.';
  }
}
