// The footer switches identity screens between English and Brazilian Portuguese.
// Login, registration and account recovery share the language preference.
const KEY = 'datacube.auth.lang';
const TEXT = {
  en: {
    switchTo: 'Português (Brasil)', privacy: 'Privacy Notice', terms: 'Terms of Use',
    login: 'Log in', email: 'Email', password: 'Password', continueEmail: 'Continue with email', continue: 'Continue',
    noAccount: "Don't have an account?", signUp: 'Sign up', forgot: 'Forgot password?', useOther: 'Use a different email',
    required: 'Required', invalidEmail: 'Invalid email', badLogin: 'The email or password is incorrect. Try again.',
    signupTitle: 'Sign up', signupSub: 'Create the first administrator account for this installation.',
    inviteSub: 'You were invited to join this Datacube workspace. Choose a password to create your account.',
    confirmPassword: 'Confirm password', createAccount: 'Continue', haveAccount: 'Already using Datacube?',
    terms1: 'By continuing, you agree to the Datacube', terms2: 'and', termsEnd: '.',
    introTitle: 'Get started with Datacube', introSub: 'Model the company. Then run it.',
    intro1: 'Connect the systems you already use', intro2: 'Model your operation as linked objects',
    intro3: 'Approve each action before it runs', intro4: 'Ask Tess, the AI that works on your model',
    passwordMismatch: 'The passwords do not match.', passwordRule: 'Use at least 14 characters and no more than 72 bytes.',
    failedTitle: 'Log in', failed: 'We could not complete sign-in. Try again.', tryAgain: 'Try again',
    errorTitle: 'Sign-in could not be completed', errorSub: 'Your sign-in request may have expired.',
    setupClosed: 'This installation already has an administrator account. Ask your administrator for access, or log in.',
    resetTitle: 'Reset your password', resetSub: 'Use the recovery key you saved for your account. This installation does not send password-reset emails.',
    recoveryKey: 'Recovery key', resetPassword: 'Reset password', backToLogin: 'Back to log in',
  },
  pt: {
    switchTo: 'English', privacy: 'Aviso de Privacidade', terms: 'Termos de Uso',
    login: 'Iniciar sessão', email: 'E-mail', password: 'Senha', continueEmail: 'Continuar com e-mail', continue: 'Continuar',
    noAccount: 'Não tem conta?', signUp: 'Inscrever-se', forgot: 'Esqueceu a senha?', useOther: 'Usar outro e-mail',
    required: 'Obrigatório', invalidEmail: 'E-mail inválido', badLogin: 'O e-mail ou a senha estão incorretos. Tente de novo.',
    signupTitle: 'Inscrever-se', signupSub: 'Crie a primeira conta de administrador desta instalação.',
    inviteSub: 'Você foi convidado para este workspace do Datacube. Escolha uma senha para criar sua conta.',
    confirmPassword: 'Confirmar senha', createAccount: 'Continuar', haveAccount: 'Já está usando o Datacube?',
    terms1: 'Ao continuar, você concorda com o', terms2: 'e com os', termsEnd: ' do Datacube.',
    introTitle: 'Comece a usar o Datacube', introSub: 'Modele a empresa. Depois, opere.',
    intro1: 'Conecte os sistemas que você já usa', intro2: 'Modele a operação como objetos ligados',
    intro3: 'Aprove cada ação antes de ela rodar', intro4: 'Pergunte à Tess, a IA que trabalha no seu modelo',
    passwordMismatch: 'As senhas não conferem.', passwordRule: 'Use pelo menos 14 caracteres e no máximo 72 bytes.',
    failedTitle: 'Iniciar sessão', failed: 'Não conseguimos concluir o login. Tente de novo.', tryAgain: 'Tentar de novo',
    errorTitle: 'Não foi possível concluir o login', errorSub: 'O pedido de login pode ter expirado.',
    setupClosed: 'Esta instalação já tem uma conta de administrador. Peça acesso ao administrador ou inicie sessão.',
    resetTitle: 'Redefinir a senha', resetSub: 'Use a chave de recuperação que você guardou. Esta instalação não envia e-mails de redefinição de senha.',
    recoveryKey: 'Chave de recuperação', resetPassword: 'Redefinir senha', backToLogin: 'Voltar para o login',
  },
};
export const LINKS = {privacy: 'https://hypercubelabs.xyz/privacidade/', terms: 'https://hypercubelabs.xyz/termos/'};
export function lang() {
  try { const saved = localStorage.getItem(KEY); if (saved === 'en' || saved === 'pt') return saved; } catch {}
  return /^pt\b/i.test(navigator.language || '') ? 'pt' : 'en';
}
export const t = key => TEXT[lang()][key] ?? TEXT.en[key] ?? key;
export function translate(root = document) {
  document.documentElement.lang = lang() === 'pt' ? 'pt-BR' : 'en';
  root.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-placeholder]').forEach(el => { el.placeholder = t(el.dataset.i18nPlaceholder); });
  root.querySelectorAll('[data-i18n-label]').forEach(el => { el.setAttribute('aria-label', t(el.dataset.i18nLabel)); });
}
// Footer: language and legal links. Language change redesigns the screen without reloading.
export function legal(onChange) {
  const nav = document.createElement('nav'); nav.className = 'auth-legal'; nav.setAttribute('aria-label', 'Legal');
  const draw = () => {
    nav.replaceChildren();
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.textContent = t('switchTo');
    toggle.onclick = () => { try { localStorage.setItem(KEY, lang() === 'pt' ? 'en' : 'pt'); } catch {} translate(); draw(); onChange?.(); };
    nav.append(toggle);
    for (const key of ['privacy', 'terms']) { const a = document.createElement('a'); a.href = LINKS[key]; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = t(key); nav.append(a); }
  };
  draw();
  return nav;
}
const ALERT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-.75 3.5h1.5v5h-1.5v-5Zm0 6h1.5V12h-1.5v-1.5Z"/></svg>';
// Error under the field, such as "Required" and "Invalid email" in the reference. Returns true when the field is valid.
export function check(input, rule = 'email') {
  const field = input.closest('.auth-field');
  let box = field.querySelector('.auth-field-error');
  if (!box) { box = document.createElement('div'); box.className = 'auth-field-error'; box.id = `${input.id}-error`; box.setAttribute('role', 'alert'); field.append(box); input.setAttribute('aria-describedby', box.id); }
  const value = input.value.trim();
  const key = !value ? 'required' : rule === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? 'invalidEmail' : '';
  field.classList.toggle('is-invalid', !!key);
  input.setAttribute('aria-invalid', key ? 'true' : 'false');
  box.innerHTML = key ? `${ALERT}<span>${t(key)}</span>` : '';
  return !key;
}
