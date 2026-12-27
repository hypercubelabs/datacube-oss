import {spinner} from '../shell/skeletons.js';
import {authMutation, signIn, mfaMutation} from './auth.js';
import {loadPhrases, phrase, setLocale, t as tr} from '../core/i18n.js';
import {mfaCode, mfaError} from '../services/mfa-bodies.js';
import {$, busy, escape, showProblem} from './ui.js';
import logoLight from '../assets/brand/logo-light.svg?inline';
import logoDark from '../assets/brand/logo-dark.svg?inline';

// Texts and language footer are the same as the identity provider screens (public/auth-assets).
let i18n;
const i18nUrl = '/auth-assets/auth-i18n.js';
const ready = import(/* @vite-ignore */ i18nUrl).then(module => { i18n = module; }, () => {});
// Changing the language on the footer is also valid for the phrases of the app used on these screens (core/i18n.js).
const syncLanguage = async () => {
  if (i18n) setLocale(i18n.lang() === 'pt' ? 'pt-BR' : 'en');
  await loadPhrases().catch(() => {});
};
const followLanguage = redraw => async () => { await syncLanguage(); redraw?.(); };
const t = key => i18n ? i18n.t(key) : key;
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
export function frame(title, body, {sub = '', below = '', setup = false, redraw} = {}) {
  const intro = setup ? `<aside class="auth-intro"><h2>${escape(t('introTitle'))}</h2><p>${escape(t('introSub'))}</p><ul>${['intro1','intro2','intro3','intro4'].map(key => `<li>${CHECK}<span>${escape(t(key))}</span></li>`).join('')}</ul></aside>` : '';
  const stack = `<div class="auth-main"><div class="auth-stack"><a class="auth-logo" href="/" aria-label="${phrase`Datacube`}"><img class="on-light" src="${logoLight}" alt="${phrase`Datacube`}"><img class="on-dark" src="${logoDark}" alt="${phrase`Datacube`}"></a><section class="auth-card hc-auth-card" aria-labelledby="auth-title"><h1 id="auth-title">${escape(title)}</h1>${sub?`<p class="auth-sub">${escape(sub)}</p>`:''}${body}</section>${below?`<p class="auth-below">${below}</p>`:''}</div></div>`;
  $('#surface').innerHTML = setup ? `<main class="auth-page auth-setup">${intro}<div class="auth-side">${stack}</div></main>` : `<main class="auth-page hc-auth">${stack}</main>`;
  if (!i18n) return;
  (setup ? $('.auth-side') : $('.auth-page')).append(i18n.legal(followLanguage(redraw)));
}
const field = (id, label, type, extra = '') => `<div class="auth-field field"><label class="label" for="${id}">${escape(label)}</label><input class="input" id="${id}" name="${id}" type="${type}" ${extra}></div>`;
const passwordFields = () => field('password', t('password'), 'password', 'autocomplete="new-password" minlength="14" maxlength="72" required') + field('confirm-password', t('confirmPassword'), 'password', 'autocomplete="new-password" minlength="14" maxlength="72" required');
// In the invitation the e-mail is the invitation: appears filled and locked (the server refuses another).
const emailField = (invited = '') => `<div class="auth-field field"><label class="auth-sr label" for="email">${escape(t('email'))}</label><input class="input" id="email" name="email" type="email" placeholder="${escape(t('email'))}" autocomplete="username" maxlength="254" required${invited ? ` value="${escape(invited)}" readonly` : ''}></div>`;
const below = (text, href, link) => `${escape(text)} <a href="${href}">${escape(link)}</a>`;
function validate(form) {
  let ok = true;
  form.querySelectorAll('input[required]').forEach(input => { if (i18n && !i18n.check(input, input.type === 'email' ? 'email' : 'required')) ok = false; });
  return ok;
}
function accountValues(form) {
  const values = new FormData(form);
  if (values.get('password') !== values.get('confirm-password')) throw new Error(t('passwordMismatch'));
  const password = String(values.get('password'));
  if (password.length < 14 || new TextEncoder().encode(password).length > 72) throw new Error(t('passwordRule'));
  return {email:String(values.get('email')).trim(), password};
}
export async function showAuthFailed() {
  await ready;
  frame(t('failedTitle'), `<p class="auth-sub">${escape(t('failed'))}</p><a class="auth-primary btn btn-primary" href="/auth/login">${escape(t('tryAgain'))}</a><div class="auth-links"><a href="/auth/recovery">${escape(t('forgot'))}</a></div>`, {redraw: showAuthFailed});
}
export async function showAuthUnavailable(error) {
  await ready;
  await syncLanguage();
  // The warning is off the card and you need to follow the language change as well.
  const draw = () => {
    frame(phrase('Unable to connect'), `<p class="auth-sub">${phrase`Datacube could not verify your session. Reload to try again.`}</p><button class="btn btn-primary" id="reload">${phrase`Reload`}</button>`, {redraw: draw});
    $('#reload').onclick = () => location.reload();
    showProblem(error instanceof TypeError ? undefined : error);
  };
  draw();
}
// Without invitation, it is the first administrator account of the installation; with invitation, it is the guest person's account for workspace.
export async function showSetup(invitation = null) {
  await ready;
  const invited = invitation?.email || '';
  const terms = `<p class="auth-terms">${escape(t('terms1'))} <a href="${i18n.LINKS.privacy}" target="_blank" rel="noopener noreferrer">${escape(t('privacy'))}</a> ${escape(t('terms2'))} <a href="${i18n.LINKS.terms}" target="_blank" rel="noopener noreferrer">${escape(t('terms'))}</a>${escape(t('termsEnd'))}</p>`;
  frame(t('signupTitle'), `<form id="setup-form" novalidate>${emailField(invited)}${passwordFields()}${terms}<button class="btn btn-primary btn-block">${escape(t('createAccount'))}</button></form>`, {sub:t(invited ? 'inviteSub' : 'signupSub'), below:below(t('haveAccount'), '/auth/login', t('login')), setup:true, redraw:() => showSetup(invitation)});
  $('#setup-form').onsubmit = event => {
    event.preventDefault(); const form = event.currentTarget;
    if (!validate(form)) return;
    void busy(async () => { const body = accountValues(form); form.querySelectorAll('input[type=password]').forEach(input => { input.value = ''; }); await authMutation('/auth/setup/account', body); signIn(); });
  };
}
export async function showRecovery(authenticated = false) {
  if (authenticated) {
    frame(phrase('Account recovery'), `<p class="auth-sub">${phrase`Generate a new recovery key if you lost the previous one. Your previous key will stop working immediately. A recent sign-in is required.`}</p><label class="auth-check"><input id="replace-confirm" type="checkbox">${phrase`Replace my existing recovery key.`}</label><button class="btn btn-primary" id="replace-key" disabled>${phrase`Generate new recovery key`}</button><div class="auth-links"><a href="/">${phrase`Back to Home`}</a><a href="/auth/login">${phrase`Sign in again`}</a></div>`);
    $('#replace-confirm').onchange = event => { $('#replace-key').disabled = !event.target.checked; };
    $('#replace-key').onclick = () => busy(async () => {
      try { const result = await authMutation('/auth/recovery/enroll', {replace:true}); showRecoveryKey(result.recoveryKey, () => location.assign('/')); }
      catch (error) { if (error.status === 401) signIn(); else throw error; }
    });
    return;
  }
  await ready;
  frame(t('resetTitle'), `<form id="recovery-form" novalidate>${emailField()}${field('recovery-key', t('recoveryKey'), 'password', 'autocomplete="off" required')}${passwordFields()}<button class="btn btn-primary btn-block">${escape(t('resetPassword'))}</button></form>`, {sub:t('resetSub'), below:`<a href="/auth/login">${escape(t('backToLogin'))}</a>`, redraw:() => showRecovery(false)});
  $('#recovery-form').onsubmit = event => {
    event.preventDefault(); const form = event.currentTarget;
    if (!validate(form)) return;
    void busy(async () => { const body = {...accountValues(form), recoveryKey:form.elements['recovery-key'].value.trim()}; form.querySelectorAll('input[type=password]').forEach(input => { input.value = ''; }); const result = await authMutation('/auth/recovery/reset', body); showRecoveryKey(result.recoveryKey, signIn); });
  };
}
export function showEnrollment(onComplete) {
  frame(phrase('Protect your account'), `<p class="auth-sub">${phrase`Save a recovery key so you can reset your password if you forget it. Keep it in a password manager or another private place.`}</p><button class="btn btn-primary" id="create-recovery">${phrase`Generate recovery key`}</button><div class="auth-links"><a href="/auth/login">${phrase`Already generated a key? Sign in again`}</a></div>`);
  $('#create-recovery').onclick = () => busy(async () => { const result = await authMutation('/auth/recovery/enroll'); showRecoveryKey(result.recoveryKey, onComplete); });
}
function showRecoveryKey(key, onComplete) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error(phrase('The server returned an invalid recovery key.'));
  frame(phrase('Save your recovery key'), `<p class="auth-sub">${phrase`This key is shown only once. Anyone with this key and your email can reset your password. Do not share it.`}</p><div class="auth-key" id="recovery-value" data-brand-skip></div><button id="download-key" class="auth-secondary btn btn-secondary">${phrase`Download recovery key`}</button><label class="auth-check"><input id="key-saved" type="checkbox">${phrase`I saved my recovery key in a private place.`}</label><button class="btn btn-primary" id="continue" disabled>${phrase`Continue`}</button>`);
  $('#recovery-value').textContent = key;
  $('#download-key').onclick = () => {
    const url = URL.createObjectURL(new Blob([phrase`Datacube recovery key\n${key}\nKeep this file private.\n`], {type:'text/plain'}));
    const link = document.createElement('a'); link.href = url; link.download = 'datacube-recovery-key.txt'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  $('#key-saved').onchange = event => { $('#continue').disabled = !event.target.checked; };
  $('#continue').onclick = () => { key = ''; $('#recovery-value').textContent = ''; onComplete(); };
}

