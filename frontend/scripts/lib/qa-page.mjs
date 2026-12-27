// Functions injected into the pages (replica and real) and utilities shared by the comparator and the scanner.
export const INJECT = String.raw`(() => {
  if (window.__qa) return;
  const vis = (e) => {
    const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0' && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  };
  const label = (e) => (e.getAttribute('aria-label') || e.textContent || e.getAttribute('title') || e.getAttribute('placeholder') || e.value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const SEL = 'button,a[href],input,select,textarea,[role=button],[role=menuitem],[role=tab],[role=switch],[role=checkbox],[role=option],[role=treeitem],[tabindex="0"]';
  window.__qa = {
    vis, label,
    // centro de um elemento visível cujo texto é exatamente t (prefere botões/links)
    findText(t, scope, top) {
      const root = scope ? (document.querySelector(scope) || document) : document;
      const all = [...root.querySelectorAll('button,a,[role=button],[role=menuitem],[role=tab],[role=option],li,span,div,label,input')].filter((e) => vis(e) && label(e) === t);
      if (!all.length) return null;
      if (top) all.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.getBoundingClientRect().left - b.getBoundingClientRect().left); else all.sort((a, b) => (b.matches('button,a,[role=button],[role=menuitem],[role=tab],[role=option]') ? 1 : 0) - (a.matches('button,a,[role=button],[role=menuitem],[role=tab],[role=option]') ? 1 : 0) || a.querySelectorAll('*').length - b.querySelectorAll('*').length);
      const r = all[0].getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    masks(sels, exact, regexes) {
      const out = []; const push = (r) => { if (r.width > 1 && r.height > 1) out.push({ x: r.left - 2, y: r.top - 2, w: r.width + 4, h: r.height + 4 }); };
      for (const s of sels) { try { document.querySelectorAll(s).forEach((e) => { if (vis(e)) push(e.getBoundingClientRect()); }); } catch {} }
      const res = regexes.map((r) => new RegExp(r, 'i'));
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const t = n.nodeValue.trim(); if (!t) continue;
        const p = n.parentElement; if (!p || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(p.tagName)) continue;
        const hit = exact.includes(t) || res.some((r) => r.test(t));
        if (!hit) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        for (const r of range.getClientRects()) if (r.bottom > 0 && r.top < innerHeight) push(r);
      }
      return out;
    },
    paint(rects) {
      document.querySelectorAll('.__qa_mask').forEach((e) => e.remove());
      for (const r of rects) { const d = document.createElement('div'); d.className = '__qa_mask'; d.style.cssText = 'position:fixed;z-index:2147483647;background:#ff00ff;pointer-events:none;left:' + r.x + 'px;top:' + r.y + 'px;width:' + r.w + 'px;height:' + r.h + 'px'; document.documentElement.appendChild(d); }
    },
    freeze() {
      if (document.getElementById('__qa_freeze')) return;
      const s = document.createElement('style'); s.id = '__qa_freeze';
      s.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important}';
      document.documentElement.appendChild(s);
    },
    // conta mutações do DOM (fora das máscaras) desde startMut(): prova que um clique teve efeito na página
    startMut() {
      window.__qaMut = 0;
      if (window.__qaMo) return;
      window.__qaMo = new MutationObserver((l) => { window.__qaMut += l.filter((m) => !(m.target.classList && m.target.classList.contains && m.target.classList.contains('__qa_mask')) && !(m.target.id === '__qa_freeze')).length; });
      window.__qaMo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    },
    muts() { return window.__qaMut || 0; },
    busy() { return document.querySelectorAll('[class*=keleton],[class*=pinner],[role=progressbar],[aria-busy=true],[class*=oading]').length; },
    sig() { return document.body ? document.body.innerText.length + ':' + document.body.getElementsByTagName('*').length : '0'; },
    // traz o i-ésimo controle da última controls() para dentro da área rolável que o corta e diz se o clique no centro o alcança
    reveal(i) {
      const e = (window.__qaEls || [])[i]; if (!e) return null;
      try { e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
      const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, hit: !!hit && (e === hit || e.contains(hit)) };
    },
    controls() {
      const seen = new Set(); const out = []; window.__qaEls = [];
      document.querySelectorAll(SEL).forEach((e) => {
        if (!vis(e) || seen.has(e) || e.closest('.__qa_mask')) return;
        if (e.tagName === 'INPUT' && ['hidden'].includes(e.type)) return;
        if (['DIV', 'SECTION', 'MAIN', 'UL'].includes(e.tagName) && !e.getAttribute('role') && e.getAttribute('tabindex') === '0') return; // regiões roláveis, não controles
        const rr = e.getBoundingClientRect(); const top = document.elementFromPoint(rr.left + rr.width / 2, rr.top + rr.height / 2); if (top && !(e === top || e.contains(top) || top.contains(e))) return; // coberto por outro elemento (ex.: janela modal)
        seen.add(e); window.__qaEls.push(e);
        const r = e.getBoundingClientRect();
        out.push({ tag: e.tagName.toLowerCase(), role: e.getAttribute('role') || '', label: label(e), disabled: e.disabled === true || e.getAttribute('aria-disabled') === 'true', x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, type: e.type || '' });
      });
      return out;
    },
  };
})()`;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function click(page, x, y) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

