// DAT-248 (R6A): The YAML of the metric view becomes the definition that the engine query; what the engine does not run is refused with motive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '@datacube/contracts-ts';
import { metricViewYaml, parseMetricViewYaml } from '../../src/metric-yaml.ts';

const refusal = (yaml: string): [number, string, string, string] => {
  try { parseMetricViewYaml(yaml); } catch (error) {
    assert.ok(error instanceof Refusal);
    return [error.status, error.code, error.details[0]?.field ?? '', error.extras?.message ?? ''];
  }
  throw new Error('I was hoping you\'d say no.');
};

const base = `version: 1.1
comment: Vendas por região
source: workspace.default.orders
filter: source.amount > 0
joins:
  - name: customer
    source: workspace.default.customers
    on: source.customer_id = customer.id
    rely:
      at_most_one_match: true
fields:
  - name: region
    expr: customer.region
    display_name: Região
    synonyms: [area, zona]
    format:
      type: number
measures:
  - name: total
    expr: |
      SUM(source.amount)
    comment: Soma das vendas
  - name: ticket
    expr: MEASURE(total) / COUNT(1)
`;

test('YAML of the reference becomes the definition: fields, joins, filter, comment and metadata that are only in the text', () => {
  const { definition, comment } = parseMetricViewYaml(base);
  assert.equal(comment, 'Vendas por região');
  assert.deepEqual(definition, {
    version: '1.1', source: 'workspace.default.orders', filter: 'source.amount > 0',
    joins: [{ name: 'customer', source: 'workspace.default.customers', on: 'source.customer_id = customer.id' }],
    dimensions: [{ name: 'region', expr: 'customer.region' }],
    measures: [{ name: 'total', expr: 'SUM(source.amount)' }, { name: 'ticket', expr: 'MEASURE(total) / COUNT(1)' }],
  });
  // dimensions is synonymous with fields; version 0.1 also goes; using becomes the condition of equality.
  const using = parseMetricViewYaml('version: 0.1\nsource: a.b.c\njoins:\n  - name: d\n    source: a.b.d\n    using: [id, day]\ndimensions:\n  - name: day\n    expr: d.day\nmeasures:\n  - name: n\n    expr: COUNT(1)\n');
  assert.equal(using.definition.joins?.[0]?.on, 'source.id = d.id AND source.day = d.day');
  assert.equal(using.comment, null);
});

test('what the Datacube engine does not run is refused with the reason (422)', () => {
  const cases: Array<[string, string]> = [
    [base.replace('source: workspace.default.orders', 'source: SELECT * FROM workspace.default.orders'), 'body.yaml.source'],
    [base + 'materialization:\n  mode: relaxed\n', 'body.yaml.materialization'],
    [base.replace('    rely:', '    joins:\n      - name: nation\n        source: a.b.n\n        on: customer.n = nation.id\n    rely:'), 'body.yaml.joins.0.joins'],
    [base.replace('    rely:', '    cardinality: one_to_many\n    rely:'), 'body.yaml.joins.0.cardinality'],
    [base.replace('  - name: region\n', '  - name: Order Region\n'), 'body.yaml.fields.0.name'],
    [base.replace('  - name: region\n    expr: customer.region', '  - expr: customer.region'), 'body.yaml.fields.0.name'],
    [base.replace('expr: customer.region', 'expr: source.*'), 'body.yaml.fields.0.expr'],
    ['version: 1.1\nsource: a.b.c\nfields:\n  - name: x\n    expr: x\n', 'body.yaml.measures'],
  ];
  for (const [yaml, field] of cases) {
    const [status, code, at, message] = refusal(yaml);
    assert.deepEqual([status, code, at], [422, 'capability_unsupported', field], yaml);
    assert.match(message, /\S/, 'the refusal brings the reason');
  }
});

test('YAML malformed or outside the specification is 400 with the motive', () => {
  const cases: Array<[string, string, RegExp]> = [
    ['version: 1.1\nsource: [a\n', 'body.yaml', /line/],
    ['- a\n- b\n', 'body.yaml', /mapping/],
    [base.replace('version: 1.1', 'version: 2.0'), 'body.yaml.version', /0\.1 or 1\.1/],
    [base + 'owner: ana\n', 'body.yaml.owner', /Unknown key/],
    [base.replace('fields:', 'dimensions:') + 'fields: []\n', 'body.yaml.fields', /not both/],
    [base.replace('version: 1.1', 'version: 0.1'), 'body.yaml.fields.0.display_name', /1\.1/],
    [base.replace('source: workspace.default.orders', 'source: orders'), 'body.yaml.source', /three-part/],
    [base.replace('    on: source.customer_id = customer.id\n', ''), 'body.yaml.joins.0', /on or using/],
  ];
  for (const [yaml, field, pattern] of cases) {
    const [status, code, at, message] = refusal(yaml);
    assert.deepEqual([status, code, at], [400, 'invalid_schema', field], yaml);
    assert.match(message, pattern);
  }
});

test('textless definition wins the generated YAML, which returns to the same definition', () => {
  const { definition, comment } = parseMetricViewYaml(base);
  const yaml = metricViewYaml(definition, comment);
  assert.deepEqual(parseMetricViewYaml(yaml), { definition, comment });
  const legacy = { version: '0.1' as const, source: 'workspace.default.orders', dimensions: [], measures: [{ name: 'total', expr: 'SUM(amount)' }] };
  assert.deepEqual(parseMetricViewYaml(metricViewYaml(legacy)).definition, legacy);
  const window={...legacy,version:'1.1' as const,dimensions:[{name:'day',expr:'order_date'}],measures:[{name:'total',expr:'SUM(amount)',window:[{order:'day',range:'trailing 7 day',semiadditive:'first' as const,offset:'-1 year'}]}]};
  assert.deepEqual(parseMetricViewYaml(metricViewYaml(window)).definition,window);
});

test('simple scaling issued by the editor preserves empty breaks in the SQL filter', () => {
  const yaml = 'version: 1.1\nsource: workspace.default.orders\nmeasures:\n  - name: n\n    expr: COUNT(*)\n\n      FILTER (WHERE source.amount > 100)\ncomment: fim\n';
  const result = parseMetricViewYaml(yaml);
  assert.equal(result.definition.measures[0]!.expr, 'COUNT(*)\nFILTER (WHERE source.amount > 100)');
  assert.equal(result.comment, 'fim');
  const commented = yaml.replace('COUNT(*)', 'COUNT(*) -- manter');
  assert.equal(parseMetricViewYaml(commented).definition.measures[0]!.expr, 'COUNT(*) -- manter\nFILTER (WHERE source.amount > 100)');
  const paragraphs = yaml.replace('\n\n      FILTER', '\n\n\n      FILTER');
  assert.equal(parseMetricViewYaml(paragraphs).definition.measures[0]!.expr, 'COUNT(*)\n\nFILTER (WHERE source.amount > 100)');
});

test('empty line does not transform key or improperly indented list into SQL', () => {
  for (const continuation of ['      injected: value', '      - item']) {
    const yaml = 'version: 1.1\nsource: a.b.c\nmeasures:\n  - name: n\n    expr: COUNT(*)\n\n'+continuation+'\n';
    const [status, code, , message] = refusal(yaml);
    assert.deepEqual([status, code], [400, 'invalid_schema']);
    assert.match(message, /indentation/i);
  }
});
