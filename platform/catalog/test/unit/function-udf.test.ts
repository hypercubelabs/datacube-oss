// DAT-156: CREATE FUNCTION with declared types and ENVIRONMENT; closed list of runtime dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGovernanceStatement } from '../../src/governance-sql.ts';
import { assertEnvironment, pythonUdfDependencies } from '../../src/functions.ts';

const create = (extra: string, params = 'x INT, p DECIMAL(10,2)', ret = 'DECIMAL(12,3)') =>
  `CREATE OR REPLACE FUNCTION c.s.f(${params}) RETURNS ${ret} LANGUAGE PYTHON ${extra} AS $$ return x $$`;

test('CREATE FUNCTION guarda o tipo SQL declarado (INT = INTEGER, DECIMAL(p,s)) sem mudar o tipo do contrato', () => {
  const cmd = parseGovernanceStatement(create('')) as { parameters: Array<{ type: string; sqlType?: string }>; returnType: string; returnSqlType?: string };
  assert.deepEqual(cmd.parameters, [{ name: 'x', type: 'integer', sqlType: 'INTEGER' }, { name: 'p', type: 'decimal', sqlType: 'DECIMAL(10,2)' }]);
  assert.equal(cmd.returnType, 'decimal');
  assert.equal(cmd.returnSqlType, 'DECIMAL(12,3)');
  const other = parseGovernanceStatement(create('', 'a BIGINT, b DECIMAL, c STRING', 'DOUBLE')) as { parameters: Array<{ sqlType?: string }>; returnSqlType?: string };
  assert.deepEqual(other.parameters.map(p => p.sqlType), ['BIGINT', 'DECIMAL(10,0)', undefined]);
  assert.equal(other.returnSqlType, undefined);
  assert.throws(() => parseGovernanceStatement(create('', 'a DECIMAL(40,2)')));
});

test('ENVIRONMENT (dependencies, environment_version) enters the definition; without the clause nothing changes', () => {
  const cmd = parseGovernanceStatement(create(`ENVIRONMENT (dependencies = '["pandas==3.0.6", "numpy"]', environment_version = 'None')`)) as { environment?: unknown };
  assert.deepEqual(cmd.environment, { dependencies: ['pandas==3.0.6', 'numpy'], environmentVersion: 'None' });
  assert.equal((parseGovernanceStatement(create('')) as { environment?: unknown }).environment, undefined);
  assert.throws(() => parseGovernanceStatement(create(`ENVIRONMENT (dependencies = 'pandas')`)));
  assert.throws(() => parseGovernanceStatement(create(`ENVIRONMENT (other = 'x')`)));
  assert.throws(() => parseGovernanceStatement(`CREATE FUNCTION c.s.f(x INT) RETURNS INT ENVIRONMENT (dependencies = '[]') RETURN x`));
});

test('dependency outside the closed list of runtime is refused with clear message; the list passes', () => {
  assertEnvironment({ dependencies: ['pandas', 'NumPy==2.5.3', 'python_dateutil', 'pyarrow==25.0.1'] });
  for (const bad of ['simplejson==3.19.3', 'pandas==2.0.0', 'git+https://x/y.git', 'requests>=2']) {
    assert.throws(() => assertEnvironment({ dependencies: [bad] }), (e: { status: number; message?: string; details?: unknown }) => e.status === 422);
  }
  try { assertEnvironment({ dependencies: ['simplejson==3.19.3'] }); } catch (e) {
    const text = JSON.stringify(e);
    assert.match(text, /UNSUPPORTED_ENVIRONMENT_DEPENDENCY/);
    assert.match(text, /simplejson==3\.19\.3/);
    assert.match(text, /pandas==3\.0\.6/);
  }
});

test('the closed list is requirements.lock of runtime python-3.12-data', () => {
  const lock = readFileSync(new URL('../../../../adapters/runtimes/python-3.12-data/requirements.lock', import.meta.url), 'utf8');
  const pinned = Object.fromEntries([...lock.matchAll(/^([A-Za-z0-9_.-]+)==(\S+)/gm)].map(m => [m[1]!.toLowerCase(), m[2]!]));
  assert.deepEqual(pythonUdfDependencies, pinned);
});
