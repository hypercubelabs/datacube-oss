// Ideas Workspace Portal (DAT-248 E6-20, SET-19), as the reference idea portal (Send feedback › Ideas portal): send an idea, vote (one
// vote per person), filter and sort; the workspace administrator changes the state. Off on Settings, the server refuses and the screen says.
// Pure renderer; actions/ideas.js handles the data.
import {esc} from '../core/utils.js';
import {skeleton} from '../shell/skeletons.js';
import {t, intlLocale} from '../core/i18n.js';
import {IDEA_STATES, IDEA_SORTS, CLOSED_STATES} from '../services/ideas-bodies.js';

const day = value => { const d = new Date(value); return Number.isFinite(d.getTime()) ? d.toLocaleDateString(intlLocale(), {month: 'short', day: 'numeric', year: 'numeric'}) : ''; };
const option = (value, label, current) => `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`;
const caret = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 3.5 13.5 10h-11z"/></svg>';

function filters(u) {
  const f = u.filters, busy = u.status === 'loading' ? ' aria-busy="true"' : '';
  return `<div class="ideas-toolbar"${busy}>`
    + `<input type="search" class="settings-native ideas-search" placeholder="${esc(t('ideas.search'))}" aria-label="${esc(t('ideas.search'))}" value="${esc(f.q)}" maxlength="200" autocomplete="off" data-in="ideasSearch" data-focus="ideas-search">`
    + `<label class="ideas-filter">${esc(t('ideas.sort'))}<select class="settings-native" data-in="ideasFilter" data-field="sort" data-focus="ideas-sort">${IDEA_SORTS.map(value => option(value, t('ideas.sort.' + value), f.sort)).join('')}</select></label>`
    + `<label class="ideas-filter">${esc(t('ideas.status'))}<select class="settings-native" data-in="ideasFilter" data-field="state" data-focus="ideas-state">${option('', t('ideas.allStatuses'), f.state)}${IDEA_STATES.map(value => option(value, t('ideas.state.' + value), f.state)).join('')}</select></label>`
    + `<label class="ideas-filter">${esc(t('ideas.show'))}<select class="settings-native" data-in="ideasFilter" data-field="mine" data-focus="ideas-mine">${option('', t('ideas.everyone'), f.mine)}${option('ideas', t('ideas.myIdeas'), f.mine)}${option('votes', t('ideas.myVotes'), f.mine)}</select></label>`
    + `</div>`;
}

function form(u) {
  const d = u.draft;
  if (!d) return `<button type="button" class="btn primary ideas-add" data-a="ideasFormOpen" data-focus="ideas-add">${esc(t('ideas.add'))}</button>`;
  const off = d.saving ? ' disabled' : '';
  return `<form class="ideas-form" data-submit="ideasSubmit" aria-label="${esc(t('ideas.add'))}"><h2>${esc(t('ideas.add'))}</h2>`
    + `<label class="form-field">${esc(t('ideas.title'))}<input name="title" value="${esc(d.title)}" minlength="3" maxlength="200" required autocomplete="off" data-in="ideasDraft" data-field="title" data-focus="ideas-title"${off}></label>`
    + `<label class="form-field">${esc(t('ideas.description'))}<textarea name="description" rows="5" maxlength="10000" data-in="ideasDraft" data-field="description"${off}>${esc(d.description)}</textarea></label>`
    + (d.error ? `<p class="settings-error" role="alert">${esc(d.error)}</p>` : '')
    + `<div class="ideas-form-actions"><button type="button" class="btn" data-a="ideasFormCancel"${off}>${esc(t('ideas.cancel'))}</button><button type="submit" class="btn primary"${off}>${esc(t(d.saving ? 'ideas.submitting' : 'ideas.submit'))}</button></div></form>`;
}

function card(item, u) {
  const closed = CLOSED_STATES.includes(item.state), busy = u.pending?.[item.id] ? ' disabled aria-busy="true"' : '';
  const vote = `<button type="button" class="ideas-vote${item.voted ? ' on' : ''}" aria-pressed="${item.voted}" aria-label="${esc(t(item.voted ? 'ideas.unvote' : 'ideas.vote', {title: item.title}))}" data-a="ideasVote" data-id="${esc(item.id)}"${closed ? ` disabled title="${esc(t('ideas.closed'))}"` : busy}>${caret}<strong>${item.votes}</strong><span>${esc(t('ideas.votes', {count: item.votes}))}</span></button>`;
  const state = item.canChangeState
    ? `<select class="settings-native ideas-state-select" aria-label="${esc(t('ideas.changeStatus', {title: item.title}))}" data-in="ideasStatus" data-id="${esc(item.id)}"${busy}>${IDEA_STATES.map(value => option(value, t('ideas.state.' + value), item.state)).join('')}</select>`
    : `<span class="ideas-state" data-state="${esc(item.state)}">${esc(t('ideas.state.' + item.state))}</span>`;
  const author = item.createdByName || item.createdBy;
  return `<li class="ideas-card">${vote}<div class="ideas-body"><h3>${esc(item.title)}</h3>${item.description ? `<p>${esc(item.description)}</p>` : ''}<div class="ideas-meta">${state}<span>${esc(t('ideas.byOn', {author, date: day(item.createdAt)}))}</span></div></div></li>`;
}

export function pageIdeas(u = {status: 'loading', items: [], filters: {sort: 'trending', state: '', mine: '', q: ''}}) {
  const head = `<header class="ideas-head"><h1>${esc(t('ideas.heading'))}</h1><p>${esc(t('ideas.lead'))}</p></header>`;
  if (u.status === 'disabled') return `<section class="ideas-page">${head}<p class="identity-empty" role="status">${esc(t('ideas.disabled'))}</p></section>`;
  let list;
  if (u.status === 'loading' && !u.items.length) list = skeleton(t('ideas.loading'));
  else if (u.status === 'error') list = `<div role="alert"><p class="settings-error">${esc(u.error)}</p><button type="button" class="btn" data-a="ideasRetry">${esc(t('ideas.retry'))}</button></div>`;
  else if (!u.items.length) list = `<p class="identity-empty">${esc(t(u.filters.q || u.filters.state || u.filters.mine ? 'ideas.noMatch' : 'ideas.empty'))}</p>`;
  else list = `<ul class="ideas-list" aria-label="${esc(t('ideas.heading'))}">${u.items.map(item => card(item, u)).join('')}</ul>${u.nextCursor ? `<button type="button" class="btn ideas-more" data-a="ideasMore" data-focus="ideas-more"${u.status === 'loading' ? ' disabled' : ''}>${esc(t('ideas.more'))}</button>` : ''}`;
  const notice = u.notice ? `<p class="settings-error" role="alert">${esc(u.notice)}</p>` : '';
  return `<section class="ideas-page">${head}${form(u)}${filters(u)}${notice}${list}</section>`;
}
