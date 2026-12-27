// Pick a language before the API returns the saved preference.
// Share the login language key with public/auth-assets/auth-i18n.js.
import {resolveLocale} from './i18n.js';

const KEY = 'datacube.auth.lang', RELOAD_KEY = 'datacube-locale-reload';
const read = (storage, key) => { try { return globalThis[storage].getItem(key); } catch { return null; } };
const write = (storage, key, value) => { try { if (value === null) globalThis[storage].removeItem(key); else globalThis[storage].setItem(key, value); return true; } catch { return false; } };

export const startLocale = () => resolveLocale({preference: read('localStorage', KEY), browser: typeof navigator === 'undefined' ? [] : [...(navigator.languages ?? []), navigator.language]});
// Login uses the base language, for example pt for pt-BR.
export const rememberLocale = code => write('localStorage', KEY, String(code).split('-')[0]);
// Some modules read translated text on import. Reload once when the saved preference differs.
// Skip the reload if the browser cannot persist the marker, preventing a reload loop.
export function shouldReloadFor(code, started) {
  if (code === started) { write('sessionStorage', RELOAD_KEY, null); return false; }
  if (read('sessionStorage', RELOAD_KEY) === code) return false;
  return rememberLocale(code) && write('sessionStorage', RELOAD_KEY, code);
}
