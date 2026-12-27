// First configuration (onboarding): workspace, Tess and e-mail, each step can be jumped. It appears once to the
// administrator before the app opens, while workspace settings have never been saved (services/onboarding.js). All you choose
// here uses the same APIs from the Settings › Desktop Administration screens, where it then moves.
import {$, busy, escape} from './ui.js';
import {STEPS, EMAIL_PORTS, isFresh, localeOf, timezoneOf, suggestedName, emailDraft, summary} from '../services/onboarding.js';
import {workspaceSettingsApi, preferencesApi, LOCALES, zones} from '../services/preferences-api.js';
import {connectTess} from '../services/tess-account.js';
import {phrase, t as tr} from '../core/i18n.js';
import {notificationsApi, lastError} from '../services/notifications-api.js';
import {errorText} from '../services/notifications-bodies.js';
import logoLight from '../assets/brand/logo-light.svg?inline';
import logoDark from '../assets/brand/logo-dark.svg?inline';
import './onboarding.css';

export const INVITE_ROUTE = '#/settings?section=workspace-identity-and-access&view=users';
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

/** Read the workspace settings; only one administrator with factory workspace sees step by step. */
export async function needsOnboarding(isAdmin) {
  if (!isAdmin) return null;
  try { const settings = await workspaceSettingsApi.get(); return isFresh(settings) ? settings : null; }
  catch { return null; } // without reading, the app opens as always; nothing here can prevent entry
}

/** Shows step by step and resolves with the route that the app should open (null = Home). */
export function runOnboarding(settings, adminEmail, connection = null) {
  // Caller is inside busy() (entered in app): the screen is released while step by step is open and back
  // to occupied state when it ends, for the rest of the input to follow as always.
  const setBusy = on => { document.body.dataset.busy = String(on); $('#surface').inert = on; };
  setBusy(false);
  return new Promise(resolve => {
    const st = {
      step: connection ? (connection.connected ? 2 : 1) : 0, settings, finish: route => { setBusy(true); resolve(route); }, adminEmail: adminEmail || '',
      workspace: {name: suggestedName(settings), locale: localeOf(navigator.language), timezone: timezoneOf(settings.defaultTimezone)},
      email: {host: '', port: EMAIL_PORTS[0], username: '', password: '', from: '', recipients: adminEmail || '', item: null, test: null},
      done: {workspace: connection ? suggestedName(settings) : '', tess: connection?.connected ? phrase('Tess') : '', email: ''},
    };
    draw(st);
  });
}

const option = (value, label, current) => `<option value="${escape(value)}"${String(value) === String(current) ? ' selected' : ''}>${escape(label)}</option>`;
const input = (id, label, value, extra = '') => `<div class="onb-field field"><label for="${id}">${escape(label)}</label><input class="input" id="${id}" name="${id}" value="${escape(value)}" ${extra}></div>`;
const select = (id, label, options, extra = '') => `<div class="onb-field field"><label for="${id}">${escape(label)}</label><select class="input" id="${id}" name="${id}" ${extra}>${options}</select></div>`;
const result = test => !test ? '' : `<p class="onb-result ${test.ok === true ? 'ok' : test.ok === false ? 'fail' : ''}" role="status">${test.ok === true ? CHECK : ''}<span>${escape(test.text)}</span></p>`;

function nav(st) {
  return `<nav class="onb-steps" aria-label="${phrase`Setup steps`}"><a class="onb-logo" href="/" aria-label="${phrase`Datacube`}"><img class="on-light" src="${logoLight}" alt="${phrase`Datacube`}"><img class="on-dark" src="${logoDark}" alt="${phrase`Datacube`}"></a><ol>${STEPS.map((step, i) => {
    const state = i < st.step ? 'done' : i === st.step ? 'on' : '';
    return `<li class="${state}"${i === st.step ? ' aria-current="step"' : ''}><span class="onb-dot">${i < st.step ? CHECK : i + 1}</span>${escape(step.label)}</li>`;
  }).join('')}</ol></nav>`;
}

