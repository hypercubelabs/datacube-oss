// DAT-179 T7: Platform configuration on the real API. Pure builders and error mapping, checked against the v1 schemas by the tests.
// The secret travels only in the PUT and never comes back: the page keeps just `secretConfigured`.
export const GROUPS = ['tess_model', 'decision_api', 'email', 'connector'];

/** Same format checks the server makes (it stays the authority); returns the error code or null. */
export function validateValue(kind, raw) {
  const v = String(raw ?? '').trim();
  if (!v) return 'required';
  if (kind === 'url' && !/^https:\/\/[^\s/]+(\/\S*)?$|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/\S*)?$/.test(v)) return 'url';
  if (kind === 'number' && !(/^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 65535)) return 'number';
  if (kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return 'email';
  if (kind === 'secret' && /\s/.test(String(raw ?? ''))) return 'secret';
  if (v.length > 2048 && kind !== 'secret') return 'required';
  return null;
}
export function setBody(field, raw, expectedVersion) {
  const bad = validateValue(field.kind, raw);
  if (bad) throw Object.assign(new Error(bad), {pcCode: bad});
  return {value: field.kind === 'secret' ? String(raw) : String(raw).trim(), expectedVersion};
}
export const revokeBody = expectedVersion => ({expectedVersion});
export const rollbackBody = (toVersion, expectedVersion) => ({toVersion, expectedVersion});

/** Maps a refusal of the server to the code of the message the page shows. `op` is set | revoke | rollback. */
export function errorCode(error, op, field) {
  if (error?.pcCode) return error.pcCode;
  const status = error?.status;
  if (status === 403) return 'forbidden';
  if (status === 409 && error.code === 'revision_conflict') return 'conflict';
  if (status === 409) return field?.locked ? 'locked' : op === 'revoke' ? (field?.kind === 'secret' ? 'nosecret' : 'nothing') : op === 'rollback' ? 'revoked' : 'locked';
  if (status === 422) return op === 'set' && field?.kind === 'secret' ? 'credential' : 'invalid';
  if (status === 503) return 'unavailable';
  return 'other';
}
/** Secret revisions older than the newest one were revoked by the rotation; none is alive when the field has no key. */
export function markRevoked(items, secretConfigured) {
  let seenLive = false;
  return items.map(item => {
    if (!item.secretConfigured) return {...item, revoked: false};
    const revoked = !(secretConfigured && !seenLive);
    seenLive = true;
    return {...item, revoked};
  });
}
export const stamp = iso => (typeof iso === 'string' && iso.length >= 16 ? iso.slice(0, 16).replace('T', ' ') : '—');
