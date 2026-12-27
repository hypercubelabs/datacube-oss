// Test key selection, up to five candidates, evidence from values, many-to-many bridges, cycles, PII and contract-valid drafts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isValid } from '@datacube/contracts-ts';
import type { LogicalColumn, ResourceRef } from '@datacube/contracts-ts';
import { buildSuggestion, chooseKey, creationOrder, nameScore, planProbes, samplesForAi, singular, tokens, typeIdFor } from '../../src/suggest.ts';
import type { ColumnProfile, Overlap, SuggestInput, TableProfile } from '../../src/suggest.ts';

const ds = (id: string): ResourceRef => ({ tenantId: 't1', workspaceId: 'w1', kind: 'dataset', id, version: '1' });
const col = (name: string, type: LogicalColumn['type'], nonNull: number, distinct: number, extra: Partial<ColumnProfile> = {}): ColumnProfile =>
  ({ column: { name, type, nullable: true, ...(type === 'timestamp' ? { timezone: 'UTC' } : {}), ...(type === 'decimal' ? { precision: 12, scale: 2 } : {}) }, nonNull, distinct, sensitive: false, ...extra });
const table = (name: string, rows: number, columns: ColumnProfile[], extra: Partial<TableProfile> = {}): TableProfile => ({ table: `main.vendas.${name}`, dataset: ds(`ds-${name}`), rows, columns, ...extra });

/** Example company: customers, orders, items, products, suppliers, product bridge↔category and a log. */
function world(): SuggestInput {
  return {
    tables: [
      table('clientes', 1840, [col('id_cliente', 'string', 1840, 1840), col('nome', 'string', 1840, 1790), col('cpf', 'string', 1840, 1840, { sensitive: true, samples: ['123.456.789-00'] }), col('email', 'string', 1700, 1700, { sensitive: true }), col('cidade', 'string', 1840, 140, { samples: ['Campinas', 'Santos'] })]),
      table('pedidos', 12408, [col('id_pedido', 'integer', 12408, 12408), col('id_cliente', 'string', 12408, 1802), col('vendedor_id', 'integer', 12100, 40), col('data_pedido', 'timestamp', 12408, 9000), col('valor_total', 'decimal', 12408, 8000)]),
      table('itens_pedido', 48911, [col('id_item', 'integer', 48911, 48911), col('id_pedido', 'integer', 48911, 12408), col('id_produto', 'integer', 48911, 930), col('quantidade', 'integer', 48911, 50)]),
      table('produtos', 930, [col('id_produto', 'integer', 930, 930), col('descricao', 'string', 930, 930), col('id_fornecedor', 'integer', 930, 74)]),
      table('fornecedores', 74, [col('id_fornecedor', 'integer', 74, 74), col('razao_social', 'string', 74, 74), col('cnpj', 'string', 74, 74, { sensitive: true })]),
      table('funcionarios', 312, [col('matricula', 'integer', 312, 312), col('nome', 'string', 312, 310)], { table: 'main.rh.funcionarios', dataset: ds('ds-funcionarios') }),
      table('categorias', 12, [col('id_categoria', 'integer', 12, 12), col('nome', 'string', 12, 12)]),
      table('produto_categoria', 2100, [col('id_produto', 'integer', 2100, 930), col('id_categoria', 'integer', 2100, 12)]),
      table('log_integracao', 210334, [col('id', 'integer', 210334, 210334), col('mensagem', 'string', 210334, 5000)]),
      table('rascunho', 0, [col('id', 'integer', 0, 0)]),
    ],
    queryJoins: [{ left: { table: 'main.vendas.pedidos', column: 'vendedor_id' }, right: { table: 'main.rh.funcionarios', column: 'matricula' }, queries: 3 }],
  };
}
/** "Perfect" proof for every candidate, with exceptions. */
const prove = (plan: ReturnType<typeof planProbes>, input: SuggestInput, partial: Record<string, number> = {}): Overlap[] => plan.candidates.map(c => {
  const t = input.tables.find(x => x.table === c.child.table)!, d = t.columns.find(x => x.column.name === c.child.column)!.distinct;
  const k = `${c.child.table}.${c.child.column}->${c.parent.table}`;
  return { child: c.child, parent: c.parent, childDistinct: d, matched: Math.round(d * (partial[k] ?? 1)) };
});

