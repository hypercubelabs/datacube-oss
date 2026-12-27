// State of Tess inside notebook cells: which cell has the prompt box open, the draft, the prompt history of the session and
// the suggestions waiting to be accepted (kept apart from the saved notebook until the person accepts them).
import {EU} from './editor-state.js';
export const nbt = () => EU.nbTess ||= {at: null, draft: '', busy: false, error: '', hist: [], hi: -1, pending: {}, menu: false};
export const pk = (id, cell) => `${id}:${cell}`;
export const pendingOf = (id, cell) => nbt().pending[pk(id, cell)];
export const pendingCount = id => Object.keys(nbt().pending).filter(key => key.startsWith(id + ':')).length;
export const isOpen = (id, cell) => nbt().at === pk(id, cell);
