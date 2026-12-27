import {store} from './store.js';
// The theme comes from the server preferences (GET/PUT /v1/preferences), loaded into the login; until they arrive, follow the system.
let userPrefs=null;
export const userPreferences=()=>userPrefs;
export function setUserPrefs(value){userPrefs=value;if(typeof document!=='undefined'&&document.documentElement.dataset.theme!==undefined)applyPrefs();}
export function effectiveTheme(){const theme=userPrefs?.theme||'system';return theme==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):theme;}
if(typeof matchMedia!=='undefined')matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change',()=>{if((userPrefs?.theme||'system')==='system'&&typeof document!=='undefined')applyPrefs();});
export {skin} from './skin.js';
export function applyPrefs(){const theme=effectiveTheme();document.documentElement.dataset.theme=theme;document.documentElement.dataset.brand='datacube';document.documentElement.dataset.collapsed=String(store.get().preferences.collapsed);document.cookie=`datacube-local-theme=${theme}; Path=/; SameSite=Strict`;}
