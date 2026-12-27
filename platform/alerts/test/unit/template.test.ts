// R2A (ALR-14): Customize template with the variables of the query result, as the reference documents:
// QUERY_RESULT_VALUE (the value evaluated), QUERY_RESULT_ROWS (the lines), QUERY_RESULT_COLS (the columns) and QUERY_RESULT_TABLE (table HTML, only in e-mail).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import type { Alert } from '@datacube/contracts-ts';
import { alertNotificationEvent, checkTemplate, usesResult, RESULT_ROWS_LIMIT } from '../../src/template.ts';
import type { ResultValues } from '../../src/template.ts';

const alert = (template: { subject: string; body: string } | null) => ({
  name: 'Pedidos', state: 'enabled', status: 'triggered',
  condition: { column: 'n', operator: '>', value: { type: 'integer', value: '2' }, aggregation: 'sum' },
  notification: { frequency: 'once', template },
}) as unknown as Alert;
const result = { value: { type: 'integer', value: '5' }, columns: ['região', 'n'], rows: [[{ type: 'string', value: 'Sul <b>' }, { type: 'integer', value: '3' }], [{ type: 'string', value: 'Norte' }, null]] } as ResultValues;

test('checkTemplate accepts the variables of the result and refuses unknown variable and table in the subject', () => {
  checkTemplate({ subject: '{{ALERT_NAME}} = {{QUERY_RESULT_VALUE}}', body: '{{QUERY_RESULT_ROWS}} {{QUERY_RESULT_COLS}}\n{{QUERY_RESULT_TABLE}}' });
  const refused = (subject: string, body: string, field: string) => assert.throws(() => checkTemplate({ subject, body }), (e: Refusal) => e.status === 400 && e.details?.[0]?.field === `notification.template.${field}`);
  refused('{{QUERY_RESULT_TABLE}}', 'x', 'subject');
  refused('ok', '{{QUERY_RESULT_SOMETHING}}', 'body');
  assert.equal(usesResult({ subject: 'a', body: '{{ ALERT_NAME }}' }), false);
  assert.equal(usesResult({ subject: 'a', body: '{{ QUERY_RESULT_COLS }}' }), true);
  assert.equal(usesResult(null), false);
});

test('fills value, rows, columns and table; the table turns HTML escaped only in HTML part of e-mail', () => {
  const event = alertNotificationEvent(alert({ subject: '{{ALERT_NAME}} {{ALERT_STATUS}}: {{QUERY_RESULT_VALUE}}', body: 'Colunas {{QUERY_RESULT_COLS}}\nLinhas {{QUERY_RESULT_ROWS}}\n{{QUERY_RESULT_TABLE}}' }), 'https://dc.example/#/alerts?id=a', { event: 'ok', result });
  assert.equal(event.state, 'ok');
  assert.equal(event.subject, 'Pedidos OK: 5');
  assert.equal(event.body, 'Colunas ["região","n"]\nLinhas [{"região":"Sul <b>","n":"3"},{"região":"Norte","n":null}]\nregião | n\nSul <b> | 3\nNorte | NULL');
  assert.ok(event.html!.startsWith('Colunas [&quot;região&quot;,&quot;n&quot;]<br>Linhas [{&quot;região&quot;:&quot;Sul &lt;b&gt;&quot;'));
  assert.ok(event.html!.includes('<td style="border:1px solid #ccc;padding:4px">Sul &lt;b&gt;</td>'));
  assert.ok(event.html!.includes('<td style="border:1px solid #ccc;padding:4px">NULL</td>'));
  assert.ok(!event.html!.includes('<b>'));
});

test('without table there is no part HTML; without readable result the variables of the result are empty; without template is worth the default message', () => {
  const plain = alertNotificationEvent(alert({ subject: 'v={{QUERY_RESULT_VALUE}}', body: 'c={{QUERY_RESULT_COLS}}' }), 'L', { event: 'triggered', result });
  assert.deepEqual(plain, { name: 'Pedidos', state: 'triggered', link: 'L', subject: 'v=5', body: 'c=["região","n"]' });
  const unread = alertNotificationEvent(alert({ subject: 'v={{QUERY_RESULT_VALUE}}', body: '{{QUERY_RESULT_TABLE}}.' }), 'L', { event: 'triggered', result: null });
  assert.deepEqual([unread.subject, unread.body, unread.html], ['v=', '.', '.']);
  assert.deepEqual(alertNotificationEvent(alert(null), 'L'), { name: 'Pedidos', state: 'triggered', link: 'L' });
  assert.equal(RESULT_ROWS_LIMIT, 100);
});