test('names: unaccented tokens and camelCase, singular in Portuguese and English', () => {
  assert.deepEqual(tokens('IdCliente'), ['id', 'cliente']);
  assert.deepEqual(tokens('Descrição_Produto'), ['descricao', 'produto']);
  assert.deepEqual(['clientes', 'pedidos', 'itens', 'fornecedores', 'customers', 'categories', 'boxes', 'ações', 'status'].map(w => singular(tokens(w)[0]!)), ['cliente', 'pedido', 'item', 'fornecedor', 'customer', 'category', 'box', 'acao', 'status']);
  assert.equal(nameScore({ table: 'a.b.pedidos', column: 'id_cliente' }, { table: 'a.b.clientes', column: 'id_cliente' }), 1);
  assert.equal(nameScore({ table: 'a.b.pedidos', column: 'cliente_id' }, { table: 'a.b.clientes', column: 'id' }), 1);
  assert.equal(nameScore({ table: 'a.b.pedidos', column: 'vendedor_id' }, { table: 'a.b.funcionarios', column: 'matricula' }), 0);
});

test('key: complete, unique, string or whole and never sensitive; preference for the key name', () => {
  const t = world().tables[0]!;
  assert.equal(chooseKey(t)?.column, 'id_cliente', 'Cpf is also unique, but sensitive');
  assert.equal(chooseKey(table('x', 10, [col('cpf', 'string', 10, 10, { sensitive: true }), col('nome', 'string', 10, 9)])), null);
  assert.equal(chooseKey(table('x', 10, [col('codigo', 'string', 9, 9)])), null, 'nulls is not key');
  assert.equal(chooseKey(table('x', 10, [col('valor', 'double', 10, 10)])), null, 'Double is not key');
  assert.equal(chooseKey(table('x', 10, [col('a', 'integer', 10, 10), col('b', 'integer', 10, 10)], { declaredKey: 'b' }))?.column, 'b');
});

test('candidates: only non-sensitive columns of the same type of key, not more than 5 per column, with the reason', () => {
  const input = world(), plan = planProbes(input);
  assert.deepEqual(plan.skipped.map(s => [s.table.split('.').pop(), s.reason]).sort(), [['log_integracao', 'technical_name'], ['rascunho', 'empty']]);
  const of = (t: string, c: string) => plan.candidates.filter(x => x.child.table.endsWith(`.${t}`) && x.child.column === c);
  assert.deepEqual(of('pedidos', 'id_cliente').map(c => c.parent.table), ['main.vendas.clientes']);
  assert.deepEqual(of('pedidos', 'vendedor_id').map(c => [c.parent.table, c.reasons]), [['main.rh.funcionarios', ['query']]]);
  assert.equal(of('clientes', 'cpf').length, 0, 'sensitive column is never candidate');
  // 7 tabelas-alvo whole with the same column name: cut to 5.
  const many: SuggestInput = { tables: [table('fatos', 100, [col('id', 'integer', 100, 100), col('cat_id', 'integer', 100, 5)]), ...Array.from({ length: 7 }, (_, n) => table(`ref${n}`, 10, [col('cat_id', 'integer', 10, 10)]))] };
  assert.equal(planProbes(many).candidates.filter(c => c.child.column === 'cat_id' && c.child.table.endsWith('fatos')).length, 5);
});