function workspaceStep(st) {
  const w = st.workspace, zoneList = zones();
  if (!zoneList.includes(w.timezone)) zoneList.unshift(w.timezone);
  return {
    title: phrase('Name your workspace'), sub: phrase('This is how people will see it when they sign in.'),
    body: input('ws-name', phrase('Workspace name'), w.name, 'maxlength="200" autocomplete="organization" required')
      + `<div class="onb-row">${select('ws-locale', phrase('Language'), LOCALES.map(item => option(item.value, item.label, w.locale)).join(''))}${select('ws-timezone', phrase('Time zone'), zoneList.map(zone => option(zone, zone, w.timezone)).join(''))}</div>`,
    skip: phrase('Skip for now'), primary: phrase('Continue'),
  };
}
function tessStep(st) {
  return {
    title: tr('tessAccount.connect'), sub: tr('tessAccount.help'),
    body: st.done.tess ? `<p role="status">${escape(tr('tessAccount.connected'))}</p>` : '',
    back: true, skip: tr('tessAccount.skip'), primary: st.done.tess ? phrase('Continue') : tr('tessAccount.connect'),
  };
}
function emailStep(st) {
  const e = st.email;
  return {
    title: phrase('Send email from Datacube'), sub: phrase('Used for alerts and job notifications. The password is stored encrypted in this installation.'),
    body: `<div class="onb-row">${input('mail-host', phrase('SMTP server'), e.host, 'maxlength="253" autocomplete="off" placeholder="smtp.example.com"')}${select('mail-port', phrase('Port'), EMAIL_PORTS.map(port => option(port, String(port), e.port)).join(''))}</div>`
      + `<div class="onb-row">${input('mail-user', phrase('User'), e.username, 'autocomplete="off"')}${input('mail-password', phrase('Password'), '', `type="password" autocomplete="new-password" placeholder="${e.item ? phrase('Saved') : ''}"`)}</div>`
      + `<div class="onb-row">${input('mail-from', phrase('Send as'), e.from, 'type="email" placeholder="datacube@example.com"')}${input('mail-to', phrase('Send notifications to'), e.recipients, 'placeholder="you@example.com"')}</div>`
      + `<button type="button" class="onb-link" id="mail-test">${phrase`Send test email`}</button>${result(e.test)}`,
    skip: phrase('Skip, no email for now'), back: true, primary: phrase('Continue'),
  };
}
function doneStep(st) {
  return {
    title: phrase("You're all set"), sub: '',
    body: `<ul class="onb-summary">${summary(st.done).map(row => `<li><span>${escape(row.label)}</span><b>${escape(row.value)}</b><button type="button" class="onb-link" data-change="${row.step}">${phrase`Change`}</button></li>`).join('')}</ul><p class="onb-note">${phrase`You can change all of this later in Settings › Workspace admin. Next: invite your team or connect your first data source.`}</p>`,
    secondary: phrase('Invite people'), primary: phrase('Open Datacube'),
  };
}
const VIEWS = {workspace: workspaceStep, tess: tessStep, email: emailStep, done: doneStep};

function draw(st) {
  const id = STEPS[st.step].id, view = VIEWS[id](st);
  const actions = `<div class="onb-actions">${view.skip ? `<button type="button" class="onb-skip" id="onb-skip">${escape(view.skip)}</button>` : '<span></span>'}<span class="onb-go">${view.back ? `<button type="button" class="btn btn-secondary auth-secondary" id="onb-back">${phrase`Back`}</button>` : ''}${view.secondary ? `<button type="button" class="btn btn-secondary auth-secondary" id="onb-secondary">${escape(view.secondary)}</button>` : ''}<button class="btn btn-primary" id="onb-primary">${escape(view.primary)}</button></span></div>`;
  $('#surface').innerHTML = `<main class="auth-page onb"><div class="onb-shell">${nav(st)}<section class="auth-card hc-auth-card onb-card" aria-labelledby="auth-title"><form id="onb-form" novalidate><h1 id="auth-title" class="auth-left">${escape(view.title)}</h1>${view.sub ? `<p class="onb-sub">${escape(view.sub)}</p>` : ''}${view.body}${actions}</form></section></div></main>`;
  document.title = phrase`Set up · ${STEPS[st.step].label} · Datacube`;
  bind(st, id);
  ($('#onb-form input:not([type=radio])') || $('#onb-primary'))?.focus();
}
const go = (st, step) => { st.step = step; draw(st); };
const next = st => go(st, st.step + 1);
const read = id => $('#' + id)?.value ?? '';

