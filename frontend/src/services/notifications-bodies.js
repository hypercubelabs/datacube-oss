// Pure request builders for notification destinations and deliveries, checked against the v1 schemas by the tests.
import {phrase, t} from '../core/i18n.js';
export const DESTINATION_TYPES = [{value: 'email', label: phrase('Email')}, {value: 'slack', label: 'Slack'}, {value: 'webhook', label: 'Webhook'}, {value: 'pagerduty', label: 'PagerDuty'}, {value: 'teams', label: 'Microsoft Teams'}];
// PagerDuty receives every event at its Events API v2 endpoint; the integration key picks the service.
export const PAGERDUTY_HOST = 'events.pagerduty.com';
export const typeLabel = type => DESTINATION_TYPES.find(item => item.value === type)?.label ?? type;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const url = (value, what) => {
  const text = String(value ?? '').trim();
  let parsed;
  try { parsed = new URL(text); } catch { throw new Error(phrase`Enter a valid ${what} URL.`); }
  if (parsed.protocol !== 'https:' || text.length > 4096) throw new Error(`The ${what} URL must start with https://.`);
  return text;
};
// The configuration travels only in the POST and the PUT and never comes back; the form keeps it just until it is sent.
export function destinationBody(form) {
  const name = String(form.name ?? '').trim();
  if (!name || name.length > 200) throw new Error(phrase('Enter a name of up to 200 characters.'));
  if (form.type === 'email') {
    const host = String(form.host ?? '').trim(), port = Number(form.port), username = String(form.username ?? '').trim(), from = String(form.from ?? '').trim();
    const recipients = [...new Set(String(form.recipients ?? '').split(/[\s,;]+/).map(item => item.trim()).filter(Boolean))];
    if (!host || host.length > 253) throw new Error(phrase('Enter the SMTP host.'));
    if (![443, 465].includes(port)) throw new Error(phrase('The port must be 465 or 443.'));
    if (!username) throw new Error(phrase('Enter the SMTP user.'));
    if (!form.password) throw new Error(phrase('Enter the SMTP password.'));
    if (!EMAIL.test(from)) throw new Error(phrase('Enter a valid From address.'));
    if (!recipients.length || recipients.length > 50 || !recipients.every(item => EMAIL.test(item) && item.length <= 254)) throw new Error(phrase('Enter between 1 and 50 valid recipient addresses.'));
    return {name, type: 'email', config: {type: 'email', host, port, username, password: String(form.password), from, recipients}};
  }
  if (form.type === 'slack') return {name, type: 'slack', config: {type: 'slack', url: url(form.url, phrase('Slack webhook'))}};
  // Microsoft Teams and PagerDuty are webhooks underneath, as in the reference product: the channel webhook URL, or the Events API v2 integration key.
  if (form.type === 'teams') return {name, type: 'teams', config: {type: 'teams', url: url(form.url, phrase('Microsoft Teams webhook'))}};
  if (form.type === 'pagerduty') {
    const integrationKey = String(form.integrationKey ?? '').trim();
    if (!/^[A-Za-z0-9]{32}$/.test(integrationKey)) throw new Error(t('settings.pagerDutyKeyInvalid'));
    return {name, type: 'pagerduty', config: {type: 'pagerduty', integrationKey}};
  }
  if (form.type === 'webhook') {
    const config = {type: 'webhook', url: url(form.url, 'webhook')};
    // Authentication mode (SET-29): Basic Auth sends user and password together; No Auth, only the URL.
    if (form.auth === 'basic') {
      const username = String(form.username ?? '').trim();
      if (!username || username.length > 254 || /[:\u0000-\u001f\u007f]/.test(username)) throw new Error(t('settings.webhookUserInvalid'));
      if (!form.password || String(form.password).length > 4096) throw new Error(t('settings.webhookPasswordMissing'));
      Object.assign(config, {username, password: String(form.password)});
    }
    return {name, type: 'webhook', config};
  }
  throw new Error(phrase('Choose a destination type.'));
}
// Host the gateway must allow (DATACUBE_NOTIFICATION_HOSTS), taken from what was typed.
export function hostOf(form) {
  try { return form.type === 'email' ? String(form.host ?? '').trim() : form.type === 'pagerduty' ? PAGERDUTY_HOST : new URL(String(form.url ?? '')).hostname; } catch { return ''; }
}
export function deliveryBody(destinationId, kind, id) {
  if (!destinationId) throw new Error(phrase('Choose a notification destination.'));
  if (!['alert', 'job'].includes(kind) || !id) throw new Error(phrase('The notification needs an alert or a job.'));
  return {destinationId, source: {kind, id}};
}
export const ERROR_TEXT = {
  destination_denied: host => phrase`The host ${host ? '"' + host + '" ' : ''}is not allowed by this installation. Ask an administrator to add it to DATACUBE_NOTIFICATION_HOSTS.`,
  unavailable: () => phrase('The notification service is unavailable. It will be tried again.'),
  network: () => phrase('The destination could not be reached.'),
  rejected: () => phrase('The destination rejected the message.'),
  timeout: () => phrase('The destination did not answer in time.'),
  authorization: () => phrase('The destination refused the credentials.'),
  interrupted: () => phrase('The delivery was interrupted and will be tried again.'),
};
export const errorText = (code, host) => (ERROR_TEXT[code] || (() => phrase('The delivery failed.')))(host);