export async function clickText(page, text, scope, top, waitMs = 0) {
  const t0 = Date.now(); let pt = null;
  for (;;) {
    pt = await page.evaluate(`window.__qa.findText(${JSON.stringify(text)},${JSON.stringify(scope || null)},${top ? 'true' : 'false'})`);
    if (pt || Date.now() - t0 >= waitMs) break;
    await sleep(400);
  }
  if (!pt) return false;
  await click(page, pt.x, pt.y);
  return true;
}

// Click one step of the script with effect proof: wait for the target to appear (until waitMs) and if the click does not touch DOM, repeat
// (up to 3 attempts). Returns { okay, why?, semEfeito } — semEfeito marks a click that continued without effect (it may be
// legitimate, like clicking on something already active; the comparator decides if it repeats the entire state).
export async function clickStep(page, step, { waitMs = 0, settleMs = 4000, tries = 3 } = {}) {
  let semEfeito = false;
  for (let i = 0; i < tries; i++) {
    await page.evaluate('window.__qa.startMut()');
    if (!(await clickText(page, step.click, step.in, step.top, i === 0 ? waitMs : 1500))) return { ok: false, why: 'no_click_target' };
    await settle(page, settleMs);
    const m = await page.evaluate('window.__qa.muts()');
    if (m > 0) return { ok: true, semEfeito: false };
    semEfeito = true;
    await sleep(1200);
  }
  return { ok: true, semEfeito };
}

// Ensures that the tab is visible (aba in the background or hidden window freezes rendering and swallows clicks).
export async function ensureVisible(page) {
  try { await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch {}
  let v = await page.evaluate('document.visibilityState');
  if (v !== 'visible') { try { await page.send('Page.bringToFront'); } catch {} await sleep(800); v = await page.evaluate('document.visibilityState'); }
  return v;
}

// Wait for the page to settle: DOM signature stable and without esqueletos/spinners (limit in ms).
export async function settle(page, limit = 14000) {
  const t0 = Date.now(); let last = ''; let stable = 0;
  while (Date.now() - t0 < limit) {
    await sleep(350);
    let sig = '';
    try { sig = await page.evaluate('window.__qa ? (window.__qa.sig()+"|"+window.__qa.busy()) : "none"'); } catch { continue; }
    const busy = Number(sig.split('|')[1] || 0);
    if (sig === last) stable++; else stable = 0;
    last = sig;
    if (stable >= (busy === 0 ? 3 : 7)) return { loaded: true, ms: Date.now() - t0 };
  }
  return { loaded: false, ms: Date.now() - t0 };
}

export const SEED_VAZIO = { version: 1, preferences: { theme: 'system', collapsed: false, groups: {} } };

export function seedScript(seed) {
  return `try{if(!sessionStorage.getItem('__qa_seeded')){localStorage.setItem('databricks.local.v1',${JSON.stringify(JSON.stringify(seed))});sessionStorage.setItem('__qa_seeded','1')}}catch(e){}`;
}
