// Run npm run test:guard to check SQL migrations in platform/db/migrations.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {parse} from 'yaml';
import {checkMigrationTables,migrationFiles,migrationHazards,migrationTables,root,sqlCode} from './check-concepts.mjs';

const registry={
 concepts:[
  {id:'identity',group:'fundacao',canonical_storage:'fundacao.memberships'},
  {id:'dashboard',group:'aplicacoes',canonical_storage:'aplicacoes.applications',alias_of:'application'},
  {id:'dataset',group:'dados',canonical_storage:'dados.datasets'},
 ],
 v1_concepts:[{id:'audit',group:'fundacao',canonical_storage:'fundacao.audit'}],
};
const migration=(group,sql)=>({file:`platform/db/migrations/${group}/0001_x.sql`,group,sql});

test('detects CREATE TABLE with schemas, quotes, IF NOT EXISTS and UNLOGGED while ignoring comments',()=>{
 const sql=`-- CREATE TABLE fundacao.comentada (id int);
 /* CREATE TABLE fundacao.bloco (id int); */
 CREATE TABLE fundacao.memberships (id int);
 create table if not exists "fundacao"."Audit" (id int);
 CREATE UNLOGGED TABLE fundacao.audit (id int);
 CREATE TABLE sem_schema (id int);
 CREATE INDEX ON fundacao.audit (id);`;
 assert.deepEqual(migrationTables(sql),[
  {schema:'fundacao',table:'memberships'},
  {schema:'fundacao',table:'Audit'},
  {schema:'fundacao',table:'audit'},
  {schema:null,table:'sem_schema'},
 ]);
});

test('accepts canonical storage registered to the group in either the legacy or v1 registry',()=>{
 assert.deepEqual(checkMigrationTables(registry,[migration('fundacao','CREATE TABLE fundacao.memberships (id int); CREATE TABLE fundacao.audit (id int);')]),[]);
});

test('rejects a table with no registered canonical storage',()=>{
 const errors=checkMigrationTables(registry,[migration('fundacao','CREATE TABLE fundacao.nova (id int);')]);
 assert.equal(errors.length,1);
 assert.equal(errors[0].rule,'migration-table');
 assert.equal(errors[0].key,'fundacao.nova');
});

test('rejects tables outside the migration group schema and tables without a schema',()=>{
 const errors=checkMigrationTables(registry,[migration('fundacao','CREATE TABLE dados.datasets (id int); CREATE TABLE solta (id int);')]);
 assert.deepEqual(errors.map(e=>e.key),['dados.datasets','?.solta']);
});

test('rejects tables owned by another group or registered only through an alias',()=>{
 // The schema matches the directory, but the registry assigns storage to a different group.
 const other={concepts:[{id:'x',group:'dados',canonical_storage:'fundacao.memberships'}],v1_concepts:[]};
 assert.equal(checkMigrationTables(other,[migration('fundacao','CREATE TABLE fundacao.memberships (id int);')]).length,1);
 assert.equal(checkMigrationTables(registry,[migration('aplicacoes','CREATE TABLE aplicacoes.applications (id int);')]).length,1);
});

test('rejects unrecognized migration directories',()=>{
 assert.equal(checkMigrationTables(registry,[migration('outro','SELECT 1;')])[0].rule,'migration-table');
});

const names=sql=>migrationTables(sql).map(t=>t.table);

test('a block comment marker inside a line comment cannot hide a CREATE TABLE statement',()=>{
 assert.deepEqual(names('-- nota /*\nCREATE TABLE fundacao.escondida (id int);\n-- */'),['escondida']);
});

test('treats --, /* and */ inside string literals as text',()=>{
 assert.deepEqual(names("SELECT '--'; CREATE TABLE fundacao.mesma_linha (id int);"),['mesma_linha']);
 assert.deepEqual(names("SELECT '/*'; CREATE TABLE fundacao.depois_literal (id int); SELECT '*/';"),['depois_literal']);
 assert.deepEqual(names("SELECT 'it''s -- /*'; CREATE TABLE fundacao.apos_aspas (id int);"),['apos_aspas']);
 assert.deepEqual(names(String.raw`SELECT E'a\'b -- /*'; CREATE TABLE fundacao.apos_e (id int);`),['apos_e']);
});

test('handles nested block comments and ignores CREATE TABLE in strings and comments',()=>{
 assert.deepEqual(names('/* a /* b */ CREATE TABLE fundacao.oculta (id int); */ CREATE TABLE fundacao.real (id int);'),['real']);
 assert.deepEqual(names("SELECT 'CREATE TABLE fundacao.texto (id int)';"),[]);
});

