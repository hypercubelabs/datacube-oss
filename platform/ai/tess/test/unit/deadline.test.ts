// Timeout of run_sql: the text only states cancellation when the port has cancelRun.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deadlineText } from '../../src/data-tools.ts';

test('without cancelRun the step says only that it did not end in time (never "canceled")', () => {
  const text = deadlineText('run-1', false);
  assert.match(text, /não terminou no prazo/);
  assert.doesNotMatch(text, /cancelad/i);
  assert.match(text, /nenhum resultado foi lido/);
});
test('with cancelRun text says it has been cancelled and keeps the cancellation failure notice', () => {
  assert.match(deadlineText('run-1', true), /foi cancelada \(prazo esgotado\)/);
  assert.match(deadlineText('run-1', true, ' O cancelamento da execução falhou: x.'), /O cancelamento da execução falhou: x\./);
});
