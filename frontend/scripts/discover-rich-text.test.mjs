// Discover rich text (domain description and page content): normalize, draw and capture from the editor without dangerous HTML.
// It came from scripts/verify-discover-contract.mjs, which tested the old local Discover service (exchanged by server #416); the rest of that
// script is now valid on the server (platform/api/test/pg/gov-discover.test.ts) and on the bodies of discover-bodies.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {captureRichDoc, normalizeRichDoc, renderRichDoc} from '../src/ui/rich-text.js';

const raster = 'data:image/png;base64,iVBORw0KGgo=';
const dataPng = bytes => { const value = Buffer.alloc(bytes); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(value); return `data:image/png;base64,${value.toString('base64')}`; };

test('text turns text: the standard document draws the literal escape', () => {
  const doc = {version: 1, children: [{tag: 'p', children: [{tag: 'strong', children: [{text: 'QA <script> literal'}]}]}]};
  assert.equal(normalizeRichDoc(doc).version, 1);
  assert.equal(renderRichDoc(normalizeRichDoc(doc)), '<p><strong>QA &lt;script&gt; literal</strong></p>');
  assert.throws(() => normalizeRichDoc({version: 2, children: []}), /Unsupported/);
});

test('titles, table header, font, link on the same tab and raster image survive the round trip', () => {
  const urlImage = {version: 1, children: [{tag: 'img', src: 'https://example.com/image.png', alt: 'URL image', children: []}]};
  assert.deepEqual(normalizeRichDoc(urlImage), urlImage);
  assert.ok(renderRichDoc(urlImage).includes('src="https://example.com/image.png"'));
  const expanded = {version: 1, children: [{tag: 'h4', children: [{text: 'Observed heading'}]}, {tag: 'table', children: [{tag: 'tbody', children: [{tag: 'tr', children: [{tag: 'th', children: [{text: 'Column'}]}]}]}]}, {tag: 'p', style: {fontFamily: 'Brush Script MT'}, children: [{tag: 'a', href: 'https://example.com/', newTab: false, children: [{text: 'same tab'}]}]}, {tag: 'img', children: [], src: raster, alt: 'Safe raster'}]};
  assert.deepEqual(normalizeRichDoc(expanded), expanded);
  const html = renderRichDoc(expanded);
  assert.match(html, /<h4>Observed heading<\/h4>/);
  assert.match(html, /<th>Column<\/th>/);
  assert.match(html, /font-family:Brush Script MT/);
  assert.match(html, /referrerpolicy="no-referrer" loading="lazy"/);
  assert.ok(!html.includes('target="_blank"'));
  // Old link, no newTab: opens in another tab, as before.
  assert.match(renderRichDoc({version: 1, children: [{tag: 'a', href: 'https://example.com/', children: [{text: 'legacy'}]}]}), /target="_blank"/);
});

test('Refuse tag, link, style and image insecure, and image or document too big', () => {
  assert.throws(() => normalizeRichDoc({version: 1, children: [{tag: 'script', children: []}]}), /Unsupported/);
  assert.throws(() => normalizeRichDoc({version: 1, children: [{tag: 'a', href: 'javascript:alert(1)', children: []}]}), /HTTPS/);
  assert.throws(() => normalizeRichDoc({version: 1, children: [{tag: 'p', style: {background: 'url(https://invalid.test)'}, children: []}]}), /Unsupported/);
  assert.throws(() => normalizeRichDoc({version: 1, children: [{tag: 'img', children: [], src: 'data:image/svg+xml;base64,PHN2Zz4=', alt: ''}]}), /raster/);
  assert.throws(() => normalizeRichDoc({version: 1, children: [{tag: 'img', children: [], src: 'data:image/png;base64,AAAA', alt: ''}]}), /match/);
  assert.throws(() => normalizeRichDoc({version: 1, children: [{tag: 'img', children: [], src: raster, alt: 'x'.repeat(501)}]}), /image node/);
  assert.throws(() => normalizeRichDoc({version: 1, children: [{tag: 'img', children: [], src: dataPng(512 * 1024 + 1), alt: ''}]}), /too large/);
  assert.throws(() => normalizeRichDoc({version: 1, children: [1, 2, 3].map(() => ({tag: 'img', children: [], src: dataPng(350 * 1024), alt: ''}))}), /too large/);
});

test('editor capture: save link tab and raster image, discard unsafe image', () => {
  const textNode = text => ({nodeType: 3, textContent: text});
  const elementNode = (tag, attributes = {}, childNodes = []) => ({nodeType: 1, tagName: tag, childNodes, style: {}, getAttribute: name => attributes[name] ?? null});
  const captured = captureRichDoc({childNodes: [elementNode('A', {href: 'https://example.com/', target: '_self'}, [textNode('captured')]), elementNode('IMG', {src: raster, alt: 'captured image'}), textNode(' remains')]});
  assert.equal(captured.children[0].newTab, false);
  assert.deepEqual(captured.children[1], {tag: 'img', children: [], src: raster, alt: 'captured image'});
  assert.equal(captured.children[2].text, ' remains');
  const invalid = captureRichDoc({childNodes: [textNode('before'), elementNode('IMG', {src: 'javascript:alert(1)', alt: 'bad'}), textNode('after')]});
  assert.deepEqual(invalid.children, [{text: 'before'}, {text: 'after'}]);
});
