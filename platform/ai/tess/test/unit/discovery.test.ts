import test from 'node:test';
import assert from 'node:assert/strict';
import { nameScore, termsOf } from '../../src/discovery.ts';
test('terms: no accent, no common words, singular',()=>{
 assert.deepEqual(termsOf('Qual o valor total dos pedidos?'),['pedido']);
 assert.deepEqual(termsOf('Quantos clientes e itens por região'),['cliente','iten','regiao']);
});
test('punctuation: table name weighs more than scheme',()=>{
 const n={catalog:'workspace',schema:'vendas',table:'pedidos'};
 assert.equal(nameScore(['pedido'],n),3);assert.equal(nameScore(['venda'],n),1);assert.equal(nameScore(['vendas'],n),0);assert.equal(nameScore(['cliente'],n),0);
});
