import {phrase, t} from '../core/i18n.js';
// Request bodies of the access tokens and service principals (Settings › User › Developer and Workspace admin › Identity and access).
// Pure, so a test can validate them against AccessTokenCreate and ServicePrincipalCreate of the v1 contract.
export const SCOPE_FAMILIES = Object.freeze(['fundacao', 'dados', 'transformacao', 'ontologia', 'acoes', 'aplicacoes', 'tess', 'operacao']);
export const FAMILY_LABEL = Object.freeze({fundacao: phrase('Foundation'), dados: phrase('Data'), transformacao: phrase('Transformation'), ontologia: phrase('Ontology'), acoes: phrase('Actions##ontology'), aplicacoes: phrase('Applications'), tess: phrase('Tess'), operacao: phrase('Operations')});
export const MAX_LIFETIME_DAYS = 366;
const DAY = 86400000;
const plainName = value => {
  const name = String(value ?? '').trim();
  if (!name || name.length > 128 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error(phrase('Enter a name of up to 128 characters.'));
  return name;
};
// Auto-scope tokens (SET-33), as in the reference product: only for lifetimes longer than 30 days; the token starts with every API (write) and, after
// 30 days, the server narrows it to what it used.
export const AUTOSCOPE_MIN_DAYS = 31;
// scopes: [{family, access}]; one per family, at least one.
export function tokenBody({name, lifetimeDays, scopes, autoscope = false}, now = Date.now()) {
  const days = Number(lifetimeDays);
  if (!Number.isInteger(days) || days < 1 || days > MAX_LIFETIME_DAYS) throw new Error(phrase`The lifetime is from 1 to ${MAX_LIFETIME_DAYS} days.`);
  if (autoscope) {
    if (days < AUTOSCOPE_MIN_DAYS) throw new Error(t('developer.autoscopeLifetime'));
    return {name: plainName(name), expiresAt: new Date(now + days * DAY).toISOString(), scopes: SCOPE_FAMILIES.map(family => ({family, access: 'write'})), autoscope: true};
  }
  const seen = new Set(), list = [];
  for (const scope of scopes ?? []) {
    if (!SCOPE_FAMILIES.includes(scope.family) || !['read', 'write'].includes(scope.access)) throw new Error(phrase('Choose valid scopes.'));
    if (seen.has(scope.family)) continue;
    seen.add(scope.family); list.push({family: scope.family, access: scope.access});
  }
  if (!list.length) throw new Error(phrase('Choose at least one scope.'));
  return {name: plainName(name), expiresAt: new Date(now + days * DAY).toISOString(), scopes: list};
}
export const principalBody = name => ({name: plainName(name)});
export const scopeText = scopes => (scopes ?? []).map(scope => `${FAMILY_LABEL[scope.family] ?? scope.family} (${scope.access})`).join(', ') || '—';
// Auto-scope state of a token, for the tokens table: observing until a date, or narrowed on a date.
export const autoscopeText = (token, when) => !token?.autoscope ? '' : token.autoscope.appliedAt ? t('developer.autoscopeApplied', {date: when(token.autoscope.appliedAt)}) : t('developer.autoscopeObserving', {date: when(token.autoscope.observationEndsAt)});
