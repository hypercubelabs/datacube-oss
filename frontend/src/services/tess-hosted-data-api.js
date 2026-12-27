// Which company data Tess may send to the cloud model the admin configured (Settings > Workspace admin > Advanced > Tess).
// GET/PUT /v1/tess/hosted-data-policy, admins only. By default everything the person can see may go; the admin blocks object types,
// datasets or the memory. The write is guarded by If-Match (the version read) and a stable Idempotency-Key.
import {phrase} from '../core/i18n.js';
import {request, change} from '../real/api.js';

export const HOSTED_KINDS = Object.freeze({'object-type': phrase('Object type'), dataset: phrase('Dataset'), memory: phrase('Memory'), connector: phrase('MCP server')});
export const HOSTED_MAX = 200, HOSTED_ID_MAX = 256;
const PATH = '/v1/tess/hosted-data-policy';

// The policy as the screen keeps it: a version and the blocked list ({kind, id?}).
export function policyOf(body) {
  if (!body || !Number.isInteger(body.version) || !Array.isArray(body.blocked)) throw new Error(phrase('The server returned an incompatible answer.'));
  const blocked = body.blocked.filter(item => item && item.kind in HOSTED_KINDS).map(item => item.kind === 'memory' ? {kind: 'memory'} : {kind: item.kind, id: String(item.id ?? '')});
  return {version: body.version, allowHostedData: body.allowHostedData !== false, blocked, updatedBy: body.updatedBy ?? null, updatedAt: body.updatedAt ?? null};
}
export const sameBlock = (a, b) => a.kind === b.kind && (a.id ?? '') === (b.id ?? '');
// What the screen checks before it writes; the server checks again. Returns the list unchanged or throws.
export function checkBlocked(blocked, add) {
  const next = add ? [...blocked, add] : blocked;
  if (add) {
    if (!(add.kind in HOSTED_KINDS)) throw new Error(phrase('Choose what to block.'));
    if (add.kind !== 'memory' && !String(add.id ?? '').trim()) throw new Error(phrase('Type the identifier to block.'));
    if (add.kind !== 'memory' && add.id.trim().length > HOSTED_ID_MAX) throw new Error(phrase`The identifier is limited to ${HOSTED_ID_MAX} characters.`);
  }
  if (next.length > HOSTED_MAX) throw new Error(phrase`At most ${HOSTED_MAX} items can be blocked.`);
  return next;
}
export function addBlock(blocked, kind, id) {
  const item = kind === 'memory' ? {kind} : {kind, id: String(id ?? '').trim()};
  checkBlocked(blocked, {...item, id: item.id ?? ''});
  if (blocked.some(other => sameBlock(other, item))) throw new Error(phrase('This item is already blocked.'));
  return [...blocked, item];
}
export const hostedBody = ({allowHostedData = true, blocked}) => ({allowHostedData: allowHostedData !== false, blocked: blocked.map(item => item.kind === 'memory' ? {kind: 'memory'} : {kind: item.kind, id: item.id})});
export const hostedEtag = version => `"${version}"`;
export const hostedLabel = item => item.kind === 'memory' ? phrase('All Tess memory') : item.id;
export const hostedError = error => error?.status === 409 ? phrase('Someone else changed this list. It was reloaded; review it and save again.')
  : error?.status === 403 ? phrase('Only a workspace admin can change this.')
  : error?.status === 400 ? phrase('The list was not accepted. Check the identifiers and try again.')
  : error?.message || phrase('The list was not saved.');

export const tessHostedDataApi = {
  async read(signal) { return policyOf((await request(PATH, {signal})).body); },
  async save(policy, version, signal) {
    return policyOf((await change(PATH, {method: 'PUT', body: hostedBody(policy), etag: hostedEtag(version), signal})).body);
  },
};