test('Full suggestion: valid types in contract, proven connections, bridge turns muitos-para-muitos', () => {
  const input = world(), plan = planProbes(input);
  const s = buildSuggestion(input, plan, prove(plan, input), { groups: ['sales'] });
  assert.deepEqual(s.types.map(t => t.typeId), ['cliente', 'pedido', 'item_pedido', 'produto', 'fornecedor', 'funcionario', 'categoria']);
  for (const t of s.types) assert.ok(isValid('ObjectTypeRequest', t.request), `${t.typeId} valid in contract`);
  const cliente = s.types[0]!;
  assert.equal(cliente.request.identifierProperty, 'id_cliente');
  assert.equal(cliente.titleProperty, 'nome');
  assert.deepEqual(cliente.sensitiveColumns, ['cpf', 'email']);
  assert.equal(cliente.request.properties.find(p => p.column.name === 'cpf')?.sensitive, true);
  assert.deepEqual(cliente.request.groups, ['sales']);
  assert.equal(s.types.find(t => t.typeId === 'fornecedor')?.titleProperty, 'razao_social');
  const link = (from: string, column: string) => s.links.find(l => l.from.typeId === from && l.from.column === column);
  assert.deepEqual([link('pedido', 'id_cliente')?.to.typeId, link('pedido', 'id_cliente')?.confidence, link('pedido', 'id_cliente')?.kind], ['cliente', 'high', 'many-to-one']);
  assert.deepEqual([link('pedido', 'vendedor_id')?.to.typeId, link('pedido', 'vendedor_id')?.relationName], ['funcionario', 'vendedor']);
  assert.equal(link('item_pedido', 'id_pedido')?.relationName, 'pedido');
  const bridge = s.links.find(l => l.kind === 'many-to-many')!;
  assert.deepEqual([bridge.from.typeId, bridge.to.typeId, bridge.via], ['categoria', 'produto', { table: 'main.vendas.produto_categoria', sourceColumn: 'id_categoria', targetColumn: 'id_produto' }]);
  const rel = s.types.find(t => t.typeId === 'categoria')!.request.relations[0]!;
  assert.deepEqual([rel.cardinality, (rel as { backing?: { dataset: ResourceRef } }).backing?.dataset.id], ['many', 'ds-produto_categoria']);
  const pedido = s.types.find(t => t.typeId === 'pedido')!.request;
  assert.deepEqual(pedido.relations.map(r => [r.name, r.targetType.id, r.cardinality, r.sourceProperty]), [['cliente', 'cliente', 'one', 'id_cliente'], ['vendedor', 'funcionario', 'one', 'vendedor_id']]);
  assert.equal(s.skipped.length, 2);
});

test('test in the values: below 80% does not care; between 80% and 98% asks for conference', () => {
  const input = world(), plan = planProbes(input);
  const s = buildSuggestion(input, plan, prove(plan, input, { 'main.vendas.pedidos.id_cliente->main.vendas.clientes': 0.5, 'main.vendas.produtos.id_fornecedor->main.vendas.fornecedores': 0.9 }));
  assert.equal(s.links.some(l => l.from.typeId === 'pedido' && l.from.column === 'id_cliente'), false);
  const f = s.links.find(l => l.from.column === 'id_fornecedor')!;
  assert.deepEqual([f.confidence, f.evidence.matchedPct], ['medium', 90.5], '67 of 74');
  // Without any proof, nothing matters.
  assert.equal(buildSuggestion(input, plan, []).links.length, 0);
});

test('draw: two tips with complete proof stay in conference until IA or the person chooses', () => {
  const input: SuggestInput = { tables: [
    table('envios', 50, [col('id_envio', 'integer', 50, 50), col('id_filial', 'integer', 50, 4)]),
    table('filiais', 10, [col('id_filial', 'integer', 10, 10)]),
    table('filial', 10, [col('id_filial', 'integer', 10, 10)]),
  ] };
  const plan = planProbes(input), proofs = prove(plan, input);
  const open = buildSuggestion(input, plan, proofs).links.find(l => l.from.table.endsWith('envios'))!;
  assert.equal(open.confidence, 'medium');
  const types = buildSuggestion(input, plan, proofs).types;
  const other = types.find(t => t.table !== open.to.table && !t.table.endsWith('envios'))!;
  assert.deepEqual(open.alternatives, [{ table: other.table, column: 'id_filial', typeId: other.typeId, matchedPct: 100 }], 'The other end comes with the guy and the proof');
  const chosen = buildSuggestion(input, plan, proofs, { choices: new Map([['main.vendas.envios.id_filial', { table: 'main.vendas.filial', column: 'id_filial' }]]) }).links.find(l => l.from.table.endsWith('envios'))!;
  assert.deepEqual([chosen.to.table, chosen.confidence], ['main.vendas.filial', 'high']);
});

