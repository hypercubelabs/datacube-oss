// Minimum CDP client (WebSocket native of Node >= 22). No dependencies.
export async function cdpJson(port, path, method = 'GET') {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method });
  if (!res.ok) throw new Error(`CDP ${path}: HTTP ${res.status}`);
  return res.json();
}

export async function newTab(port, url = 'about:blank') {
  return cdpJson(port, `/json/new?${encodeURIComponent(url)}`, 'PUT');
}

export async function closeTab(port, id) {
  try { await fetch(`http://127.0.0.1:${port}/json/close/${id}`); } catch {}
}

export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error('ws error')); });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { ok, fail } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? fail(new Error(msg.error.message)) : ok(msg.result);
    } else for (const l of listeners) l(msg);
  };
  const send = (method, params = {}, timeout = 30000) => new Promise((ok, fail) => {
    const n = ++id;
    const t = setTimeout(() => { pending.delete(n); fail(new Error(`timeout ${method}`)); }, timeout);
    pending.set(n, { ok: (r) => { clearTimeout(t); ok(r); }, fail: (e) => { clearTimeout(t); fail(e); } });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const on = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  const evaluate = async (expression, timeout = 30000) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return { send, on, evaluate, sleep, close: () => ws.close() };
}

export async function viewport(page, width, height, mobile = false) {
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
}

export async function setScheme(page, dark) {
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}

export async function screenshot(page, clip) {
  const r = await page.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
  return Buffer.from(r.data, 'base64');
}
