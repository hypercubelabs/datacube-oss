// Finds the object that the address #/object/<type>/<key> names. The key usually gives the server id; when it does not give (key with hash, or
// Primary key of the type just changed and the object still has the old id), the object is searched for by the identifier property.
import {phrase} from '../core/i18n.js';
import {objectsQuery} from './apps-bodies.js';
import {objectIdFromParam} from './object-links.js';

const notFound = removed => Object.assign(new Error(removed ? phrase('This object was deleted.') : phrase('This object was not found.')), {status: 404});

/** The request that seeks the key, or null when it does not fit the type of property: an address prior to the key exchange. */
function byKey(type, key) {
  if (!type || key === '') return null;
  try { return objectsQuery(type, {filters: [{property: type.identifier, operator: 'eq', value: key}], limit: 1}); }
  catch { return null; }
}

/** `known`: object id that the screen already has with this key. `read(id)` reads an object and `query(corpo)` returns the id of the first find, or null. */
export async function findObjectRecord({type, typeId, key, known = null}, {read, query}) {
  const direct = known || objectIdFromParam(typeId, key);
  let removed = false;
  if (direct) {
    try {
      const record = await read(direct);
      if (record?.state !== 'tombstone') return record;
      removed = true;
    }
    catch (error) { if (error?.status !== 404) throw error; }
  }
  const body = byKey(type, key), found = body && await query(body);
  if (!found || found === direct) throw notFound(removed);
  return read(found);
}
