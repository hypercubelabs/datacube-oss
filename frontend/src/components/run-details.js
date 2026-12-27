// Frame of the #/runs list execution details panel (components/runs-view.js).
import {phrase} from '../core/i18n.js';
export function runDetailsFrame({header='',body=''}){return `<aside class="run-details" role="dialog" aria-label="${phrase`Run details`}">${header}${body}</aside>`;}
