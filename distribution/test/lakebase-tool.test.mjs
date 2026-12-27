// backup/privacidade contract: real Bash functions; PostgreSQL transport replaced, without servidor/volume or actual credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const modulePath=fileURLToPath(new URL('../compose/config/lakebase-tool.sh',import.meta.url));
const native=path=>path.replaceAll('\\','/');
const secret='PRIVATE-VERIFIER-FIXTURE';
const posixOnly={skip:process.platform==='win32'?'ferramenta executada em filesystem POSIX do contêiner (tar e modos Unix) — validar no Linux':false};
const mocks=String.raw`
. "$MODULE_PATH"
# PROOF_BRANCHES_TABLE=f simula o cadastro antes da migration 0071 (sem a tabela de branches e sem bancos de branch).
query(){ case "$2" in
 *to_regclass*) printf '%s\n' "$PROOF_BRANCHES_TABLE" ;;
 *lakebase_branches*) case "$2" in *'CASE WHEN'*) printf '%s\n' 'lb_0000000000000001|t' 'lb_0000000000000001_b_aaaaaaaaaaaa|t' 'lb_0000000000000002|f' ;; *) printf '%s\n' 'lb_0000000000000001' 'lb_0000000000000001_b_aaaaaaaaaaaa' 'lb_0000000000000002' ;; esac ;;
 *'CASE WHEN'*) printf '%s\n' 'lb_0000000000000001|t' 'lb_0000000000000002|f' ;;
 *) printf '%s\n' 'lb_0000000000000001' 'lb_0000000000000002' ;;
esac; }
lb_psql(){
 case "$*" in
  *to_regclass*) printf '%s\n' public.datacube_backup_barrier ;;
  *'SELECT database_name'*) [ ! -f "$TMPDIR/state" ] || cat "$TMPDIR/state" ;;
  *'SELECT datname'*) if [ "$PROOF_BRANCHES_TABLE" = t ]; then printf '%s\n' lb_0000000000000001 lb_0000000000000001_b_aaaaaaaaaaaa lb_0000000000000002; else printf '%s\n' lb_0000000000000001 lb_0000000000000002; fi ; case "$PROOF_ORPHAN" in ok) printf '%s\n' lb_0000000000000001_b_bbbbbbbbbbbb ;; stranger) printf '%s\n' lb_0000000000000009_b_cccccccccccc ;; esac ;;
  *'SELECT datallowconn'*) case "$*" in *lb_0000000000000002*) printf '%s\n' 'f|-1' ;; *) printf '%s\n' 't|-1' ;; esac ;;
  *'INSERT INTO public.datacube_backup_barrier'*) case "$*" in *_b_aaaaaaaaaaaa*) printf '%s\n' 'lb_0000000000000001_b_aaaaaaaaaaaa|t|-1' >> "$TMPDIR/state" ;; *lb_0000000000000002*) printf '%s\n' 'lb_0000000000000002|f|-1' >> "$TMPDIR/state" ;; *) printf '%s\n' 'lb_0000000000000001|t|-1' >> "$TMPDIR/state" ;; esac ;;
  *'SELECT count(*) FROM pg_stat_activity'*) printf '%s\n' "$PROOF_CONNECTED" ;;
  *'ALLOW_CONNECTIONS true CONNECTION LIMIT -1'*) printf 'active-restored\n' >> "$TMPDIR/restored" ;;
  *'ALLOW_CONNECTIONS false CONNECTION LIMIT -1'*) printf 'suspended-restored\n' >> "$TMPDIR/restored" ;;
 esac
 return 0
}
lb_dump(){
 printf 'dump\n' >> "$TMPDIR/dumped"
 printf '%s\n' "$*" >> "$TMPDIR/dumped-args"
 if [ "$1" = pg_dumpall ]; then printf '%s\n' PRIVATE-VERIFIER-FIXTURE;return 0;fi
 for arg in "$@";do case "$arg" in --file=*) out_file=$(printf '%s' "$arg" | cut -c8-);printf '%s\n' public-logical-data > "$out_file" ;; esac;done
}
`;
function fixture(){
 const home=mkdtempSync(join(tmpdir(),'dc-lb-tool-'));for(const name of ['data','keys','tmp'])mkdirSync(join(home,name));
 return {home,run(source,extra={}){const script=join(home,'proof.sh');writeFileSync(script,'set -euo pipefail\n'+mocks+'\n'+source);return spawnSync('bash',[native(script)],{encoding:'utf8',timeout:10000,env:{...process.env,MODULE_PATH:native(modulePath),DATA:native(join(home,'data')),KEYS:native(join(home,'keys')),TMPDIR:native(join(home,'tmp')),DATACUBE_LAKEBASE_MANAGED:'on',PROOF_CONNECTED:'0',PROOF_ORPHAN:'',PROOF_BRANCHES_TABLE:'t',...extra}});},close(){rmSync(home,{recursive:true,force:true});}};
}
test('database backups isolate verifiers and preserve active and suspended states',posixOnly,()=>{
 const f=fixture();try{
  const r=f.run('lakebase_backup "$DATA" "$KEYS"');assert.equal(r.status,0,r.stdout+r.stderr);
  assert.match(readFileSync(join(f.home,'keys','secrets','lakebase_globals.sql'),'utf8'),new RegExp(secret));
  assert.ok(!readFileSync(join(f.home,'data','lakebase-databases.tar')).includes(Buffer.from(secret)));
  assert.equal(readFileSync(join(f.home,'tmp','restored'),'utf8'),'active-restored\nactive-restored\nsuspended-restored\n');
  assert.ok(!(r.stdout+r.stderr).includes(secret));
  const listing=spawnSync('tar',['-tf',join(f.home,'data','lakebase-databases.tar')],{encoding:'utf8'});assert.equal(listing.status,0,listing.stderr);
  assert.deepEqual(listing.stdout.split('\n').filter(x=>x.endsWith('.dump')).map(x=>x.replace(/^\.\//,'')).sort(),['lb_0000000000000001.dump','lb_0000000000000001_b_aaaaaaaaaaaa.dump','lb_0000000000000002.dump'].sort(),'project and branch in the package');
  assert.match(readFileSync(join(f.home,'tmp','dumped-args'),'utf8'),/--create[^\n]*--dbname=lb_0000000000000001_b_aaaaaaaaaaaa/,'pg_dump --create takes ACL and ALTER ROLE ... IN DATABASE from branch database');
  const blocked=fixture();try{
   const refusal=blocked.run('trap \'if [ "$LB_BARRIER_ACTIVE" = 1 ];then lakebase_reopen;fi\' EXIT\nlakebase_backup "$DATA" "$KEYS"',{PROOF_CONNECTED:'1',DATACUBE_BARRIER_TIMEOUT:'0'});
   assert.notEqual(refusal.status,0);assert.match(refusal.stderr,/conexões Datacube Database ainda abertas/);
   assert.equal(existsSync(join(blocked.home,'tmp','dumped')),false,'does not export as long as there is no session, including idle');
   assert.equal(existsSync(join(blocked.home,'data','lakebase-databases.tar')),false);
   assert.equal(readFileSync(join(blocked.home,'tmp','restored'),'utf8'),'active-restored\nactive-restored\nsuspended-restored\n');
  }finally{blocked.close();}
 }finally{f.close();}
});
test('database backups warn about orphaned branches and reject other inconsistencies',posixOnly,()=>{
 const f=fixture();try{
  const r=f.run('lakebase_backup "$DATA" "$KEYS"',{PROOF_ORPHAN:'ok'});assert.equal(r.status,0,r.stdout+r.stderr);
  assert.match(r.stderr,/aviso: banco de branch órfão ignorado: lb_0000000000000001_b_bbbbbbbbbbbb/);
  const tarList=spawnSync('tar',['-tf',join(f.home,'data','lakebase-databases.tar')],{encoding:'utf8'});assert.ok(!tarList.stdout.includes('bbbbbbbbbbbb'),'the orphan does not enter the tar');
  const meta=spawnSync('tar',['-xOf',join(f.home,'data','lakebase-databases.tar'),'./metadata.tsv'],{encoding:'utf8'});assert.ok(!meta.stdout.includes('bbbbbbbbbbbb'),'restoration does not wait for you');
  assert.ok(!readFileSync(join(f.home,'tmp','dumped-args'),'utf8').includes('bbbbbbbbbbbb'),'is not exported');
 }finally{f.close();}
 const g=fixture();try{
  const r=g.run('trap \'if [ "$LB_BARRIER_ACTIVE" = 1 ];then lakebase_reopen;fi\' EXIT\nlakebase_backup "$DATA" "$KEYS"',{PROOF_ORPHAN:'stranger'});
  assert.notEqual(r.status,0);assert.match(r.stderr,/divergentes/);
 }finally{g.close();}
});
test('backups before migration 0071 copy only projects when the branch table is absent',posixOnly,()=>{
 const f=fixture();try{
  const r=f.run('lakebase_backup "$DATA" "$KEYS"',{PROOF_BRANCHES_TABLE:'f'});assert.equal(r.status,0,r.stdout+r.stderr);
  const listing=spawnSync('tar',['-tf',join(f.home,'data','lakebase-databases.tar')],{encoding:'utf8'});assert.equal(listing.status,0,listing.stderr);
  assert.deepEqual(listing.stdout.split('\n').filter(x=>x.endsWith('.dump')).map(x=>x.replace(/^\.\//,'')).sort(),['lb_0000000000000001.dump','lb_0000000000000002.dump']);
 }finally{f.close();}
 const old=fixture();try{
  const source=join(old.home,'payload');mkdirSync(source);
  writeFileSync(join(source,'metadata.tsv'),'lb_0000000000000001|t|-1\nlb_0000000000000002|f|-1\n');for(const x of ['lb_0000000000000001','lb_0000000000000002'])writeFileSync(join(source,x+'.dump'),'x');
  writeFileSync(join(old.home,'data','manifest.json'),JSON.stringify({components:[{id:'postgres-lakebase',kind:'lakebase-dumps',file:'lakebase-databases.tar'}]}));
  const tar=spawnSync('tar',['-cf',join(old.home,'data','lakebase-databases.tar'),'-C',source,'.'],{encoding:'utf8'});assert.equal(tar.status,0,tar.stderr);
  const r=old.run('lakebase_restore "$DATA"',{PROOF_BRANCHES_TABLE:'f'});
  // Package before 0071 restored in a register without branches: it passes from registration and to only in private keys that the test does not have.
  assert.notEqual(r.status,0);assert.match(r.stderr,/papéis privados Datacube Database ausentes/);assert.doesNotMatch(r.stderr,/não correspondem/);
 }finally{old.close();}
});
test('database restore validates projects and branches against the restored registry',posixOnly,()=>{
 const pack=(names)=>{
  const f=fixture(),source=join(f.home,'payload');mkdirSync(source);
  writeFileSync(join(source,'metadata.tsv'),names.map(x=>x+'|t|-1\n').join(''));for(const x of names)writeFileSync(join(source,x+'.dump'),'x');
  writeFileSync(join(f.home,'data','manifest.json'),JSON.stringify({components:[{id:'postgres-lakebase',kind:'lakebase-dumps',file:'lakebase-databases.tar'}]}));
  const tar=spawnSync('tar',['-cf',join(f.home,'data','lakebase-databases.tar'),'-C',source,'.'],{encoding:'utf8'});assert.equal(tar.status,0,tar.stderr);
  return f;};
 const ok=pack(['lb_0000000000000001','lb_0000000000000001_b_aaaaaaaaaaaa','lb_0000000000000002']);
 try{
  const r=ok.run('lakebase_restore "$DATA"');
  // It passed format, registration (projects + branches) and dumps; to private keys only, that the test environment does not have.
  assert.notEqual(r.status,0);assert.match(r.stderr,/papéis privados Datacube Database ausentes/);assert.doesNotMatch(r.stderr,/fora do formato|não correspondem|ausente\b.*dump/);
 }finally{ok.close();}
 const missing=pack(['lb_0000000000000001','lb_0000000000000002']);
 try{const r=missing.run('lakebase_restore "$DATA"');assert.notEqual(r.status,0);assert.match(r.stderr,/não correspondem ao cadastro/);}finally{missing.close();}
});
test('database restore rejects keys in public files before making changes',posixOnly,()=>{
 const f=fixture();try{
  const source=join(f.home,'payload');mkdirSync(source);writeFileSync(join(source,'metadata.tsv'),'');writeFileSync(join(source,'lakebase_globals.sql'),secret);
  writeFileSync(join(f.home,'data','manifest.json'),JSON.stringify({components:[{id:'postgres-lakebase',kind:'lakebase-dumps',file:'lakebase-databases.tar'}]}));
  const tar=spawnSync('tar',['-cf',join(f.home,'data','lakebase-databases.tar'),'-C',source,'.'],{encoding:'utf8'});assert.equal(tar.status,0,tar.stderr);
  const r=f.run('lakebase_restore "$DATA"');assert.notEqual(r.status,0);assert.match(r.stderr,/fora do formato/);assert.ok(!(r.stdout+r.stderr).includes(secret));
 }finally{f.close();}
});

// Bootstrap (runs each up and upgrade): PostgreSQL only reloads the reloaded pg_hba.conf, and Compose does not recreate the container when only the
// contents of the file change. Bootstrap checks the hba and ends up reloading; with syntax error, refuses without reloading.
const bootstrapMocks=String.raw`
cat(){ if [ "$#" -eq 0 ]; then command cat; else printf 'x'; fi; }
psql(){ return 0; }
lb_psql(){
 case "$*" in
  *pg_hba_file_rules*) printf '%s' "$PROOF_HBA_ERRORS"; printf 'hba-checked\n' >> "$TMPDIR/calls" ;;
  *pg_reload_conf*) printf 'reload\n' >> "$TMPDIR/calls" ;;
  *) command cat > /dev/null; printf 'roles\n' >> "$TMPDIR/calls" ;;
 esac
 return 0
}
lakebase_reopen(){ return 0; }
`;
test('database bootstrap secures roles and validates pg_hba before reloading',posixOnly,()=>{
 const f=fixture();try{
  const ok=f.run(bootstrapMocks+'\nlakebase_bootstrap',{PROOF_HBA_ERRORS:''});
  assert.equal(ok.status,0,ok.stdout+ok.stderr);
  assert.equal(readFileSync(join(f.home,'tmp','calls'),'utf8'),'roles\nhba-checked\nreload\n','papers and passwords first, then the hba conference, last the reload');
  rmSync(join(f.home,'tmp','calls'));
  const bad=f.run(bootstrapMocks+'\nlakebase_bootstrap',{PROOF_HBA_ERRORS:'linha 8: invalid authentication method "scram-sha-999"'});
  assert.notEqual(bad.status,0);assert.match(bad.stderr,/pg_hba\.conf do Datacube Database com erro \(linha 8: .*scram-sha-999.*\); nada foi recarregado/);
  assert.equal(readFileSync(join(f.home,'tmp','calls'),'utf8'),'roles\nhba-checked\n','with syntax error does not reach the reload');
 }finally{f.close();}
});
// Datacube Database CDF (DAT-248): bootstrap creates datacube_cdf role in an idempotent way (CREATE only if missing, ALTER always password per psql variable),
// without superuser, and hba only admits this role by TCP databases in lb_*, Not by replication or loopback.
const cdfMocks=String.raw`
cat(){ if [ "$#" -eq 0 ]; then command cat; else printf 'x'; fi; }
psql(){ return 0; }
lb_psql(){
 case "$*" in
  *pg_hba_file_rules*) printf '' ;;
  *pg_reload_conf*) : ;;
  *) printf '%s\n' "$*" > "$TMPDIR/args"; command cat > "$TMPDIR/sql" ;;
 esac
 return 0
}
lakebase_reopen(){ return 0; }
`;
test('database CDF bootstrap creates a role without superuser privileges',posixOnly,()=>{
 const f=fixture();try{
  const r=f.run(cdfMocks+'\nlakebase_bootstrap');assert.equal(r.status,0,r.stdout+r.stderr);
  const sql=readFileSync(join(f.home,'tmp','sql'),'utf8'),args=readFileSync(join(f.home,'tmp','args'),'utf8');
  assert.match(args,/-v cdf_password=/);
  assert.match(sql,/CREATE ROLE datacube_cdf LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS[^\n]*\nWHERE NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname='datacube_cdf'\)\\gexec/);
  assert.match(sql,/ALTER ROLE datacube_cdf LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS/);
  assert.match(sql,/format\('ALTER ROLE datacube_cdf PASSWORD %L', :'cdf_password'\)\\gexec/);
  assert.ok(!/cdf_password\s*=\s*'/.test(sql),'password never appears in SQL');
  const hba=readFileSync(fileURLToPath(new URL('../compose/config/lakebase-pg_hba.conf',import.meta.url)),'utf8').split('\n').filter(l=>/datacube_cdf/.test(l)&&!l.startsWith('#')).map(l=>l.split(/\s+/).join(' '));
  assert.deepEqual(hba,[
   'host all,replication datacube_cdf 127.0.0.1/32 reject','host all,replication datacube_cdf ::1/128 reject','host replication datacube_cdf all reject',
   'host /^lb_[0-9a-f]{16}(_b_[0-9a-f]{12})?$ datacube_cdf all scram-sha-256','host all datacube_cdf all reject']);
 }finally{f.close();}
});
