// Object Explorer search and filters in a type with more objects than the screen loads (MAX_SET): the server is the one that looks for, over the whole type.
// Without this, an object outside the loaded snippet would appear as "No result." The result goes again through the screen filters (dx-explore).
import {ontologyApi, objectRow} from './ontology-api.js';
import {appsApi} from './apps-api.js';
import {objectsQuery} from './apps-bodies.js';
import {handoffFilters} from './explorer-handoff.js';
import {formatNumber, t} from '../core/i18n.js';
import {realState, realObjects, realFound, setRealFound} from './dx-real.js';

/** How many objects the screen brings from a search. Above that it says there is more and asks to refine. */
export const MAX_FOUND = 1000;
const PAGE = 100, WAIT = 300;

/**
 * * The request that finds objects from this exploration on the server: {q} (GET /v1/objects) or {filters} (POST /v1/objects:query). What the server does
 * not filter is checked later on the screen: the order can bring more, never less. Nothing here narrows the guy on the server.
 */
export function foundRequest(serverType, st) {
  const q = String(st?.q ?? '').trim();
  if (q) return {q: q.slice(0, 256)};
  // objects:query "containers" differentiate capitals and the screen does not; text search does not differentiate, and property is checked later.
  const {filters} = handoffFilters(serverType, {filters: (st?.filters ?? []).filter(f => f.op !== 'contains')}, {target: 'quiver', max: 8});
  if (filters.length) return {filters};
  const text = (st?.filters ?? []).find(f => {
    const prop = serverType?.properties?.find(p => p.name === f.prop);
    return f.op === 'contains' && prop?.type === 'string' && prop.searchable !== false && String(f.value ?? '').trim();
  });
  return text ? {q: String(text.value).trim().slice(0, 256)} : null;
}
const keyOf = wanted => JSON.stringify(wanted);
const typeOf = typeId => realState.types.find(type => type.id === typeId);
/** The type has objects that are not on the screen (still coming up, above the limit, or the server counts more than you sent). */
export const isPartial = typeId => {
  const type = typeOf(typeId), {status, nextCursor, rows} = realObjects(typeId);
  return !!type && status === 'ready' && (!!nextCursor || type.objectCount > rows.length);
};

/** What the server found for this exploration, or null when it wasn't picked up there. */
export function foundFor(typeId, st) {
  const found = realFound(typeId);
  if (!found || !isPartial(typeId) || baseLoaded(typeId, st)) return null;
  const wanted = foundRequest(typeOf(typeId), st);
  return wanted && keyOf(wanted) === found.key ? found : null;
}
/** Saved list or Search around: the starting objects are all already on screen, and the rest of the type doesn't matter. */
function baseLoaded(typeId, st) {
  if (!st?.base?.ids?.length) return false;
  const loaded = new Set(realObjects(typeId).rows.map(r => r.__oid));
  return st.base.ids.every(id => loaded.has(id));
}
/** 'complete': screen lines are all existing; 'searching': the server still looks; 'more': only one part; 'error': the search failed. */
export function setStatus(typeId, st) {
  if (!isPartial(typeId) || baseLoaded(typeId, st)) return 'complete';
  const found = foundFor(typeId, st);
  if (!found) return foundRequest(typeOf(typeId), st) ? 'searching' : 'more';
  if (found.status === 'error') return 'error';
  return found.status === 'loading' ? 'searching' : found.nextCursor ? 'more' : 'complete';
}

/** Phrase of a set that is not the whole: the search found more than the screen brings, or the screen only has the first objects of the type. */
export function partialText(typeId, st) {
  const found = foundFor(typeId, st);
  return t(found ? 'explorer.moreMatches' : 'explorer.firstObjects', {count: formatNumber((found || realObjects(typeId)).rows.length)});
}

const running = new Map();
async function search(typeId, wanted, signal, onChange) {
  const key = keyOf(wanted), type = typeOf(typeId), rows = [];
  let cursor = null;
  do {
    let page;
    try {
      page = wanted.q ? await ontologyApi.objects({type: typeId, q: wanted.q, cursor: cursor || undefined, limit: PAGE, signal})
        : await appsApi.run('query', objectsQuery(type, {filters: wanted.filters, limit: PAGE, cursor}), {signal}).then(body => ({items: body.items.map(objectRow), nextCursor: body.page.nextCursor}));
    } catch (error) {
      if (signal.aborted) return;
      setRealFound(typeId, {key, rows, nextCursor: cursor, status: 'error', error});
      return onChange();
    }
    if (signal.aborted) return;
    rows.push(...page.items);
    cursor = page.nextCursor;
    setRealFound(typeId, {key, rows, nextCursor: cursor, status: cursor && rows.length < MAX_FOUND ? 'loading' : 'ready'});
    onChange();
  } while (cursor && rows.length < MAX_FOUND);
}
/** Ensures the search on the server for this exploration; waits for the person to stop typing and abandons the previous search. Returns the promise of the search. */
export function ensureFound(typeId, st, onChange) {
  const wanted = isPartial(typeId) ? foundRequest(typeOf(typeId), st) : null, key = wanted && keyOf(wanted), current = running.get(typeId);
  if (current && current.key === key) return current.promise;
  current?.controller.abort();
  running.delete(typeId);
  const last = realFound(typeId);
  if (!wanted || (last?.key === key && last.status !== 'loading')) return Promise.resolve();
  const controller = new AbortController(), entry = {key, controller};
  entry.promise = new Promise(resolve => setTimeout(resolve, WAIT))
    .then(() => controller.signal.aborted ? undefined : search(typeId, wanted, controller.signal, onChange))
    .finally(() => { if (running.get(typeId) === entry) running.delete(typeId); });
  running.set(typeId, entry);
  return entry.promise;
}
