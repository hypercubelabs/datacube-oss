// Datacube Database (DAT-248, CMP-05): the archiver is a long process and reads the scripts mounted only when it starts. CLI calculates the digest of the two scripts
// before the composer up and the service receives it in the environment; changed script changes the digest and Compose recreates sidecar.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const at=name=>fileURLToPath(new URL(`../${name}`,import.meta.url));
const read=name=>readFileSync(at(name),'utf8');
const posixOnly={skip:process.platform==='win32'?'sha256sum e bash do Linux':false};

test('Compose recreates the archiver when the script digest changes',()=>{
  const yaml=read('compose/lakebase.yaml');
  const service=yaml.slice(yaml.indexOf('\n  lakebase-archiver:'));
  assert.match(service.slice(0,service.indexOf('\n  lakebase-',5)>0?service.indexOf('\n  lakebase-',5):undefined),/DATACUBE_LAKEBASE_SCRIPTS_DIGEST: \$\{DATACUBE_LAKEBASE_SCRIPTS_DIGEST:-\}/);
});

test('both CLIs hash both mounted archiver scripts before invoking Compose',()=>{
  for(const cli of ['cli/datacube.sh','cli/datacube.ps1']){
    const body=read(cli);
    assert.match(body,/DATACUBE_LAKEBASE_SCRIPTS_DIGEST/,cli);
    assert.match(body,/lakebase-archiver\.sh/,cli);
    assert.match(body,/lakebase-pitr-restore\.sh/,cli);
  }
  const yaml=read('compose/lakebase.yaml');
  assert.match(yaml,/source: lakebase_archiver, target: \/opt\/lakebase-archiver\.sh/);
  assert.match(yaml,/source: lakebase_pitr_restore, target: \/opt\/lakebase-pitr-restore\.sh/);
});

test('the Bash digest changes only when a script changes',posixOnly,()=>{
  const line=read('cli/datacube.sh').split('\n').find(l=>l.includes('DATACUBE_LAKEBASE_SCRIPTS_DIGEST=$('));
  assert.ok(line,'digest line in CLI');
  const dir=mkdtempSync(join(tmpdir(),'lb-digest-'));
  try{
    mkdirSync(join(dir,'compose/config'),{recursive:true});
    const a=join(dir,'compose/config/lakebase-archiver.sh'),b=join(dir,'compose/config/lakebase-pitr-restore.sh');
    writeFileSync(a,'echo a\n');writeFileSync(b,'echo b\n');
    const digest=()=>{const r=spawnSync('bash',['-c',`DIST_DIR=${JSON.stringify(dir)}\n${line}\nprintf %s "$DATACUBE_LAKEBASE_SCRIPTS_DIGEST"`],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout;};
    const first=digest();
    assert.match(first,/^[0-9a-f]{64}$/);
    assert.equal(digest(),first);
    writeFileSync(b,'echo b2\n');
    const second=digest();assert.notEqual(second,first);
    writeFileSync(a,'echo a2\n');
    assert.notEqual(digest(),second);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
