// DAT-213: The only loading indicator is the official spinner (shell/skeletons.js): hexagon stopped with the trace running.
// Nothing rotates the element (animation/transform rotate) into .tc-tl-spin or the card ancestors, and no ring of edge rotates in its place.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';

const root = new URL('../src/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const walk = dir => readdirSync(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? walk(path) : [path]; });
const css = walk(join(root, 'styles')).filter(f => f.endsWith('.css')).map(f => [f, readFileSync(f, 'utf8')]);
const rules = css.flatMap(([file, text]) => [...text.matchAll(/([^{}@][^{}]*)\{([^{}]*)\}/g)].map(m => ({file, selector: m[1].trim(), body: m[2]})));
const ANCESTORS = /(^|[\s,>+~])(\.tc-tl-spin|\.tc-tl-card|\.tc-tl-row|\.tc-tl-list|\.tc-tl|\.tc-answer|\.loading-spinner|\.loading-hex|\.loading-track)\b/;

test('No rules spinner or his ancestors on the card', () => {
  const bad = rules.filter(r => ANCESTORS.test(r.selector) && /rotate|animation\s*:\s*[^;]*(spin|rotate)/i.test(r.body) && !/\.tc-tl-head/.test(r.selector));
  assert.deepEqual(bad.map(r => r.file + ' ' + r.selector), []);
});
test('the trace runs along the contour (dashoffset), without rotation of the element.', () => {
  const run = css.map(([, t]) => t).join('\n');
  assert.match(run, /@keyframes loading-run\{to\{stroke-dashoffset:-24\}\}/);
  assert.ok(!/@keyframes[^{]*\{[^@]*rotate\(360/.test(run.replace(/@keyframes tess-[^}]*\}[^}]*\}/g, '')), 'none @keyframes rotate 360 degrees');
});
test('The card uses the official spinner and no ring edge rotates elsewhere', () => {
  const timeline = readFileSync(join(root, 'components/tess-timeline.js'), 'utf8');
  assert.match(timeline, /tc-tl-spin">\$\{helpers\.cube\}/);
  assert.ok(!/hexSpinner|skeletons\.js|loading-spinner/.test(timeline), 'card does not use generic hexagon');
  const ring = rules.filter(r => /border-radius:\s*50%/.test(r.body) && /border-top-color|border-color/.test(r.body) && /animation/.test(r.body));
  assert.deepEqual(ring.map(r => r.file + ' ' + r.selector), []);
  assert.ok(!walk(root).filter(f => f.endsWith('.js')).some(f => /dc-spinner/.test(readFileSync(f, 'utf8'))));
});
test('card in progress renders the Tess cube; no progress, nothing', async () => {
  const {timelineHtml} = await import(new URL('../src/components/tess-timeline.js', import.meta.url).href);
  const helpers = {icon: () => '', chip: () => '', toolCard: () => '', cube: '<svg class="tess-cube" data-tess="think"></svg>'};
  const view = steps => timelineHtml({id: 'x', steps, running: true, open: true, header: 'Thinking', openTools: new Set(), tc: null, decide: () => false}, helpers);
  const running = view([{id: 'a', state: 'running', toolName: 'find_tables', input: '{"query":"q"}'}]);
  assert.match(running, /tc-tl-spin"><svg class="tess-cube" data-tess="think"/);
  assert.ok(!/loading-spinner|loading-hex|tc-tl-ring/.test(running));
  const done = view([{id: 'a', state: 'done', toolName: 'find_tables', input: '{"query":"q"}', found: []}]);
  assert.ok(!done.includes('tc-tl-spin'));
});
test('the trace of the hexagon continues from where it was at each redesign (phase by clock)', async () => {
  const {spinner} = await import(new URL('../src/shell/skeletons.js', import.meta.url).href);
  const html = spinner('inline');
  assert.match(html, /class="loading-hex" pathLength="24" style="animation-delay:-\d+ms"/);
  assert.ok(!html.includes('${'));
});
