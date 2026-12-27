// Settings › Advanced › Datacube (DAT-331): version of this installation, new version published and the administrator's update request.
// The update is the computer app (CLI): the button only records the order and returns a single-use ticket, which the app checks here.
import { bool, en, id, nullable, obj, str, time } from './common.mjs';
const version = { type: 'string', pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?$', maxLength: 64 };
const ticket = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' };
const action = en('check', 'update');
export const schemas = {
  InstallationUpdate: obj({
    version: str(128), managed: bool, latest: nullable(version), available: bool, checkedAt: nullable(time),
    notesUrl: nullable({ type: 'string', pattern: '^https://[^\\s"<>]+$', maxLength: 500 }),
    request: nullable(obj({ id, action, state: en('pending', 'claimed', 'expired'), createdAt: time })),
    run: nullable(obj({ from: version, to: version, state: en('running', 'done', 'failed', 'interrupted'), step: en('backup', 'download', 'restart', 'rollback'), rolledBack: bool, updatedAt: time })),
  }),
  InstallationUpdateRequest: obj({ action }),
  InstallationUpdateTicket: obj({ id, action, openUrl: { type: 'string', pattern: '^datacube://update\\?ticket=[A-Za-z0-9_-]{43}$' }, expiresAt: time }),
  InstallationUpdateClaimRequest: obj({ ticket }),
  InstallationUpdateClaim: obj({ id, action }),
};
const t = 'a'.repeat(43), at = '2026-12-24T12:00:00.000Z';
export const examples = {
  InstallationUpdate: { version: '0.5.6', managed: true, latest: '0.6.0', available: true, checkedAt: at, notesUrl: null, request: { id: 'update-a', action: 'update', state: 'claimed', createdAt: at }, run: { from: '0.5.6', to: '0.6.0', state: 'running', step: 'backup', rolledBack: false, updatedAt: at } },
  InstallationUpdateRequest: { action: 'update' },
  InstallationUpdateTicket: { id: 'update-a', action: 'update', openUrl: `datacube://update?ticket=${t}`, expiresAt: at },
  InstallationUpdateClaimRequest: { ticket: t },
  InstallationUpdateClaim: { id: 'update-a', action: 'update' },
};
export const rejected = [
  ...Object.keys(schemas).map(schema => ({ name: schema + ' recusa objeto vazio', schema, data: {} })),
  { name: 'InstallationUpdateRequest recusa outra ação', schema: 'InstallationUpdateRequest', data: { action: 'uninstall' } },
  { name: 'InstallationUpdateClaimRequest recusa bilhete curto', schema: 'InstallationUpdateClaimRequest', data: { ticket: 'abc' } },
];
export const endpoints = [
  ['get', '/v1/installation/update', 'operacao', 'InstallationUpdate'],
  ['post', '/v1/installation/update-requests', 'operacao', 'InstallationUpdateTicket', 'InstallationUpdateRequest'],
  ['post', '/v1/installation/update-requests/claim', 'operacao', 'InstallationUpdateClaim', 'InstallationUpdateClaimRequest'],
];
export function decorateOperation(method, path, operation) {
  if (!path.startsWith('/v1/installation/update')) return;
  if (path.endsWith('/claim')) {
    operation.security = [{}];
    operation.description = 'The Datacube desktop app claims the request without a session using the single-use ticket issued by the administrator. Tickets expire after five minutes. Unknown, expired, or previously used tickets return 404.';
    operation.parameters = (operation.parameters ?? []).filter(p => p.$ref !== '#/components/parameters/IdempotencyKey');
  } else operation.description = 'Requires a human session for the installation administrator (the administrator of the default workspace). Other callers receive 404.'
    + (method === 'post' ? ' Records the request and returns the URL that opens the Datacube app on this computer. Returns 409 if an update is in progress.' : '');
}
