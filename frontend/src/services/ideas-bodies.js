// Ideas Workspace Portal (DAT-248 E6-20, SET-19): bodies and filters that the screen sends to /v1/ideas. Pure functions, tested against the v1 contract.
export const IDEA_STATES = Object.freeze(['needs_review', 'future_consideration', 'planned', 'shipped', 'will_not_implement', 'already_exists']);
// The last three close the vote (the server refuses to vote on them).
export const CLOSED_STATES = Object.freeze(['shipped', 'will_not_implement', 'already_exists']);
export const IDEA_SORTS = Object.freeze(['trending', 'popular', 'recent']);
export const IDEA_MINE = Object.freeze(['ideas', 'votes']);

export function ideaBody({title, description} = {}) {
  const t = String(title ?? '').trim(), d = String(description ?? '').trim();
  if (t.length < 3 || t.length > 200) throw new Error('ideas.titleInvalid');
  if (d.length > 10000) throw new Error('ideas.descriptionInvalid');
  return d ? {title: t, description: d} : {title: t};
}
export function stateBody(state) {
  if (!IDEA_STATES.includes(state)) throw new Error('ideas.stateInvalid');
  return {state};
}
/** Filters from the list -> query string of GET /v1/ideas (only what has value and is accepted by the server). */
export function ideasQuery({sort = 'trending', state = '', mine = '', q = '', cursor = null, limit = 50} = {}) {
  const params = new URLSearchParams({limit: String(limit), sort: IDEA_SORTS.includes(sort) ? sort : 'trending'});
  if (IDEA_STATES.includes(state)) params.set('state', state);
  if (IDEA_MINE.includes(mine)) params.set('mine', mine);
  const text = String(q ?? '').trim().slice(0, 200);
  if (text) params.set('q', text);
  if (cursor) params.set('cursor', cursor);
  return `/v1/ideas?${params}`;
}
