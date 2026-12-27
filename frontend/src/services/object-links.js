// Unique address of the screen of an object: #/object/<type>/<key>, where the key is the value of the identifier property.
// The server id is <type>:<key> when the key fits literal in it (platform/ontology/src/ids.ts); key outside of
// this pattern turns hash and can only be addressed by the full id. Old addresses with full id continue to
// open (the object screen charger accepts both forms).
const LITERAL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,89}$/;

/** Key shown and used in address: removes the prefix <type>: from the server id; the id with hash becomes whole. */
export function objectKeyOf(typeId, objectIdOrKey) {
  const text = String(objectIdOrKey ?? ''), prefix = `${typeId}:`;
  if (text.startsWith(prefix) && LITERAL.test(text.slice(prefix.length))) return text.slice(prefix.length);
  return text;
}

export const objectHref = (typeId, objectIdOrKey) => `#/object/${encodeURIComponent(typeId)}/${encodeURIComponent(objectKeyOf(typeId, objectIdOrKey))}`;

/** Server id from what came at the address: the full id (old form) or the literal key. null: the key needs to be searched. */
export function objectIdFromParam(typeId, param) {
  const text = String(param ?? '');
  if (text.startsWith(`${typeId}:`)) return text;
  return LITERAL.test(text) ? `${typeId}:${text}` : null;
}
