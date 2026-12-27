import {phrase} from '../core/i18n.js';
import {esc} from '../core/utils.js';
import {ic} from '../core/icons.js';
import '../styles/components/contextual-panel.css';

// A non-modal inspector: the owning page retains selection and stays interactive.
export function contextualPanel({title,body,actions='',closeAction,label=title,busy=false}){
  return `<aside id="asset-metadata-panel" class="contextual-panel" aria-label="${esc(label)}" ${busy?'aria-busy="true"':''}><header><h4>${esc(title)}</h4><div>${actions}<button class="icon-btn" data-a="${esc(closeAction)}" aria-label="${phrase`Close metadata panel`}">${ic('close')}</button></div></header><div class="contextual-panel-body" data-keep="asset-metadata">${body}</div></aside>`;
}
