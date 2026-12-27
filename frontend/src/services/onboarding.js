// First workspace configuration (onboarding), shown once to the administrator after first login.
// Pure rules, tested in scripts/onboarding.test.mjs; the screen is in real/onboarding.js.
// There is no new state on the server: step by step appears while workspace settings have never been saved (review
// 1 and date zero, the pattern GET /v1/workspace-settings returns without line) and ends gravando-as.
import {phrase} from '../core/i18n.js';
import {LOCALES} from './preferences-bodies.js';

export const STEPS = Object.freeze([
  {id: 'workspace', label: phrase('Workspace')},
  {id: 'tess', label: phrase('Tess')},
  {id: 'email', label: phrase('Email')},
  {id: 'done', label: phrase('Done')},
]);
export const EMAIL_PORTS = Object.freeze([465, 443]);
export const EMAIL_DESTINATION_NAME = phrase('Datacube email');

/** Workspace settings are still factory ones: nobody saved anything. */
export const isFresh = settings => !!settings && settings.revision === 1 && Date.parse(settings.updatedAt) === 0;

/** Browser language among those that Datacube offers (LOCALES). */
export const localeOf = language => String(language ?? '').toLowerCase().startsWith('pt') ? 'pt-BR' : LOCALES[0].value;

/** Browser fuse, or what is already saved if the browser does not say. */
export function timezoneOf(fallback = 'UTC') {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || fallback; } catch { return fallback; }
}

/** The factory name is the workspace identifier itself; it is no suggestion. */
export const suggestedName = settings => settings && settings.name !== settings.workspaceId ? settings.name : '';

/** e-mail step form in destinationBody (notifications-bodies.js) format. */
export function emailDraft(form, adminEmail) {
  return {
    type: 'email', name: EMAIL_DESTINATION_NAME,
    host: String(form.host ?? '').trim(), port: Number(form.port), username: String(form.username ?? '').trim(),
    password: form.password ?? '', from: String(form.from ?? '').trim(),
    recipients: String(form.recipients ?? '').trim() || String(adminEmail ?? '').trim(),
  };
}

/** Lines of the final summary: what was chosen at each step, or that remained for later. */
export function summary(done) {
  return [
    {step: 'workspace', label: phrase('Workspace'), value: done.workspace || phrase('Not set')},
    {step: 'tess', label: phrase('Tess'), value: done.tess || phrase('Off for now')},
    {step: 'email', label: phrase('Email'), value: done.email || phrase('Not set')},
  ];
}