test('scans dollar-quoted DO and function bodies and preserves dollar signs in identifiers',()=>{
 assert.deepEqual(names("DO $$ BEGIN CREATE TABLE fundacao.dentro (id int); -- CREATE TABLE fundacao.nota\nEND $$;"),['dentro']);
 assert.deepEqual(names('DO $corpo$ BEGIN CREATE TABLE fundacao.com_tag (id int); END $corpo$;'),['com_tag']);
 assert.deepEqual(names('CREATE TABLE fundacao.a$b$c (id int);'),['a$b$c']);
});

test('rejects unterminated SQL literals, comments, identifiers and bodies',()=>{
 for(const sql of ["SELECT 'aberto; CREATE TABLE fundacao.x (id int);",'/* aberto CREATE TABLE fundacao.x (id int);','DO $$ BEGIN CREATE TABLE fundacao.x (id int);','CREATE TABLE "fundacao.x (id int);'])assert.throws(()=>sqlCode(sql),Error,sql);
 const errors=checkMigrationTables(registry,[migration('fundacao',"SELECT 'aberto; CREATE TABLE fundacao.memberships (id int);")]);
 assert.equal(errors.length,1);
 assert.match(errors[0].message,/could not parse the SQL/);
});

test('rejects EXECUTE, SELECT INTO, FOREIGN TABLE, SET SCHEMA and RENAME TO',()=>{
 const refused=[
  "DO $$ BEGIN EXECUTE format('CREATE TABLE %I.%I (id int)', 'fundacao', 'dinamica'); END $$;",
  'SELECT id INTO fundacao.copia FROM fundacao.memberships;',
  'CREATE FOREIGN TABLE fundacao.externa (id int) SERVER s;',
  'IMPORT FOREIGN SCHEMA remoto FROM SERVER s INTO fundacao;',
  'ALTER TABLE fundacao.memberships SET SCHEMA public;',
  'ALTER TABLE IF EXISTS fundacao.memberships RENAME TO outra;',
 ];
 for(const sql of refused){
  const errors=checkMigrationTables(registry,[migration('fundacao',sql)]);
  assert.ok(errors.some(e=>e.rule==='migration-table'&&e.key==='sql'),sql);
 }
});

test('allows GRANT EXECUTE, trigger EXECUTE FUNCTION, INSERT INTO, RENAME COLUMN and SQL keywords in strings and comments',()=>{
 const accepted=[
  'GRANT EXECUTE ON FUNCTION fundacao.f() TO datacube_app;',
  'REVOKE ALL PRIVILEGES, EXECUTE ON FUNCTION fundacao.f() FROM PUBLIC;',
  'CREATE TRIGGER t BEFORE INSERT ON fundacao.memberships FOR EACH ROW EXECUTE FUNCTION fundacao.f();',
  "INSERT INTO fundacao.memberships VALUES (1); MERGE INTO fundacao.audit a USING x ON true WHEN MATCHED THEN DO NOTHING;",
  'ALTER TABLE fundacao.memberships RENAME COLUMN a TO b;',
  "-- EXECUTE format(...) e SELECT x INTO y só em comentário\nSELECT 'EXECUTE SELECT INTO FOREIGN TABLE';",
 ];
 for(const sql of accepted)assert.deepEqual(migrationHazards(sqlCode(sql)),[],sql);
});

test('every table in the repository migrations has a registered owner',()=>{
 const real=parse(fs.readFileSync(path.join(root,'contracts/concepts.yaml'),'utf8'));
 const files=migrationFiles();
 assert.ok(files.length>=1);
 const tables=files.flatMap(f=>migrationTables(f.sql).map(t=>`${t.schema}.${t.table}`));
 for(const table of ['fundacao.memberships','fundacao.policies','fundacao.audit','fundacao.outbox','fundacao.idempotency','fundacao.deletion_ledger'])assert.ok(tables.includes(table),table);
 assert.deepEqual(checkMigrationTables(real,files),[]);
});

test('the SELECT ... INTO exception applies only to the exact path and contents of migration 0078',()=>{
 const file='platform/db/migrations/dados/0078_clean_room_runs.sql';
 const real=fs.readFileSync(path.join(root,file),'utf8');
 const at=(sql,f=file)=>checkMigrationTables(registry,[{file:f,group:'dados',sql}]).filter(e=>e.message.startsWith('SELECT ... INTO'));
 assert.deepEqual(at(real),[],'the registered migration should pass');
 assert.equal(at(real+'\n-- mudou\n').length,1,'changing the content should invalidate the exception');
 assert.equal(at(real,'platform/db/migrations/dados/0099_outra.sql').length,1,'the same content at another path should fail');
 assert.equal(at('DO $$ DECLARE n int; BEGIN SELECT 1 INTO n; END $$;').length,1,'new migrations using SELECT INTO should fail');
});
