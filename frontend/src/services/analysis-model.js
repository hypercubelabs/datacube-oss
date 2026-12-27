// Front ANL (DAT-270): pure Quiver rules (card graph, Quiver panel in Workshop), the history of the Workshop draft and the
// Vertex process. No DOM, for tests to validate against the v1 contract.
import {phrase} from '../core/i18n.js';
import {appBody} from './apps-bodies.js';
import {pagesOf} from './workshop-model.js';

// ANL-02: the types of objects that a card reads. The query says the type; graph and path depart from "tipo:chave" objects.
const typeOfObject = oid => { const s = String(oid ?? ''), i = s.indexOf(':'); return i > 0 ? s.slice(0, i) : ''; };
export const sourcesOf = card => [...new Set(card?.query?.type?.id ? [card.query.type.id] : [card?.query?.startObjectId, card?.query?.fromObjectId, card?.query?.toObjectId].map(typeOfObject).filter(Boolean))];

// ANL-01: "Create dashboard" creates a Workshop module with the Quiver dashboard widget, which shows the cards of the current publication
// of the analysis (published version: the panel follows each new publication). The server checks every reading if the viewer reads the analysis.
export const QUIVER_WIDGET = 'quiver_dashboard';
export function analysisRef(application) {
  const r = application?.ref;
  if (!r?.id) throw new Error(phrase('Save the analysis first.'));
  return {tenantId: r.tenantId, workspaceId: r.workspaceId, kind: 'app', id: r.id, version: 'published'};
}
export function dashboardDoc(title, application) {
  const name = String(title ?? '').trim().slice(0, 256);
  if (!name) throw new Error(phrase('Enter a name.'));
  const widget = {id: 'w1', title: String(application?.title || name).slice(0, 120), kind: QUIVER_WIDGET, analysis: analysisRef(application)};
  return {title: name, widgets: [widget], variables: []};
}
export const dashboardBody = doc => appBody({title: doc.title, widgets: doc.widgets, pages: pagesOf(doc), variables: doc.variables});

// ANL-04: draft history on screen. Each change saves the previous document (documents are changed, never changed);
// The server keeps saving only what is saved.
export const HISTORY_LIMIT = 50;
export function remember(history, doc) {
  const next = [...(history ?? []), doc];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}
export function undo(history) {
  if (!history?.length) return null;
  return {doc: history[history.length - 1], history: history.slice(0, -1)};
}
