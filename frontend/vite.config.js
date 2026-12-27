import {defineConfig} from 'vite';
// Gateway serves dist/, /v1, /dex and /auth/config.json at the same origin.
// Nunca reescrever issuer/redirectUri nem servir snapshots /legacy.
export default defineConfig({server:{host:'127.0.0.1',watch:{ignored:['**/public/vendor/**']}}});
