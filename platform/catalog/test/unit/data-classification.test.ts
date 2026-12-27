import test from 'node:test';
import assert from 'node:assert/strict';
import { classCatalog, classByKey, frameworkList } from '../../src/data-classification/classes.ts';
import * as d from '../../src/data-classification/detectors.ts';
import { classifyColumn } from '../../src/data-classification/classify.ts';
import { generateRule, matchColumn } from '../../src/data-classification/custom.ts';

test('official catalog: unique keys, 112 classes and known frameworks', () => {
  assert.equal(classCatalog.length, 112);
  assert.equal(new Set(classCatalog.map(c => c.key)).size, classCatalog.length);
  assert.ok(classCatalog.every(c => /^class\.[a-z][a-z0-9_]*$/.test(c.key)));
  assert.equal(classByKey.get('class.br_cpf')?.name, 'Brazilian individual taxpayer ID');
  assert.deepEqual(classByKey.get('class.br_cnpj')?.frameworks, []);
  for (const f of ['PII', 'PCI DSS', 'GDPR', 'HIPAA', 'GLBA', 'FCRA', 'DPDPA', 'PIPEDA', 'LFPDPPP', 'FADP', 'PPL', 'PDPL']) assert.ok(frameworkList.includes(f), f);
});

test('Checker digit: valid and invalid', () => {
  const ok: Array<[string, (v: string) => boolean, string[]]> = [
    ['cpf', d.validCpf, ['529.982.247-25', '52998224725']], ['cnpj', d.validCnpj, ['11.222.333/0001-81', '11222333000181']],
    ['pis', d.validPis, ['12345678919', '123.45678.91-9']], ['card', d.validCreditCard, ['4111 1111 1111 1111', '5555-5555-5555-4444']],
    ['iban', d.validIban, ['GB82 WEST 1234 5698 7654 32', 'DE89370400440532013000']], ['imei', d.validImei, ['490154203237518']],
    ['ssn', d.validSsn, ['123-45-6789']], ['nhs', d.validNhs, ['943 476 5919']], ['dni', d.validDniEs, ['12345678Z']], ['bsn', d.validBsn, ['111222333']],
    ['sin', d.validCaSin, ['046 454 286']], ['za', d.validZaId, ['8001015009087']], ['cn', d.validCnResidentId, ['11010519491231002X']], ['se', d.validSeNumber, ['811218-9876']],
  ];
  for (const [name, fn, values] of ok) for (const v of values) assert.ok(fn(v), `${name} valid: ${v}`);
  const bad: Array<[string, (v: string) => boolean, string[]]> = [
    ['cpf', d.validCpf, ['529.982.247-26', '111.111.111-11', '12345']], ['cnpj', d.validCnpj, ['11.222.333/0001-82', '00000000000000']],
    ['pis', d.validPis, ['12345678910']], ['card', d.validCreditCard, ['4111 1111 1111 1112', '1234 5678 9012 3456']],
    ['iban', d.validIban, ['GB82 WEST 1234 5698 7654 33', 'XX00']], ['imei', d.validImei, ['490154203237519']],
    ['ssn', d.validSsn, ['000-12-3456', '666-12-3456', '900-12-3456', '123-00-6789']], ['nhs', d.validNhs, ['943 476 5918']], ['dni', d.validDniEs, ['12345678A']],
    ['bsn', d.validBsn, ['111222334']], ['sin', d.validCaSin, ['046 454 287']], ['za', d.validZaId, ['8001015009088']], ['cn', d.validCnResidentId, ['11010519491231002Y']],
    ['aadhaar', d.validAadhaar, ['2345 6789 0123']], ['titulo', d.validTituloEleitor, ['123456789012']],
  ];
  for (const [name, fn, values] of bad) for (const v of values) assert.ok(!fn(v), `Invalid ${name}: ${v}`);
  assert.ok(d.validIpv4('192.168.0.1') && !d.validIpv4('256.1.1.1') && d.validIpv6('2001:db8::1') && !d.validIpv6('2001:db8:::1'));
  assert.ok(d.luhn('79927398713') && !d.luhn('79927398710'));
});

