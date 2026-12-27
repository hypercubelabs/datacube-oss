// Catalog > Clean Rooms: the small helpers both action files share (no imports from other of them, so there is no import cycle).
import {S} from '../core/store.js';
import {render, renderOverlay} from '../shell/render.js';
import {openOverlay, closeOverlay} from '../overlays/layer.js';

const TYPES = new Set(['cleanRoomCreate', 'cleanRoomAsset', 'cleanRoomConfirm', 'cleanRoomOwner', 'cleanRoomNotebook']);
export const current = () => TYPES.has(S.ui.overlay?.type) ? S.ui.overlay : null;
export const forbidden = error => error?.status === 403;
export const roomUi = () => S.ui.cleanRoom?.status === 'ready' ? S.ui.cleanRoom : null;
export async function act(ui, work, done) {
  if (ui.busy) return; ui.busy = true; ui.error = null; render();
  try { await work(); if (S.ui.cleanRoom !== ui) return; ui.busy = false; done?.(); }
  catch (error) { if (S.ui.cleanRoom !== ui) return; ui.busy = false; ui.error = error.message; if (forbidden(error)) ui.readOnly = true; }
  render();
}
export function dialog(type, el, state) { closeOverlay(); openOverlay(type, el); Object.assign(S.ui.overlay, {saving: false, error: null, ...state}); renderOverlay(); }
export async function submit(o, work) {
  o.saving = true; o.error = null; renderOverlay();
  try { await work(); }
  catch (error) { if (current() !== o) return; o.saving = false; o.error = error.message; if (forbidden(error)) { const ui = S.ui.cleanRoom || S.ui.cleanRooms; if (ui) { ui.readOnly = true; render(); } } renderOverlay(); }
}