function bind(st, id) {
  const form = $('#onb-form');
  $('#onb-back')?.addEventListener('click', () => { keep(st, id); go(st, st.step - 1); });
  $('#onb-skip')?.addEventListener('click', () => { keep(st, id); if (id === 'tess') st.done.tess = ''; next(st); });
  form.querySelectorAll('[data-change]').forEach(button => button.addEventListener('click', () => go(st, STEPS.findIndex(step => step.id === button.dataset.change))));
  if (id === 'email') $('#mail-test').addEventListener('click', () => busy(async () => { keep(st, id); await saveEmail(st); await testEmail(st); }));
  $('#onb-secondary')?.addEventListener('click', () => busy(async () => { await finish(st); st.finish(INVITE_ROUTE); }));
  form.addEventListener('submit', event => {
    event.preventDefault(); keep(st, id);
    if (id === 'done') { void busy(async () => { await finish(st); st.finish(null); }); return; }
    void busy(async () => {
      if (id === 'workspace') await saveWorkspace(st);
      if (id === 'tess' && !st.done.tess) { await connectTess('onboarding'); return; }
      if (id === 'email') { await saveEmail(st); st.done.email = st.email.host; }
      next(st);
    });
  });
}
/** Save what is on the screen before switching steps (passwords and key only until sent). */
function keep(st, id) {
  if (id === 'workspace') Object.assign(st.workspace, {name: read('ws-name'), locale: read('ws-locale'), timezone: read('ws-timezone')});
  if (id === 'email') {
    Object.assign(st.email, {host: read('mail-host'), port: Number(read('mail-port')), username: read('mail-user'), from: read('mail-from'), recipients: read('mail-to')});
    const password = read('mail-password'); if (password) st.email.password = password;
  }
}

async function saveWorkspace(st) {
  const w = st.workspace;
  if (!w.name.trim()) throw new Error(phrase('Enter a name for the workspace, or skip this step.'));
  st.settings = await workspaceSettingsApi.save(st.settings, {name: w.name.trim(), defaultTimezone: w.timezone});
  try {
    const prefs = await preferencesApi.get();
    if (prefs.revision === 1 || prefs.locale !== w.locale) await preferencesApi.save(prefs, {locale: w.locale});
  } catch { /* language stays for Preferences */ }
  st.done.workspace = st.settings.name;
}
async function saveEmail(st) {
  const e = st.email;
  if (e.item && !e.password) return;
  const draft = emailDraft(e, st.adminEmail);
  if (!e.password && e.item === null) throw new Error(phrase('Enter the SMTP password.'));
  e.item = e.item ? await notificationsApi.update(e.item, draft) : await notificationsApi.create(draft);
  e.password = '';
}
async function testEmail(st) {
  const e = st.email;
  e.test = {text: phrase('Sending...')}; draw(st);
  let delivery = await notificationsApi.test(e.item);
  delivery = await notificationsApi.follow(delivery);
  e.test = delivery.state === 'delivered' ? {ok: true, text: phrase`Test email sent to ${emailDraft(e, st.adminEmail).recipients}.`} : {ok: false, text: errorText(lastError(delivery), e.host)};
  draw(st);
}
/** Step by step only ends by recording the workspace settings: so it will not appear again. */
async function finish(st) {
  if (isFresh(st.settings)) st.settings = await workspaceSettingsApi.save(st.settings, {defaultTimezone: st.workspace.timezone});
}
