// A minimal browser for Node: enough of window, document and storage to boot the app and render its screens.
// Used by the screen tests together with hooks.mjs (CSS, SVG and JSON imports as Vite resolves them).
export function installDom({hash = '#/home'} = {}) {
  const g = globalThis;
  g.innerWidth = 1400; g.innerHeight = 900;
  g.MutationObserver = class { observe() {} disconnect() {} };
  g.requestAnimationFrame = f => setTimeout(f, 0);
  // A screen clock (winding text, periodic update) does not hold the test process.
  const every = g.setInterval;
  g.setInterval = (...args) => { const timer = every(...args); timer.unref?.(); return timer; };
  g.cancelAnimationFrame = clearTimeout;
  g.CSS = {escape: s => s};
  const store = {};
  g.localStorage = {getItem: k => store[k] ?? null, setItem(k, v) { store[k] = String(v); }, removeItem(k) { delete store[k]; }};
  g.sessionStorage = g.localStorage;
  const writes = [];
  const el = () => new Proxy({style: {setProperty(name,value){this[name]=String(value);},removeProperty(name){const value=this[name]||'';delete this[name];return value;}}, dataset: {}, classList: {add() {}, remove() {}, toggle() {}, contains: () => false}, children: [], _h: '',
    set innerHTML(v) { writes.push(v); this._h = v; }, get innerHTML() { return this._h; },
    querySelector: () => null, querySelectorAll: () => [], closest: () => null, matches: () => false, getBoundingClientRect: () => ({left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0}),
    getClientRects: () => [], addEventListener() {}, removeEventListener() {}, focus() {}, replaceChildren() {}, setAttribute() {}, getAttribute: () => null, remove() {}, appendChild() {}, insertAdjacentHTML() {}},
  {get: (t, k) => (k in t ? t[k] : undefined), set: (t, k, v) => { t[k] = v; return true; }});
  const nodes = {};
  g.document = {getElementById: () => el(), body: el(), head: el(), documentElement: el(), activeElement: null, querySelector: s => nodes[s] ?? (nodes[s] = el()), querySelectorAll: () => [], addEventListener() {}, createElement: () => el(), cookie: '', title: '', hasFocus: () => true};
  const handlers = {};
  g.window = g;
  g.addEventListener = (type, fn) => { (handlers[type] ??= []).push(fn); };
  g.removeEventListener = () => {};
  g.dispatchEvent = () => true;
  g.location = {hash, pathname: '/', search: '', origin: 'http://localhost', assign() {}, replace(h) { this.hash = h; }};
  g.history = {replaceState() {}, pushState() {}};
  g.matchMedia = () => ({matches: false, addEventListener() {}});
  g.fetch = async () => ({ok: false, status: 404, headers: {get: () => null}, json: async () => ({code: 'not_found'})});
  Object.defineProperty(g, 'navigator', {value: {clipboard: {}, userAgent: 'node'}, configurable: true});
  const main = () => [...writes].reverse().find(w => w.includes('id="main-content"'));
  return {writes, handlers, page: () => /data-keep="page:([a-z-]*)"/.exec(main() || '')?.[1], html: () => main() || ''};
}
