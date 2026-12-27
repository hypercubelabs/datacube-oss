import {phrase} from './i18n.js';
export const DISCOVER_TEXT=Object.freeze({
 featured:phrase('Featured assets'),
 featuredDescription:phrase('Certified and recently updated tables from your catalog.'),
 catalogDomain:phrase('Catalog domain'),
 namespace:name=>phrase`Tables in ${name}`,
 tag:name=>phrase`Tables tagged domain: ${name}`,
 scope:phrase('Choose Current workspace or All workspaces.'),
});
