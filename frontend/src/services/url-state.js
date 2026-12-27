// Screen status at the address (aba, filter, selection), like the catalog's ?tab=: reload, open the link in another tab or return from another
// screen returns the screen as it was. Change only the address (history.replaceState), without reloading the screen or creating step in
// Back, and keeps S.ui.params equal to the address. Empty, null or undefined value takes the parameter.
import {S} from '../core/store.js';
import {withParams} from './url-params.js';
export {withParams};

/** Saves the parameters to the open screen address. It does nothing if the person has already gone to another screen. */
export function setUrlParams(route, changes) {
  if (S.ui.route !== route || typeof location === 'undefined') return false;
  const next = withParams(location.hash, changes), params = {...(S.ui.params || {})};
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined || value === null || value === '') delete params[key];
    else params[key] = String(value);
  }
  S.ui.params = params;
  if (next !== location.hash) history.replaceState(history.state, '', next);
  return true;
}
