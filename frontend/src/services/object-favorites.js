// Object Bookmarks (DAT-248, OBJ-05): The object page star and the "Favorites" item of the Lists menu read and record the
// person's bookmarks on the server, by the same mechanism as the other screens (fundacao.user_activity):
//   GET /v1/favorites?kind=object the favorite objects that the person still reads (title and type come from server)
//   PUT/DELETE /v1/favorites/object/{id} mark and deselect (dempotent)
// Nothing stays in the browser: the list is reread to each open object page and only changes after the server response.
import {phrase} from '../core/i18n.js';
import {request, pagePath, segment} from '../real/api.js';

const MAX_PAGES = 10;
const state = {status: 'idle', items: [], error: '', busy: new Set(), generation: 0};
export const objectFavorites = state;
const typeOf = id => String(id).split(':')[0];
const entry = item => ({id: item.resource.id, type: typeOf(item.resource.id), title: item.title || item.resource.id, typeName: item.path || typeOf(item.resource.id)});

export async function loadObjectFavorites(signal) {
  const generation = ++state.generation;
  state.status = 'loading'; state.error = '';
  try {
    const items = [];
    let cursor = null;
    for (let n = 0; n < MAX_PAGES; n++) {
      const {body} = await request(pagePath('/v1/favorites', cursor, 100) + '&kind=object', {signal});
      if (!body || !Array.isArray(body.items)) throw new Error(phrase('The server returned an incompatible favorites page.'));
      items.push(...body.items.filter(item => item?.resource?.kind === 'object'));
      cursor = typeof body.nextCursor === 'string' ? body.nextCursor : null;
      if (!cursor) break;
    }
    if (signal?.aborted || generation !== state.generation) return;
    state.items = items.map(entry); state.status = 'ready';
  } catch (error) {
    if (signal?.aborted || generation !== state.generation) return;
    state.status = 'error'; state.error = error?.message || phrase('Favorites could not be loaded.');
  }
}
export const isObjectFavorite = id => state.items.some(item => item.id === id);
export const objectFavoriteBusy = id => state.busy.has(id);
/** Mark (on) or uncheck the object on the server; the local list changes only with the answer. Launch API error. */
export async function setObjectFavorite(id, on) {
  if (state.busy.has(id)) return false;
  state.busy.add(id);
  try {
    const {body} = await request(`/v1/favorites/object/${segment(String(id))}`, {method: on ? 'PUT' : 'DELETE'});
    const rest = state.items.filter(item => item.id !== id);
    state.items = on && body?.resource?.id === id ? [entry(body), ...rest] : on ? state.items : rest;
    return true;
  } finally { state.busy.delete(id); }
}
