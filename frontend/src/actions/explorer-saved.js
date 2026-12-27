// Load of explorations and saved lists and personal folders from Object Explorer (DAT-248, EXP) to the actual document (dx-real).
// The source is only the server: after each recording the screen rereads from here, never save copy in the browser.
import {S} from '../core/store.js';
import {render} from '../shell/render.js';
import {toast} from '../ui/toast.js';
import {describe} from '../pages/live-kit.js';
import {explorationsApi} from '../services/explorations-api.js';
import {realState, setRealExplorations, setRealExplorationsStatus} from '../services/dx-real.js';

let seq = 0;
export async function loadExplorations(signal) {
  const mine = ++seq;
  if (realState.explorationsStatus !== 'ready') setRealExplorationsStatus('loading');
  try {
    const [items, folders] = await Promise.all([explorationsApi.list(signal), explorationsApi.folders(signal)]);
    if (signal?.aborted || mine !== seq) return;
    setRealExplorations(items, folders);
  } catch (error) {
    if (signal?.aborted || mine !== seq) return;
    setRealExplorationsStatus('error', describe(error));
    toast(describe(error), true);
  }
  if (S.ui.route === 'explorer' || S.ui.route === 'object') render();
}
/** Reread after a recording (delete paste moves explorations; sharing changes what one sees). */
export const reloadExplorations = () => loadExplorations(null);
