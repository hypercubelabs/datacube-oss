// Ideas Portal (DAT-248 E6-20, SET-19): page #/ideas data on the server. Filters in the URL do not; stay in page status.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {focus} from '../core/utils.js';
import {toast} from '../ui/toast.js';
import {t} from '../core/i18n.js';
import {ideasApi} from '../services/ideas-api.js';

let controller = null, searchTimer = null;
export const ideasState = () => S.ui.ideas ||= {status: 'idle', items: [], nextCursor: null, filters: {sort: 'trending', state: '', mine: '', q: ''}, draft: null, pending: {}, error: null, notice: null};
const message = error => error?.status === 403 ? t('ideas.disabled') : error?.message?.startsWith('ideas.') ? t(error.message) : error?.message || t('ideas.failed');
export function cancelIdeas() { controller?.abort(); controller = null; clearTimeout(searchTimer); }
export async function loadIdeas({more = false} = {}) {
  controller?.abort();
  const mine = controller = new AbortController(), u = ideasState();
  const current = () => controller === mine && S.ui.route === 'ideas';
  u.status = 'loading'; u.error = null; if (!more) { u.items = []; u.nextCursor = null; } render();
  try {
    const page = await ideasApi.list({...u.filters, cursor: more ? u.nextCursor : null}, mine.signal);
    if (!current()) return;
    u.items = more ? [...u.items, ...page.items] : page.items; u.nextCursor = page.nextCursor; u.status = 'ready';
  } catch (error) {
    if (mine.signal.aborted || !current()) return;
    if (error?.status === 403) u.status = 'disabled'; else { u.status = 'error'; u.error = message(error); }
  }
  if (current()) render();
}
const replace = idea => { const u = ideasState(); u.items = u.items.map(item => item.id === idea.id ? idea : item); };

export const IDEA_A = {
  ideasRetry() { void loadIdeas(); },
  ideasMore() { void loadIdeas({more: true}).then(() => focus('[data-focus="ideas-more"]')); },
  ideasFormOpen() { const u = ideasState(); u.draft = {title: '', description: '', saving: false, error: null}; render(); focus('[data-focus="ideas-title"]'); },
  ideasFormCancel() { ideasState().draft = null; render(); focus('[data-focus="ideas-add"]'); },
};
// Add idea: the form of the page itself (data-submit).
export const IDEA_S = {
  async ideasSubmit() {
    const u = ideasState(), d = u.draft; if (!d || d.saving) return;
    d.saving = true; d.error = null; render();
    try {
      const idea = await ideasApi.create(d);
      u.draft = null; u.items = [idea, ...u.items.filter(item => item.id !== idea.id)]; toast(t('ideas.submitted')); render(); focus('[data-focus="ideas-add"]');
    } catch (error) {
      if (error?.status === 403) { u.draft = null; u.status = 'disabled'; render(); return; }
      d.saving = false; d.error = message(error); render(); focus('[data-focus="ideas-title"]');
    }
  },
};
Object.assign(IDEA_A, {
  async ideasVote(el) {
    const u = ideasState(), id = el.dataset.id, item = u.items.find(x => x.id === id); if (!item || u.pending[id]) return;
    u.pending[id] = true; u.notice = null; render();
    try { replace(await ideasApi.vote(id, !item.voted)); }
    catch (error) { if (error?.status === 403) u.status = 'disabled'; else u.notice = message(error); }
    delete u.pending[id]; render(); focus(`[data-a="ideasVote"][data-id="${CSS.escape(id)}"]`);
  },
});
export const IDEA_IN = {
  ideasSearch(el) { const u = ideasState(); u.filters.q = el.value; clearTimeout(searchTimer); searchTimer = setTimeout(() => { void loadIdeas().then(() => focus('[data-focus="ideas-search"]')); }, 300); },
  ideasFilter(el) { const u = ideasState(), field = el.dataset.field; if (!['sort', 'state', 'mine'].includes(field)) return; u.filters[field] = el.value; void loadIdeas().then(() => focus(`[data-focus="ideas-${field}"]`)); },
  ideasDraft(el) { const d = ideasState().draft; if (d && ['title', 'description'].includes(el.dataset.field)) d[el.dataset.field] = el.value; },
  async ideasStatus(el) {
    const u = ideasState(), id = el.dataset.id, item = u.items.find(x => x.id === id); if (!item || u.pending[id] || el.value === item.state) return;
    u.pending[id] = true; u.notice = null; render();
    try { replace(await ideasApi.setState(item, el.value)); toast(t('ideas.statusChanged')); }
    catch (error) { u.notice = error?.status === 409 ? t('ideas.changed') : message(error); if (error?.status === 409) { delete u.pending[id]; void loadIdeas(); return; } }
    delete u.pending[id]; render();
  },
};
