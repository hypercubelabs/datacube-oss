// Opens and closes the step detail under a Tess answer (ADR-27). Scope tells where the answer lives: the chat, the SQL Editor panel or the Home drawer.
import {render, renderOverlay} from '../shell/render.js';
import {tcState} from '../core/tess-chat-state.js';
import {tessState} from './tess-editor.js';
import {tessDrawerState} from './tess-home.js';

export const TRA = {
  tessRouteToggle(el) {
    const {scope, id, index} = el.dataset;
    if (scope === 'chat') { const open = tcState().openRoutes; open.has(id) ? open.delete(id) : open.add(id); render(); return; }
    const m = (scope === 'editor' ? tessState() : tessDrawerState()).messages[Number(index)];
    if (m) { m.routeOpen = !m.routeOpen; renderOverlay(); }
  },
};