test('column classification: format, name, threshold and null', () => {
  const cpfs = ['529.982.247-25', '111.444.777-35', null, '52998224725'];
  assert.equal(classifyColumn({ name: 'doc', type: 'string' }, cpfs)?.classKey, 'class.br_cpf');
  assert.equal(classifyColumn({ name: 'email', type: 'string' }, ['ana@exemplo.com.br', 'b.c@x.org', 'zz@y.io'])?.classKey, 'class.email_address');
  // Under the 80% threshold: 1 out of 3 house, no name hint.
  assert.equal(classifyColumn({ name: 'campo', type: 'string' }, ['ana@exemplo.com.br', 'texto', 'outro']), null);
  // Card: Luhn decides; any 16-digit number is not card.
  assert.equal(classifyColumn({ name: 'n', type: 'string' }, ['4111111111111111', '5555555555554444'])?.classKey, 'class.credit_card');
  assert.equal(classifyColumn({ name: 'n', type: 'string' }, ['1234567890123456', '1234567890123457']), null);
  // Only by name (without format): gender and person name; type and values must be plausible.
  assert.equal(classifyColumn({ name: 'sexo', type: 'string' }, ['M', 'F', 'F'])?.classKey, 'class.gender');
  assert.equal(classifyColumn({ name: 'nome_completo', type: 'string' }, ['Ana Souza', 'João da Silva'])?.classKey, 'class.name');
  assert.equal(classifyColumn({ name: 'idade', type: 'integer' }, ['34', '51', '29'])?.classKey, 'class.age');
  assert.equal(classifyColumn({ name: 'idade', type: 'integer' }, ['9999', '5000']), null);
  assert.equal(classifyColumn({ name: 'data_nascimento', type: 'string' }, ['1990-05-17', '12/03/1985'])?.classKey, 'class.date_of_birth');
  assert.equal(classifyColumn({ name: 'created_at', type: 'string' }, ['2026-01-02', '2026-03-04']), null);
  assert.equal(classifyColumn({ name: 'ip', type: 'string' }, ['10.0.0.1', '2001:db8::1'])?.classKey, 'class.ip_address');
  assert.equal(classifyColumn({ name: 'x', type: 'string' }, []), null);
});

test('Custom classifier: rule generated from values and description', () => {
  const generated = generateRule('Código do funcionário', [{ name: 'matricula', values: ['EMP-1042', 'EMP-2210', 'EMP-9981', 'EMP-3007'] }]);
  assert.ok(generated.rule);
  assert.deepEqual(generated.rule.patterns, ['^EMP\\-[0-9]{4}$']);
  assert.ok(generated.preview[0]!.values.every(v => /^EMP-\d{4}$/.test(v)));
  assert.ok(matchColumn(generated.rule, 'codigo', ['EMP-5555', 'EMP-1234', 'EMP-0001'])! >= 0.8);
  assert.equal(matchColumn(generated.rule, 'codigo', ['abc', 'def']), null);
  // Only description: palavras-chave against column name.
  const byText = generateRule('Número de prontuário do paciente', []);
  assert.ok(byText.rule && matchColumn(byText.rule, 'numero_prontuario', ['1', '2']) !== null);
  assert.equal(matchColumn(byText.rule, 'valor_total', ['1', '2']), null);
  // Nothing to generate.
  assert.equal(generateRule(null, [{ name: 'x', values: [] }]).rule, null);
});

test('active regions: global, EUA and Brazil; the rest of the catalog is not detected', async () => {
  const { activeClassKeys } = await import('../../src/data-classification/classes.ts');
  const allowed = activeClassKeys();
  assert.ok(allowed.has('class.br_cpf') && allowed.has('class.us_ssn') && allowed.has('class.email_address'));
  assert.ok(!allowed.has('class.uk_nhs') && !allowed.has('class.in_aadhaar'));
  assert.equal(classifyColumn({ name: 'nhs', type: 'string' }, ['943 476 5919', '401 023 2137'], { allowed }), null);
  assert.equal(classifyColumn({ name: 'nhs', type: 'string' }, ['943 476 5919', '401 023 2137'])?.classKey, 'class.uk_nhs');
});
