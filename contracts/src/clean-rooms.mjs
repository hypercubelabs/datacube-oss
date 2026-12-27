// CAT-08 (DAT-248, slice 1): Clean Rooms of Catalog, as in the reference (Delta Sharing › Clean Rooms): definitive name, up to 10 employees
// with the same level of privilege, fixed network policy "restricted", assets (tables) whose metadata (name, type and columns) others see
// and the lines never. Here each contributor is a tenant of the installation, identified by the sharing identifier (the same format as Open Sharing).
// Slice 1: registration, employees, assets and audit. Slice 2: notebooks with versions, single executable and approval of all (without running). Run and read by the center come later.
import { arr, bool, en, id as workspaceIdentifier, int, nullable, obj, ref, str, time } from './common.mjs';

const uuid = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' };
const roomName = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$' };
const alias = { type: 'string', pattern: '^(?!central$)[a-z][a-z0-9_]{0,62}$' };
const sharingIdentifier = { type: 'string', pattern: '^local:[a-f0-9]{64}$' };
const code = { ...str(262144), description: 'Up to 262144 bytes in UTF-8 (not characters); without the NUL character.' };
const language = { type: 'string', enum: ['python', 'sql'] };
const nameId = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' };
const subject = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$' };
export const cleanRoomEventKinds = ['room_created', 'collaborator_invited', 'collaborator_accepted', 'collaborator_declined', 'collaborator_left', 'asset_added', 'asset_revised', 'asset_removed', 'owner_changed', 'room_deleted', 'room_expired', 'notebook_added', 'version_created', 'review_submitted', 'notebook_removed', 'auto_approval_changed', 'run_started', 'run_finished', 'run_canceled', 'run_output_expired'];

