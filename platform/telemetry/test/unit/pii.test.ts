import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPii, maskPii } from '../../src/index.ts';

const kinds = (text: string) => detectPii(text).map(m => m.kind);

test('recognizes each type with valid form and digit verifier', () => {
  assert.deepEqual(kinds('escreva para ana.silva+x@example.com.br hoje'), ['email']);
  assert.deepEqual(kinds('cartão 4111 1111 1111 1111 vence 12/30'), ['card']);
  assert.deepEqual(kinds('cartão 5555-5555-5555-4444'), ['card']);
  assert.deepEqual(kinds('IBAN DE89 3704 0044 0532 0130 00'), ['iban']);
  assert.deepEqual(kinds('IBAN GB82WEST12345698765432'), ['iban']);
  assert.deepEqual(kinds('CPF 529.982.247-25'), ['cpf']);
  assert.deepEqual(kinds('cpf: 52998224725'), ['cpf']);
  assert.deepEqual(kinds('CNPJ 11.222.333/0001-81'), ['cnpj']);
  assert.deepEqual(kinds('SSN 123-45-6789'), ['ssn']);
  assert.deepEqual(kinds('servidor 192.168.10.45 caiu'), ['ip']);
  assert.deepEqual(kinds('host 2001:db8::ff00:42:8329'), ['ip']);
  assert.deepEqual(kinds('ligue +55 11 91234-5678'), ['phone']);
  assert.deepEqual(kinds('ligue (11) 91234-5678'), ['phone']);
  assert.deepEqual(kinds('call 415-555-0132'), ['phone']);
});

test('does not mark obvious false positives', () => {
  for (const text of [
    'pedido 1234567890 enviado', 'pedido nº 8827364519273645', 'protocolo 20261112103000', 'em 2026-11-12 10:30:00 UTC', 'data 12/11/2026',
    'versão 1.2.3 e build 10.2.3', 'hora 12:30:45', 'cpf inválido 529.982.247-26', 'cartão 4111 1111 1111 1112', 'IBAN DE00 3704 0044 0532 0130 00',
    'CNPJ 11.222.333/0001-82', '000-12-3456 e 666-12-3456', '52998224725 sem rótulo', 'zeros 000.000.000-00', 'user@localhost', 'preço 1.234,56 e 999.999.999.999',
  ]) assert.deepEqual(kinds(text), [], text);
});

test('Mask trades for the guy and never leaves a part of the value', () => {
  const out = maskPii('Mail ana@example.com, cartão 4111 1111 1111 1111, ip 10.0.0.1, pedido 1234567890.');
  assert.equal(out.text, 'Mail [PII:EMAIL], cartão [PII:CARD], ip [PII:IP], pedido 1234567890.');
  assert.deepEqual(out.kinds, ['email', 'card', 'ip']);
  assert.equal(maskPii('nada aqui').kinds.length, 0);
});

test('too big text is refused and the cost is linear', () => {
  assert.throws(() => detectPii('a'.repeat(131_073)), RangeError);
  const start = Date.now();
  detectPii('1 '.repeat(40_000) + '(1'.repeat(20_000));
  assert.ok(Date.now() - start < 3000);
});
