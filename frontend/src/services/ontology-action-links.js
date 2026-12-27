// E6-29: Ontology Manager and Actions show the same types of action (as in Foundry, the type of action is edited within the Ontology Manager).
// The link from one screen to the other leads to the origin in ?from=: the active item of the menu and the return continue on the screen
// from where the person came, until it navigates inside the other screen.
//   - Ontology Manager › Action type → Action editor (#/actions?a=<id>&from=ontology): the menu is in Ontology Manager and
//     back leads to the Action types section of Ontology Manager.
//   - Actions › type of object affected → Ontology Manager (#/ontology?view=type&t=<id>&from=actions): the menu is in Actions.
import {t} from '../core/i18n.js';

const enc = encodeURIComponent;
export const ONTOLOGY_ACTION_TYPES = '#/ontology?view=res&k=actions';
const fromOf = from => from === 'ontology' || from === 'actions' ? from : '';

/** Action type editor; `from` = 'ontology' when the link exits the Ontology Manager. */
export const actionTypeHref = (id, from = '') => `#/actions?a=${enc(id)}${fromOf(from) === 'ontology' ? '&from=ontology' : ''}`;
/** Object type page in Ontology Manager; `from` = 'actions' when the link exits Actions. */
export const objectTypeHref = (id, from = '') => `#/ontology?view=type&t=${enc(id)}${fromOf(from) === 'actions' ? '&from=actions' : ''}`;

/** Route whose menu item is active: the one of origin when the address tells where the person came from. */
export function navOwner(route, params = {}) {
  if (route === 'actions' && params?.from === 'ontology') return 'ontology';
  if (route === 'ontology' && params?.from === 'actions') return 'actions';
  return route;
}

/** Return from Action editor: to the Action types section of Ontology Manager when it came from there; otherwise, to Actions. */
export function actionsBack(params = {}, fallbackLabel = '') {
  return params?.from === 'ontology' ? {href: ONTOLOGY_ACTION_TYPES, label: t('navigation.backToActionTypes')} : {href: '#/actions', label: fallbackLabel};
}
