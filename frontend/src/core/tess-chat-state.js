// State of the Tess chat (side panel, full page, Customizations). Lives in memory only: conversations and memories come from the API.
// `tabs` are the ids of the conversations open as tabs in the panel header (a convenience of this session; closing a tab never deletes the chat).
import {S} from './store.js';
import {sessionInfo} from './session-info.js';
import {tessStatus} from '../services/tess-status.js';
import {panelView, approvalDefault} from '../services/tess-prefs.js';

export const PANEL_VIEWS = ['side', 'docked'];
export function tcState() {
  return S.ui.tessChat ||= {
    open: false, agent: null, agentError: null,
    conv: null, older: {id: null, items: [], nextBefore: null, status: 'idle'}, anchor: null, convError: null, tabs: [], tabTitles: {}, draft: '', effort: 'auto', model: '', choice: null, routing: {}, openRoutes: new Set(), mentions: [], history: [], historyIndex: -1,
    busy: false, startedAt: 0, pending: '', live: null, invocationId: null, timeline: null, runError: null, queue: [],
    menu: null, menuIndex: 0, menuQuery: '', recentObjects: [],
    list: {items: [], status: 'idle', error: null, q: '', nextCursor: null}, renaming: null, confirmDelete: null,
    openSteps: new Set(), openTools: new Set(), labels: new Map(), origins: {}, returnHash: '',
    dialog: null, tab: 'instructions', instructions: {user: null, workspace: null},
    memFilter: 'mine', mem: {items: [], status: 'idle', error: null}, memEdit: null, memConfirm: null, memHistory: null,
  };
}
// What the renderers need besides the state.
export function chatContext() {
  return {
    route: S.ui.route,
    view: panelView(),
    defaultApproval: approvalDefault(),
    off: tessStatus.isOff(), isAdmin: sessionInfo.isAdmin(),
  };
}
