// DAT-203: Tess Markdown renderer: each element and sanitization (nothing of the model becomes executable HTML).
import test from 'node:test';
import assert from 'node:assert/strict';
import {markdownSafe, inlineHtml} from '../src/core/markdown-safe.js';

test('titles, bold, italic and scratched', () => {
  assert.equal(markdownSafe('## Resumo'), '<h2>Resumo</h2>');
  assert.equal(markdownSafe('**3. Sistema (Foundation)**'), '<p><strong>3. Sistema (Foundation)</strong></p>');
  assert.equal(inlineHtml('um *dois* e _três_ ~~fora~~'), 'um <em>dois</em> e <em>três</em> <del>fora</del>');
  assert.equal(inlineHtml('foundation_example_loans e a_b_c'), 'foundation_example_loans e a_b_c');
});
test('lists with marker, numbered and nested', () => {
  assert.equal(markdownSafe('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(markdownSafe('1. um\n2. dois'), '<ol><li>um</li><li>dois</li></ol>');
  assert.equal(markdownSafe('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
});
test('Inline code and code block get escaped and no formatting inside', () => {
  assert.equal(inlineHtml('use `a **b** <i>`'), 'use <code>a **b** &lt;i&gt;</code>');
  const html = markdownSafe('```sql\nSELECT * FROM t WHERE a < 1\n```');
  assert.match(html, /<pre class="tc-code"><code data-lang="sql">SELECT \* FROM t WHERE a &lt; 1<\/code><\/pre>/);
});
test('tables with alignment', () => {
  const html = markdownSafe('| Nome | Total |\n| :-- | --: |\n| a | 1 |\n| b | 2 |');
  assert.match(html, /<th style="text-align:left">Nome<\/th><th style="text-align:right">Total<\/th>/);
  assert.match(html, /<td style="text-align:right">2<\/td>/);
});
test('http, https and mailto; quote and line', () => {
  assert.match(inlineHtml('[site](https://exemplo.com/a?b=1&c=2)'), /<a href="https:\/\/exemplo.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">site<\/a>/);
  assert.equal(markdownSafe('> nota'), '<blockquote><p>nota</p></blockquote>');
  assert.equal(markdownSafe('---'), '<hr>');
});
test('sanitization: script, onerror, javascript: and related never saw tag or link', () => {
  const html = markdownSafe('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) [y](data:text/html,1) [z](vbscript:a)');
  assert.ok(!/<script|<img/i.test(html));
  assert.ok(!/<a /.test(html));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.ok(!/href="javascript/i.test(markdownSafe('[x](JaVaScRiPt:alert(1))')));
  assert.ok(!/<a /.test(markdownSafe('[x](java\nscript:1)')));
  assert.ok(!/ onerror=/.test(markdownSafe('"><img onerror=1>').replace(/&lt;[^&]*&gt;/g, '')));
});
test('T2 partial text (open black, incomplete table) does not break', () => {
  assert.equal(markdownSafe('**ainda escre'), '<p>**ainda escre</p>');
  assert.doesNotThrow(() => markdownSafe('| a | b |\n|---'));
  assert.equal(markdownSafe(''), '');
});
