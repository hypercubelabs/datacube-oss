// Ask for the email address first, then the password. Without JavaScript, both fields appear together.
// Other provider pages only need translated labels and the footer.
import {check, legal, t, translate} from './auth-i18n.js';

const recheck = () => document.querySelectorAll('.auth-field.is-invalid input').forEach(input => check(input, input.type === 'email' ? 'email' : 'required'));
translate();
document.querySelector('.auth-page').append(legal(recheck));

const form = document.getElementById('login-form');
if (form) {
  const email = document.getElementById('login');
  const password = document.getElementById('password');
  const submit = document.getElementById('login-submit');
  const parts = {email: document.getElementById('email-field'), identity: document.getElementById('identity'), password: document.getElementById('password-field'), links: document.getElementById('password-links')};
  const step = name => {
    const onEmail = name === 'email';
    form.dataset.step = name;
    parts.email.hidden = !onEmail;
    parts.identity.hidden = onEmail;
    parts.password.hidden = onEmail;
    parts.links.hidden = onEmail;
    password.disabled = onEmail;
    submit.dataset.i18n = onEmail ? 'continueEmail' : 'continue';
    submit.textContent = t(submit.dataset.i18n);
    document.getElementById('identity-email').textContent = email.value.trim();
    (onEmail ? email : password).focus();
  };
  step(form.dataset.step === 'password' && email.value ? 'password' : 'email');
  email.addEventListener('input', () => { if (parts.email.classList.contains('is-invalid')) check(email); });
  document.getElementById('use-other').addEventListener('click', event => {
    event.preventDefault();
    password.value = '';
    document.querySelector('.auth-error')?.remove();
    step('email');
  });
  form.addEventListener('submit', event => {
    if (form.dataset.step === 'email') { event.preventDefault(); if (check(email)) step('password'); return; }
    if (!check(password, 'required')) event.preventDefault();
  });
}
