// A tab left open across an update keeps the old bundle. The entry script of the served page names its build; when it differs
// from the one this tab loaded, the next navigation reloads the page (the hash, so the route, is kept).
const entry = html => /<script[^>]*type="module"[^>]*src="([^"]*\/assets\/[^"]+\.js)"/.exec(html)?.[1] || null;
const loaded = () => { try { const src = document.querySelector('script[type=module][src*="/assets/"]')?.getAttribute('src'); return src ? entry(`<script type="module" src="${src}">`) : null; } catch { return null; } };
export const _entry = entry;
let current = null, checkedAt = 0, stale = false, firstRoute = true;
export const frontVersion = {
  // Resolves true once the server serves another build. Asks at most every 30 s.
  async check() {
    if (stale) return true;
    current ??= loaded();
    if (!current || Date.now() - checkedAt < 30000) return false;
    checkedAt = Date.now();
    try {
      const response = await fetch('/', {cache: 'no-store', credentials: 'same-origin', headers: {Accept: 'text/html'}, signal: AbortSignal.timeout(5000)});
      if (!response.ok) return false;
      const served = entry(await response.text());
      if (served && served !== current) stale = true;
    } catch { /* offline or blocked: keep this build */ }
    return stale;
  },
  // Called at the start of each navigation: reloads when an update was seen. After the reload the tab runs the served build, so it cannot loop.
  reloadIfStale() {
    if (firstRoute) { firstRoute = false; frontVersion.check(); return false; }
    frontVersion.check();
    if (!stale) return false;
    stale = false;
    location.reload();
    return true;
  },
};
