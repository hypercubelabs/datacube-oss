// Where the Tess chat appears in the shell: the side panel beside the page (any screen but the editors, which have their own panel and
// the full page) and the dialogs on top of everything.
import {S} from '../core/store.js';
import {tcState, chatContext} from '../core/tess-chat-state.js';
import {tessChatPanel, tessChatDialogs} from '../components/tess-chat.js';

export const panelShown = () => Boolean(S.ui.tessChat?.open) && S.ui.route !== 'editor' && S.ui.route !== 'tess';
export const tessChatAside = () => (panelShown() ? tessChatPanel(tcState(), chatContext()) : '');
export const tessChatDialogLayer = () => (S.ui.tessChat?.dialog ? tessChatDialogs(tcState(), chatContext()) : '');
