// DAT-248 (ACC-18): The Platform configuration dialog is outside the console's inert regions, so the field gets focus and keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import {renderAccountDemo,newAccountDemoState} from '../src/components/account-demo.js';
import {newPlatformState} from '../src/components/platform-config.js';

const field = {key: 'mail.sender', group: 'mail', label: 'Sender address', kind: 'text', apply: 'reload', envName: 'X', value: 'a@example.invalid', secretConfigured: false, origin: 'admin', locked: false, version: 2};
function open(draft) {
  const pc = {...newPlatformState(), loading: false, fields: [field], dialog: {kind: 'edit', key: field.key, draft, expected: 2, error: null}};
  return renderAccountDemo({...newAccountDemoState(), view: 'T09', live: true, modal: 'PC', pc});
}

test('Edit field is outside any inert region', () => {
  const html = open(undefined);
  const main = html.match(/<main class="ac-main"[^>]*inert[^>]*>[\s\S]*?<\/main>/);
  assert.ok(main, 'page is inert with open dialogue');
  assert.ok(!main[0].includes('data-focus="pc-input"'), 'field cannot be inside the main inert');
  const after = html.slice(html.indexOf('</main>'));
  assert.match(after, /data-ac-dialog[\s\S]*data-focus="pc-input"/);
});

test('field shows the typed draft without losing text', () => {
  assert.match(open('novo-valor@example.invalid'), /data-focus="pc-input"[^>]*>|value="novo-valor@example.invalid"[^>]*data-focus="pc-input"/);
  assert.match(open('novo-valor@example.invalid'), /value="novo-valor@example\.invalid"/);
});