test('cycle between new types: the weakest link exits the draft and is marked', () => {
  const input: SuggestInput = { tables: [
    table('departamentos', 5, [col('id_departamento', 'integer', 5, 5), col('id_gerente', 'integer', 5, 5)]),
    table('gerentes', 5, [col('id_gerente', 'integer', 5, 5), col('id_departamento', 'integer', 5, 5)]),
  ] };
  const plan = planProbes(input);
  const s = buildSuggestion(input, plan, prove(plan, input, { 'main.vendas.gerentes.id_departamento->main.vendas.departamentos': 0.99 }));
  assert.equal(s.links.filter(l => l.excluded === 'cycle').length, 1);
  assert.equal(s.links.find(l => l.excluded)!.from.typeId, 'gerente');
  assert.equal(s.types.find(t => t.typeId === 'gerente')!.request.relations.length, 0);
});

test('type that already exists: the link points to him and it is not suggested again', () => {
  const input = world(), plan = planProbes(input);
  const s = buildSuggestion(input, plan, prove(plan, input), { existingTypes: new Map([['main.rh.funcionarios', { typeId: 'employee', key: 'matricula' }]]) });
  assert.equal(s.types.some(t => t.table === 'main.rh.funcionarios'), false);
  assert.equal(s.links.find(l => l.from.column === 'vendedor_id')?.to.typeId, 'employee');
  assert.deepEqual(s.skipped.filter(x => x.table === 'main.rh.funcionarios'), [{ table: 'main.rh.funcionarios', reason: 'existing_type' }], 'the review says why the table did not become new type');
});

test('PII: sensitive column samples never go to IA', () => {
  assert.deepEqual(samplesForAi(world().tables[0]!), { cidade: ['Campinas', 'Santos'] });
});

test('unique type ids and in the pattern; creation order sets the target before', () => {
  const taken = new Set<string>();
  assert.deepEqual([typeIdFor('a.b.clientes', taken), typeIdFor('a.c.cliente', taken), typeIdFor('a.b.2024_vendas', taken)], ['cliente', 'cliente_2', 'venda']);
  const items = [{ id: 'order_item', deps: ['product', 'order'] }, { id: 'customer', deps: [] }, { id: 'order', deps: ['customer', 'order'] }, { id: 'product', deps: ['supplier'] }];
  assert.deepEqual(creationOrder(items, i => i.id, i => i.deps).map(i => i.id), ['customer', 'order', 'product', 'order_item']);
});

test('possible target: column with a little more values than the key is still measured; with much more, no', () => {
  const input: SuggestInput = { tables: [
    table('estoques', 40, [col('id_estoque', 'integer', 40, 40), col('id_deposito', 'integer', 40, 10), col('id_loja', 'integer', 40, 3)]),
    table('depositos', 9, [col('id_deposito', 'integer', 9, 9)]),
    table('lojas', 2, [col('id_loja', 'integer', 2, 2)]),
  ] };
  const plan = planProbes(input);
  assert.ok(plan.candidates.some(c => c.child.column === 'id_deposito'), '10 values and key with 9: up to 90% can exist, so measure');
  assert.ok(!plan.candidates.some(c => c.child.column === 'id_loja'), '3 values and key with 2: maximum 67%, nor measures');
});

test('rival without type does not leave the conference call nor appears as option', () => {
  const input: SuggestInput = { tables: [
    table('envios', 50, [col('id_envio', 'integer', 50, 50), col('id_filial', 'integer', 50, 4)]),
    table('filiais', 10, [col('id_filial', 'integer', 10, 10)]),
    table('filial', 10, [col('id_filial', 'integer', 10, 10)]),
  ] };
  const plan = planProbes(input), proofs = prove(plan, input);
  // The "philial" table is left out (as if it had no key): the only tip that turns into type is "philial".
  plan.keys.delete('main.vendas.filial');
  const link = buildSuggestion(input, plan, proofs).links.find(l => l.from.table.endsWith('envios'))!;
  assert.deepEqual([link.to.table, link.confidence, link.alternatives.length], ['main.vendas.filiais', 'high', 0]);
});
