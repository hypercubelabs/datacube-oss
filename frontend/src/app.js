// Product input. No matter the bootstrap or prototype status.
import './core/browser-crypto.js';
import './styles/tokens.css';
import './styles/base.css';
import './styles/brand.css';
import '../public/auth-assets/auth.css';
import './real/style.css';
import {loadPhrases, setLocale} from './core/i18n.js';
import {startLocale} from './core/start-locale.js';

// Language phrases arrive before the rest of the app. If they don't arrive, the app opens in English.
setLocale(startLocale());
loadPhrases().catch(() => {}).then(() => import('./real/main.js'));