export const schemas = {
  CleanRoomInvitableWorkspace: obj({ workspaceId: workspaceIdentifier, name: str(200), sharingIdentifier }),
  CleanRoomContext: obj({ sharingIdentifier, workspaces: arr(ref('CleanRoomInvitableWorkspace'), 0, 50) }),
  CleanRoomColumn: obj({ name: str(256), type: str(64) }),
  CleanRoomCollaborator: obj({ alias, role: en('creator', 'collaborator'), state: en('invited', 'active'), sharingIdentifier, current: bool, createdAt: time, acceptedAt: nullable(time) }),
  CleanRoomAssetSource: obj({ catalog: nameId, schema: nameId, table: nameId, partition: nullable(obj({ column: nameId, value: str(256) })) }),
  CleanRoomAsset: obj({ id: uuid, alias, kind: en('table', 'view'), collaboratorAlias: alias, partitioned: bool, columns: arr(ref('CleanRoomColumn'), 1, 1000), revision: int(1), source: nullable(ref('CleanRoomAssetSource')), createdAt: time, updatedAt: time }),
  CleanRoomAssetPage: obj({ items: arr(ref('CleanRoomAsset'), 0, 1000) }),
  CleanRoom: obj({
    id: uuid, name: roomName, state: en('active', 'deleted'), networkPolicy: { const: 'restricted' }, ownerAlias: alias, ownerSubjectId: nullable(subject), creatorAlias: alias,
    collaborators: arr(ref('CleanRoomCollaborator'), 1, 10), revision: int(1), createdAt: time, updatedAt: time,
    access: obj({ canBrowse: bool, canModify: bool, canExecute: bool, canManage: bool }),
  }),
  CleanRoomPage: obj({ items: arr(ref('CleanRoom'), 0, 1000) }),
  CleanRoomInviteRequest: obj({ sharingIdentifier, alias }),
  CleanRoomCreateRequest: obj({ name: roomName, alias, collaborators: arr(ref('CleanRoomInviteRequest'), 0, 9) }, ['alias', 'collaborators']),
  CleanRoomUpdateRequest: obj({ name: roomName }),
  CleanRoomOwnerRequest: obj({ ownerAlias: alias, ownerSubjectId: subject }, ['ownerSubjectId']),
  CleanRoomAssetRequest: obj({ kind: en('table', 'view'), catalog: nameId, schema: nameId, table: nameId, alias, partition: obj({ column: nameId, value: str(256) }) }, ['alias', 'partition']),
  CleanRoomEvent: obj({ id: uuid, kind: en(...cleanRoomEventKinds), actorAlias: nullable(alias), actorSubjectId: nullable(subject), target: nullable(str(1024)), occurredAt: time }),
  CleanRoomEventPage: obj({ items: arr(ref('CleanRoomEvent'), 0, 1000) }),
  CleanRoomApproval: obj({ state: en('pending', 'approved', 'rejected', 'blocked'), required: arr(alias, 0, 10), approved: arr(alias, 0, 10), rejected: arr(alias, 0, 10), pending: arr(alias, 0, 10) }),
  CleanRoomNotebookReview: obj({ versionNo: int(1, 10), collaboratorAlias: alias, reviewNo: int(1), decision: en('approve', 'reject'), comment: nullable(str(2000)), auto: bool, createdAt: time }),
  CleanRoomNotebookReviewPage: obj({ items: arr(ref('CleanRoomNotebookReview'), 0, 1000) }),
  CleanRoomNotebookVersion: obj({ versionNo: int(1, 10), language: language, content: code, digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' }, executorAlias: alias, createdByAlias: alias, createdAt: time, current: bool, approval: ref('CleanRoomApproval'), reviews: arr(ref('CleanRoomNotebookReview'), 0, 1000) }),
  CleanRoomNotebookVersionPage: obj({ items: arr(ref('CleanRoomNotebookVersion'), 0, 10) }),
  CleanRoomNotebook: obj({ id: uuid, name: roomName, authorAlias: alias, currentVersion: int(1, 10), revision: int(1), createdAt: time, updatedAt: time, version: ref('CleanRoomNotebookVersion') }),
  CleanRoomNotebookSummary: obj({ id: uuid, name: roomName, authorAlias: alias, currentVersion: int(1, 10), revision: int(1), executorAlias: alias, language: language, digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' }, approval: ref('CleanRoomApproval'), createdAt: time, updatedAt: time }),
  CleanRoomNotebookPage: obj({ items: arr(ref('CleanRoomNotebookSummary'), 0, 1000) }),
  CleanRoomNotebookCreateRequest: obj({ name: roomName, language: language, content: code, executorAlias: alias }),
  CleanRoomNotebookVersionRequest: { ...obj({ language, content: code, executorAlias: alias }, ['language', 'content', 'executorAlias']), minProperties: 1 },
  CleanRoomReviewRequest: obj({ decision: en('approve', 'reject'), comment: { ...str(2000), description: 'Without the NUL character.' } }, ['comment']),
  CleanRoomAutoApprovalRequest: obj({ authorAlias: nullable(alias), runnerAlias: alias }, ['authorAlias']),
  CleanRoomAutoApproval: obj({ authorAlias: nullable(alias), runnerAlias: alias, createdAt: time }),
  CleanRoomAutoApprovalPage: obj({ items: arr(ref('CleanRoomAutoApproval'), 0, 1) }),
  CleanRoomRunAsset: obj({ alias, collaboratorAlias: alias, snapshotId: str(128), columns: arr(ref('CleanRoomColumn'), 1, 1000), partition: nullable(obj({ column: nameId, value: str(256) })) }),
  CleanRoomRun: obj({
    id: uuid, notebookId: uuid, notebookName: roomName, versionNo: int(1, 10), digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' }, executorAlias: alias,
    service: { const: 'system-clean-room' }, state: en('queued', 'running', 'succeeded', 'failed', 'canceled', 'expired'), outputReaders: { const: 'executor_and_owner' },
    expiresAt: time, createdAt: time, finishedAt: nullable(time),
    message: { ...nullable(str(200)), description: 'Fixed text by type of result (Completed, Canceled, Error on notebook...). Never loads text from engine or value of data.' },
    resultDigest: { ...nullable({ type: 'string', pattern: '^sha256:[a-f0-9]{64}$' }), description: 'Digest of the notebook result when run ends succeeded.' },
    assets: { ...nullable(arr(ref('CleanRoomRunAsset'), 0, 100)), description: 'Assets fixed at the time of admission. Only the tenant executor sees them; the other employees receive null.' },
  }),
  CleanRoomRunOutput: obj({ name: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' }, catalog: str(128), schema: str(128), table: str(64), fullName: str(320), rowCount: int(0), bytes: int(0), digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' }, createdAt: time, expiresAt: time }),
  CleanRoomRunOutputPage: obj({ items: arr(ref('CleanRoomRunOutput'), 0, 10) }),
  CleanRoomRunOutputRows: obj({ runId: uuid, name: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' }, digest: { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' }, previewTruncated: { type: 'boolean' }, columns: arr(ref('CleanRoomColumn'), 0, 1000), rows: arr(arr(ref('TypedValue'), 0, 1000), 0, 1000), page: obj({ nextCursor: nullable(str(32)), limit: int(1, 1000) }) }),
  CleanRoomRunResult: obj({ runId: uuid, digest: nullable({ type: 'string', pattern: '^sha256:[a-f0-9]{64}$' }), columns: arr(ref('CleanRoomColumn'), 0, 1000), rows: arr(arr(ref('TypedValue'), 0, 1000), 0, 1000), page: obj({ nextCursor: nullable(str(32)), limit: int(1, 1000) }) }),
  CleanRoomRunPage: obj({ items: arr(ref('CleanRoomRun'), 0, 1000) }),
  CleanRoomRunRequest: obj({ versionNo: int(1, 10) }),
};

const at = '2026-11-08T00:00:00Z', id = '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a10', identifier = 'local:' + 'a'.repeat(64);
const columns = [{ name: 'id', type: 'integer' }, { name: 'region', type: 'string' }];
const collaborator = { alias: 'creator', role: 'creator', state: 'active', sharingIdentifier: identifier, current: true, createdAt: at, acceptedAt: at };
const asset = { id: '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a11', alias: 'sales', kind: 'table', collaboratorAlias: 'creator', partitioned: false, columns, revision: 1, source: { catalog: 'lake', schema: 'bronze', table: 'sales', partition: null }, createdAt: at, updatedAt: at };
const room = { id, name: 'retail_audience', state: 'active', networkPolicy: 'restricted', ownerAlias: 'creator', ownerSubjectId: 'ana', creatorAlias: 'creator', collaborators: [collaborator], revision: 1, createdAt: at, updatedAt: at, access: { canBrowse: true, canModify: true, canExecute: true, canManage: true } };
const event = { id: '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a12', kind: 'room_created', actorAlias: 'creator', actorSubjectId: 'ana', target: null, occurredAt: at };
const approval = { state: 'pending', required: ['partner'], approved: [], rejected: [], pending: ['partner'] };
const review = { versionNo: 1, collaboratorAlias: 'partner', reviewNo: 1, decision: 'approve', comment: 'Revisado, sem colunas sensíveis.', auto: false, createdAt: at };
const nbVersion = { versionNo: 1, language: 'sql', content: 'SELECT region, count(*) FROM creator.sales GROUP BY region', digest: 'sha256:' + 'c'.repeat(64), executorAlias: 'partner', createdByAlias: 'creator', createdAt: at, current: true, approval, reviews: [review] };
const notebook = { id: '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a13', name: 'regional_count', authorAlias: 'creator', currentVersion: 1, revision: 1, createdAt: at, updatedAt: at, version: nbVersion };
const notebookSummary = { id: notebook.id, name: notebook.name, authorAlias: 'creator', currentVersion: 1, revision: 1, executorAlias: 'partner', language: 'sql', digest: nbVersion.digest, approval, createdAt: at, updatedAt: at };
const runAsset = { alias: 'sales', collaboratorAlias: 'creator', snapshotId: 'snap-0001', columns, partition: null };
const run = { id: '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a14', notebookId: '0193a8a0-7b1c-7c2e-9d11-5a0e5e0f2a13', notebookName: 'regional_count', versionNo: 1, digest: 'sha256:' + 'c'.repeat(64), executorAlias: 'partner', service: 'system-clean-room', state: 'queued', outputReaders: 'executor_and_owner', expiresAt: '2026-12-08T00:00:00Z', createdAt: at, finishedAt: null, message: null, resultDigest: null, assets: [runAsset] };
const autoApproval = { authorAlias: null, runnerAlias: 'partner', createdAt: at };
export const examples = {
  CleanRoomRunAsset: runAsset,
  CleanRoomRun: run,
  CleanRoomRunPage: { items: [run] },
  CleanRoomRunOutput: { name: 'resumo', catalog: 'sala_output', schema: 'run_0193a8a07b1c7c2e9d115a0e5e0f2a14', table: 'resumo', fullName: 'sala_output.run_0193a8a07b1c7c2e9d115a0e5e0f2a14.resumo', rowCount: 3, bytes: 512, digest: 'sha256:' + 'e'.repeat(64), createdAt: at, expiresAt: '2026-12-08T00:00:00Z' },
  CleanRoomRunOutputPage: { items: [{ name: 'resumo', catalog: 'sala_output', schema: 'run_0193a8a07b1c7c2e9d115a0e5e0f2a14', table: 'resumo', fullName: 'sala_output.run_0193a8a07b1c7c2e9d115a0e5e0f2a14.resumo', rowCount: 3, bytes: 512, digest: 'sha256:' + 'e'.repeat(64), createdAt: at, expiresAt: '2026-12-08T00:00:00Z' }] },
  CleanRoomRunOutputRows: { runId: run.id, name: 'resumo', digest: 'sha256:' + 'e'.repeat(64), previewTruncated: false, columns: [{ name: 'region', type: 'string' }, { name: 'total', type: 'integer' }], rows: [[{ type: 'string', value: 'sul' }, { type: 'integer', value: '17' }]], page: { nextCursor: null, limit: 100 } },
  CleanRoomRunResult: { runId: run.id, digest: 'sha256:' + 'd'.repeat(64), columns: [{ name: 'n', type: 'integer' }], rows: [[{ type: 'integer', value: '3' }]], page: { nextCursor: null, limit: 100 } },
  CleanRoomRunRequest: { versionNo: 1 },
  CleanRoomApproval: approval,
  CleanRoomNotebookReview: review,
  CleanRoomNotebookReviewPage: { items: [review] },
  CleanRoomNotebookVersion: nbVersion,
  CleanRoomNotebookVersionPage: { items: [nbVersion] },
  CleanRoomNotebook: notebook,
  CleanRoomNotebookSummary: notebookSummary,
  CleanRoomNotebookPage: { items: [notebookSummary] },
  CleanRoomNotebookCreateRequest: { name: notebook.name, language: 'sql', content: nbVersion.content, executorAlias: 'partner' },
  CleanRoomNotebookVersionRequest: { executorAlias: 'creator' },
  CleanRoomReviewRequest: { decision: 'approve', comment: 'Revisado.' },
  CleanRoomAutoApprovalRequest: { authorAlias: null, runnerAlias: 'partner' },
  CleanRoomAutoApproval: autoApproval,
  CleanRoomAutoApprovalPage: { items: [autoApproval] },
  CleanRoomInvitableWorkspace: { workspaceId: 'ws-two', name: 'Second', sharingIdentifier: 'local:' + 'c'.repeat(64) },
  CleanRoomContext: { sharingIdentifier: identifier, workspaces: [{ workspaceId: 'ws-two', name: 'Second', sharingIdentifier: 'local:' + 'c'.repeat(64) }] },
  CleanRoomColumn: columns[0],
  CleanRoomCollaborator: collaborator,
  CleanRoomAssetSource: asset.source,
  CleanRoomAsset: asset,
  CleanRoomAssetPage: { items: [asset] },
  CleanRoom: room,
  CleanRoomPage: { items: [room] },
  CleanRoomInviteRequest: { sharingIdentifier: 'local:' + 'b'.repeat(64), alias: 'partner' },
  CleanRoomCreateRequest: { name: room.name, alias: 'creator', collaborators: [{ sharingIdentifier: 'local:' + 'b'.repeat(64), alias: 'partner' }] },
  CleanRoomUpdateRequest: { name: room.name },
  CleanRoomOwnerRequest: { ownerAlias: 'partner' },
  CleanRoomAssetRequest: { kind: 'table', catalog: 'lake', schema: 'bronze', table: 'sales', alias: 'sales' },
  CleanRoomEvent: event,
  CleanRoomEventPage: { items: [event] },
};
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ schema, name: schema + ' obrigatório', data: {} })),
  { schema: 'CleanRoomCreateRequest', name: 'alias central é reservado', data: { name: 'room', alias: 'central' } },
  { schema: 'CleanRoomInviteRequest', name: 'identificador fora do formato', data: { sharingIdentifier: 'tenant-b', alias: 'partner' } },
  { schema: 'CleanRoom', name: 'política de rede fixa', data: { ...room, networkPolicy: 'open' } },
  { schema: 'CleanRoomAsset', name: 'metadados não entregam linhas', data: { ...asset, rows: [[1, 'sul']] } },
  { schema: 'CleanRoomNotebookCreateRequest', name: 'linguagem desconhecida', data: { name: 'nb', language: 'scala', content: 'x', executorAlias: 'partner' } },
  { schema: 'CleanRoomRun', name: 'a saída é só do executor', data: { ...run, outputReaders: 'all' } },
  { schema: 'CleanRoomRunRequest', name: 'versão máxima é 10', data: { versionNo: 11 } },
  { schema: 'CleanRoomReviewRequest', name: 'decisão inválida', data: { decision: 'maybe' } },
  { schema: 'CleanRoomNotebookVersion', name: 'a versão máxima é 10', data: { ...nbVersion, versionNo: 11 } },
];
export const endpoints = [
  ['get', '/v1/clean-rooms/context', 'dados', 'CleanRoomContext'],
  ['get', '/v1/clean-rooms', 'dados', 'CleanRoomPage'],
  ['post', '/v1/clean-rooms', 'dados', 'CleanRoom', 'CleanRoomCreateRequest'],
  ['get', '/v1/clean-rooms/{roomId}', 'dados', 'CleanRoom'],
  ['patch', '/v1/clean-rooms/{roomId}', 'dados', 'CleanRoom', 'CleanRoomUpdateRequest'],
  ['delete', '/v1/clean-rooms/{roomId}', 'dados', 'CleanRoom'],
  ['put', '/v1/clean-rooms/{roomId}/owner', 'dados', 'CleanRoom', 'CleanRoomOwnerRequest'],
  ['post', '/v1/clean-rooms/{roomId}/collaborators', 'dados', 'CleanRoomCollaborator', 'CleanRoomInviteRequest'],
  ['post', '/v1/clean-rooms/{roomId}/accept', 'dados', 'CleanRoom'],
  ['post', '/v1/clean-rooms/{roomId}/leave', 'dados', 'CleanRoom'],
  ['get', '/v1/clean-rooms/{roomId}/assets', 'dados', 'CleanRoomAssetPage'],
  ['post', '/v1/clean-rooms/{roomId}/assets', 'dados', 'CleanRoomAsset', 'CleanRoomAssetRequest'],
  ['put', '/v1/clean-rooms/{roomId}/assets/{assetId}', 'dados', 'CleanRoomAsset'],
  ['delete', '/v1/clean-rooms/{roomId}/assets/{assetId}', 'dados', 'CleanRoomAsset'],
  ['get', '/v1/clean-rooms/{roomId}/events', 'dados', 'CleanRoomEventPage'],
  ['get', '/v1/clean-rooms/{roomId}/notebooks', 'dados', 'CleanRoomNotebookPage'],
  ['post', '/v1/clean-rooms/{roomId}/notebooks', 'dados', 'CleanRoomNotebook', 'CleanRoomNotebookCreateRequest'],
  ['get', '/v1/clean-rooms/{roomId}/notebooks/{notebookId}', 'dados', 'CleanRoomNotebook'],
  ['delete', '/v1/clean-rooms/{roomId}/notebooks/{notebookId}', 'dados', 'CleanRoomNotebook'],
  ['get', '/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions', 'dados', 'CleanRoomNotebookVersionPage'],
  ['post', '/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions', 'dados', 'CleanRoomNotebook', 'CleanRoomNotebookVersionRequest'],
  ['get', '/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions/{versionNo}', 'dados', 'CleanRoomNotebookVersion'],
  ['get', '/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions/{versionNo}/reviews', 'dados', 'CleanRoomNotebookReviewPage'],
  ['post', '/v1/clean-rooms/{roomId}/notebooks/{notebookId}/versions/{versionNo}/reviews', 'dados', 'CleanRoomNotebookVersion', 'CleanRoomReviewRequest'],
  ['get', '/v1/clean-rooms/{roomId}/runs', 'dados', 'CleanRoomRunPage'],
  ['get', '/v1/clean-rooms/{roomId}/runs/{runId}', 'dados', 'CleanRoomRun'],
  ['get', '/v1/clean-rooms/{roomId}/runs/{runId}/result', 'dados', 'CleanRoomRunResult'],
  ['get', '/v1/clean-rooms/{roomId}/runs/{runId}/outputs', 'dados', 'CleanRoomRunOutputPage'],
  ['get', '/v1/clean-rooms/{roomId}/runs/{runId}/outputs/{tableName}/preview', 'dados', 'CleanRoomRunOutputRows'],
  ['post', '/v1/clean-rooms/{roomId}/runs/{runId}/cancel', 'dados', 'CleanRoomRun'],
  ['post', '/v1/clean-rooms/{roomId}/notebooks/{notebookId}/runs', 'dados', 'CleanRoomRun', 'CleanRoomRunRequest'],
  ['get', '/v1/clean-rooms/{roomId}/auto-approval', 'dados', 'CleanRoomAutoApprovalPage'],
  ['put', '/v1/clean-rooms/{roomId}/auto-approval', 'dados', 'CleanRoomAutoApproval', 'CleanRoomAutoApprovalRequest'],
  ['delete', '/v1/clean-rooms/{roomId}/auto-approval', 'dados', 'CleanRoomAutoApproval'],
];
export function decorateOperation(method, path, op) {
  if (!path.startsWith('/v1/clean-rooms')) return;
  op['x-implementation-status'] = 'implemented';
  op.parameters = (op.parameters ?? []).filter(p => !['#/components/parameters/IfMatch', '#/components/parameters/IdempotencyKey'].includes(p.$ref));
  for (const parameter of op.parameters) if (parameter.name === 'roomId' || parameter.name === 'assetId' || parameter.name === 'notebookId' || parameter.name === 'runId') parameter.schema = uuid;
  for (const parameter of op.parameters) if (parameter.name === 'versionNo') parameter.schema = { type: 'integer', minimum: 1, maximum: 10 };
  for (const parameter of op.parameters) if (parameter.name === 'tableName') parameter.schema = { type: 'string', pattern: '^[a-z][a-z0-9_]{0,39}$' };
  if (path.endsWith('/result') || path.endsWith('/preview')) op.parameters.push({ name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 1000 } }, { name: 'cursor', in: 'query', required: false, schema: { type: 'string', maxLength: 32 } });
  if (method !== 'get') op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
  const ifMatch = method === 'patch' || method === 'delete' || path.endsWith('/owner') || path.includes('/assets/') || (path.includes('/notebooks/') && (method === 'delete' || (method === 'post' && path.endsWith('/versions'))));
  if (ifMatch) op.parameters.push({ $ref: '#/components/parameters/IfMatch' });
  const created = method === 'post' && !path.endsWith('/accept') && !path.endsWith('/leave') && !path.endsWith('/cancel');
  if (path.endsWith('/leave')) {
    op.responses['204'] = { description: 'The guest refused or the collaborator left; his assets were erased and the vision ended on time.' }; delete op.responses['200']; delete op.responses['201'];
  } else if (method === 'delete' && path.includes('/notebooks/')) {
    op.responses['204'] = { description: 'Notebook taken from the clean room, with versions and revisions.' }; delete op.responses['200']; delete op.responses['201'];
  } else if (method === 'delete' && path.endsWith('/auto-approval')) {
    op.responses['204'] = { description: 'auto-aprova rule of the employee removed.' }; delete op.responses['200']; delete op.responses['201'];
  } else if (method === 'delete' && !path.includes('/assets/')) {
    op.responses['204'] = { description: 'Clean room deleted. The record and audit trail are retained.' }; delete op.responses['200']; delete op.responses['201'];
  } else if (method === 'delete') {
    op.responses['204'] = { description: 'Asset removed from the clean room.' }; delete op.responses['200']; delete op.responses['201'];
  } else if (method === 'post' && path.endsWith('/runs')) {
    op.responses['202'] = { ...(op.responses['201'] ?? op.responses['200']), description: 'Run accepted and queued for the designated executor.', headers: { Location: { description: 'Run monitor.', schema: { type: 'string', format: 'uri-reference' } } }, links: { status: { operationId: 'get__v1_clean_rooms_roomId_runs_runId_', parameters: { roomId: '$request.path.roomId', runId: '$response.body#/id' } } } }; delete op.responses['201']; delete op.responses['200'];
  } else if (!created) {
    op.responses['200'] = { ...(op.responses['201'] ?? op.responses['200']), description: 'Current status, after authorization.' }; delete op.responses['201'];
  }
  const runNote = ' Run admission (phase 3a). POST /notebooks/{id}/runs with an Idempotency-Key and versionNo in the body admits a run for an approved notebook and returns 202 with state queued. The database locks the room and checks all requirements in a single transaction. The room must be active and versionNo must match the current version (409). Approval is recalculated using current active collaborators. An unapproved version returns 409. If the other collaborator left and only the author remains, no other reviewer is available and the version counts as approved. The caller must be a person from the executing tenant with EXECUTE CLEAN ROOM TASK. Other active collaborators receive 403. All assets must still exist, and each notebook is limited to one active run (409). The run belongs to the executing tenant and delegates execution to system-clean-room. The run_started audit event records both the executor and the service. The run pins the alias, current snapshot, and columns of each asset contributed by all collaborators. Only the executor sees this list. Other collaborators receive null for assets and can see the run state, version, digest, executor, and expiration. Cross-tenant reads in phase 3b are restricted to this list. POST /runs/{id}/cancel cancels a queued run. Runs expire after 30 days (expiresAt), with one run_output_expired event per run in phase 3c. A run can produce up to 10 output tables. By default, the executor and clean room owner can read the outputs. Shared output is unavailable. This layer relies on unanimous approval, limits, and auditing to control disclosure. It does NOT anonymize or filter output. Execution (phase 3b). The system-clean-room service submits a standard delegated run under the executing tenant, using its budget and pool, a network-isolated sandbox, and a read-only root filesystem. Reads use the session of the tenant that OWNS each asset and are limited to the pinned dataset and snapshot pairs, columns, and partition. The executor receives no credentials or permissions for another tenant’s dataset. Python uses read_dataset(alias) or a qualified name such as "collaborator.alias". SQL exposes each asset as collaborator.alias in DuckDB, without file access, network access, or ATTACH. Before execution the dispatcher verifies that the version remains current and approved, the run is active, and each pinned asset still belongs to the room. Any change causes the run to fail closed. The state (queued, running, succeeded, failed, canceled) tracks the actual run. The message field contains fixed text and resultDigest contains the result digest. GET /runs/{runId}/result returns a paginated SQL preview to the executor only (limit up to 1000, cursor). Other collaborators and outsiders receive 404. Cancellation by the executor or owner also cancels the underlying run. Leaving a room, removing an asset or notebook, or deleting the room cancels affected runs and emits run_canceled. Output tables and retention (phase 3c). Python notebooks write a list of dictionaries with write_output(name, rows). Each run may write up to 10 tables with lowercase names of up to 40 characters. Volumes, views, and replacement are unsupported. Tables reside in the executing tenant under the <room>_output catalog in a new schema per run (run_<id>). If that catalog name already belongs to another owner in the executor workspace, the catalog is <room>_<8 hex digits of the room ID>_output. The executor reads through the standard Catalog. The current room owner also has read access and manages output tables by default. Other collaborators cannot even list them. Owners in another tenant use the room routes without requiring a policy or catalog in their own tenant. GET /runs/{runId}/outputs lists table names, row counts, bytes, and digests. GET /runs/{runId}/outputs/{table}/preview?limit=&cursor= returns paginated rows with a maximum limit of 1000. A database function verifies the active room, current owner, and run membership and audits the read. These endpoints allow the person who executed the run and the current owner with MANAGE. Everyone else receives 404. The dispatcher copies the first 1000 rows at publication for preview. The preview is deleted with the table. Ownership transfer grants access to the new owner and removes access from the former owner. SQL currently supports previews only. When the 30-day retention period ends (expiresAt), a job revokes policies, deletes tables, physical files (Parquet and Polaris), the schema, and any now-empty catalog, emits run_output_expired, and marks the run expired. Canceling a run or deleting a room removes outputs immediately when the executor initiates the request. Otherwise the next cleanup cycle removes them. The job runs every 60 seconds, so deleting a room as an owner in another tenant can leave outputs for up to one cycle. The run_finished event records the name, row count, and digest prefix per table. Row counts come from the Parquet file. A mismatch with the count declared by the notebook causes output rejection.';
  const notebookNote = ' Notebooks (phase 2, without execution). Any active collaborator with MODIFY CLEAN ROOM can add a notebook and designate one active collaborator as executor. Every other active collaborator except the author must approve the exact version (approval.state approved). Any rejection marks the version rejected. An author who rejects their own version must approve it again. Editing the content or changing the executor creates a version through POST /versions with If-Match for the notebook revision and clears approvals. Only the latest version can be reviewed. Limits are 10 versions per notebook (422) and 10 approval reviews per collaborator per version (422). Rejection is never blocked. Only active collaborators can read the code for review. Others receive 404. Only the author or owner can delete a notebook. The /auto-approval rule requires MANAGE and approves future versions on behalf of a collaborator when the designated executor matches and the author is either the configured author or any author if permitted. Events include notebook_added, version_created, review_submitted, notebook_removed, and auto_approval_changed.';
  op.description = 'Clean Rooms connect tenants on the same installation. Names are permanent. A PATCH that changes the name returns 409. Each collaborator is a tenant identified by its sharing identifier. Up to 10 collaborators can participate at the same level. Membership is fixed at creation. Only the initial POST can invite collaborators, and POST /collaborators returns 409. Until acceptance, an invitee sees only basic room details and its own invitation. An invitee can decline or, after joining, leave via POST /leave, losing visibility and removing its assets. Only the owning tenant can delete the room or transfer ownership. Other callers receive 403. The owner cannot leave. Deletion revokes the owner permission and removes assets, origins, and collaborators. The contract defines room_expired but has no trigger yet. Network policy is always restricted. Nonparticipants receive 404. Collaborators see only the names, types, and columns of other tenants’ assets, never rows or origins. Only the tenant that owns an asset can add it, and the caller must have SELECT on its table. If-Match uses the room revision or the asset revision on asset routes. Each tenant grants MANAGE, MODIFY CLEAN ROOM, EXECUTE CLEAN ROOM TASK, and BROWSE on its own access.' + notebookNote + runNote;
}
