import {esc} from '../core/utils.js';
import {slugs,ownRoutes} from '../core/routes.js';
import {ENABLED_ROUTES} from '../core/capabilities.js';
import {phrase, t} from '../core/i18n.js';
const names=Object.fromEntries(Object.entries(slugs).map(([name,slug])=>[slug,name]));
// Route that the product knows (enabled or still unavailable at this installation). Outside of here the address does not exist: "not found", not "not yet available".
export const knownRoute=route=>ownRoutes.has(route)||ENABLED_ROUTES.includes(route);
export function notFoundPage(){return `<div class="empty-state capability-state" role="alert"><strong>${esc(t('navigation.notFoundTitle'))}</strong><p>${esc(t('navigation.notFoundText'))}</p><p><a class="btn" href="#/home">${esc(t('navigation.backToHome'))}</a></p></div>`;}
export function unavailablePage(route){const name=names[route]||String(route||phrase('This page')).replace(/-/g,' ');return `<div class="empty-state capability-state"><strong>${esc(name)}</strong><p>${phrase`This function is not available in this installation yet. No data was loaded and no operation was performed.`}</p><p><a class="btn" href="#/home">${phrase`Back to Home`}</a></p></div>`;}