// Second step of login (SET-06): password passed and session only goes in API after authenticator code or recovery.
export async function showMfaChallenge(onComplete, recovery = false) {
  await ready;
  const label = recovery ? tr('mfa.recoveryCode') : tr('mfa.code');
  frame(tr('mfa.challengeTitle'), `<form id="mfa-form" novalidate><div class="auth-field field"><label class="label" for="mfa-code">${escape(label)}</label><input class="input" id="mfa-code" name="code" ${recovery ? 'autocomplete="off" spellcheck="false" maxlength="19"' : 'inputmode="numeric" autocomplete="one-time-code" maxlength="7"'} required autofocus></div><p class="auth-error" id="mfa-error" role="alert" hidden></p><button class="btn btn-primary btn-block">${escape(tr('mfa.verify'))}</button></form><div class="auth-links"><a href="#" id="mfa-switch">${escape(tr(recovery ? 'mfa.useApp' : 'mfa.useRecovery'))}</a><a href="#" id="mfa-other">${escape(tr('mfa.otherAccount'))}</a></div>`,
    {sub: tr(recovery ? 'mfa.recoveryLead' : 'mfa.challengeLead'), redraw: () => showMfaChallenge(onComplete, recovery)});
  const fail = text => { const box = $('#mfa-error'); box.textContent = text; box.hidden = false; $('#mfa-code').focus(); };
  $('#mfa-switch').onclick = event => { event.preventDefault(); void showMfaChallenge(onComplete, !recovery); };
  $('#mfa-other').onclick = event => { event.preventDefault(); void busy(async () => { try { await authMutation('/auth/logout'); } catch { /* pending session may have won */ } signIn(); }); };
  $('#mfa-form').onsubmit = event => {
    event.preventDefault();
    let code;
    try { code = mfaCode($('#mfa-code').value); } catch (error) { fail(error.message); return; }
    void busy(async () => {
      try { await mfaMutation('/auth/mfa/verify', {code}); $('#mfa-code').value = ''; onComplete(); }
      catch (error) {
        // Pending session expired (5 min) or changed: return to login instead of asking for code for nothing.
        if (error.status === 401 || error.status === 409 || (error.status === 403 && error.code === 'forbidden')) { fail(tr('mfa.expired')); setTimeout(signIn, 1500); return; }
        fail(mfaError(error));
      }
    });
  };
}

export async function showSetupClosed() {
  await ready;
  frame(t('signupTitle'), `<p class="auth-sub">${escape(t('setupClosed'))}</p><a class="auth-primary btn btn-primary" href="/auth/login">${escape(t('login'))}</a>`, {setup:true, redraw:showSetupClosed});
}

// When reloading there is no card or title: empty screen and only if the check takes time, the indicator in the center (such as reference).
export function showAuthPending() { $('#surface').innerHTML = '<main class="auth-loading" aria-busy="true"><div class="auth-loading-spin">' + spinner('large', phrase('Loading')) + '</div></main>'; }
