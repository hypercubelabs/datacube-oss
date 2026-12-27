// Datacube Database (DAT-248, CMP-05) restore engine: the actual Bash scripts on temporary folders (without PostgreSQL).
// The proof with actual PostgreSQL (line 1, instant, line 2, job; missing segment; reexecution) is described in the PR; here are the
// validation rules, the WAL chain, the defense against symlink and cleaning.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,readdirSync,mkdirSync,symlinkSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {gzipSync} from 'node:zlib';
const engine=fileURLToPath(new URL('../compose/config/lakebase-pitr-restore.sh',import.meta.url));
const archiver=fileURLToPath(new URL('../compose/config/lakebase-archiver.sh',import.meta.url));
const posixOnly={skip:process.platform==='win32'?'scripts executados em filesystem POSIX do contêiner — validar no Linux':false};
const P='lb_0123456789abcdef',Q='lb_fedcba9876543210';
const BR=`${P}_b_0123456789ab`;
const segName=n=>`00000001${Math.floor(n/256).toString(16).toUpperCase().padStart(8,'0')}${(n%256).toString(16).toUpperCase().padStart(8,'0')}`;
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'lakebase-pitr-')),wal=join(root,'wal'),jobs=join(root,'jobs'),scratch=join(root,'scratch');
  for(const d of [wal,jobs,scratch,join(wal,'base')])mkdirSync(d,{recursive:true});
  writeFileSync(join(root,'pw'),'segredo-de-teste');
  const env={...process.env,LAKEBASE_WAL_ARCHIVE_DIR:wal,LAKEBASE_PITR_JOBS_DIR:jobs,LAKEBASE_PITR_SCRATCH_DIR:scratch,LAKEBASE_PITR_LOADER_PASSWORD_FILE:join(root,'pw'),LAKEBASE_PITR_RUN_AS:'',LAKEBASE_PITR_BASE:'off',LAKEBASE_PITR_SCRATCH_FREE_KB:'100000000',LAKEBASE_WAL_ARCHIVE_UID:String(process.getuid?.()??0),LAKEBASE_PITR_JOBS_UID:String(process.getuid?.()??0)};
  const id=()=>crypto.randomUUID();
  const job=(over={},jid=id())=>{
    const body={jobId:jid,source:P,target:BR,owner:`${P}_owner`,at:'2026-11-08T12:00:00.123456Z',...over};
    writeFileSync(join(jobs,`${jid}.json`),JSON.stringify(body)+'\n');return jid;
  };
  // base: start of WAL in segment 6; invalid tarball purpose (test does not rise PostgreSQL)
  const base=(name,finishedAt,tarball='nao-e-um-tar')=>{
    const d=join(wal,'base',name);mkdirSync(d);
    writeFileSync(join(d,'meta.json'),`{"name":"${name}","startedAt":"${finishedAt}","finishedAt":"${finishedAt}","startLsn":"0/6000028","startWal":"${segName(6)}","timeline":1,"bytes":1}\n`);
    if(tarball)writeFileSync(join(d,'base.tar.gz'),tarball);
  };
  const segments=(from,to,skip=[])=>{for(let n=from;n<=to;n++){if(skip.includes(n))continue;const p=join(wal,segName(n)+'.gz');writeFileSync(p,gzipSync(Buffer.alloc(64,n)));const t=new Date('2026-11-08T13:00:00Z');utimesSync(p,t,t);}};
  const sweep=()=>spawnSync('bash',[engine,'sweep'],{env,encoding:'utf8'});
  const result=jid=>JSON.parse(readFileSync(join(jobs,`${jid}.result.json`),'utf8'));
  return {root,wal,jobs,scratch,env,job,base,segments,sweep,result,close:()=>rmSync(root,{recursive:true,force:true})};
}

test('PITR validates job identity, owner, project and target time before writing',posixOnly,()=>{
  const f=fixture();
  try{
    f.base('20261107T000000Z','2026-11-07T00:00:05Z');f.segments(6,8);
    const cases=[
      [f.job({target:`${Q}_b_0123456789ab`}),/destino fora do projeto/],
      [f.job({owner:`${Q}_owner`}),/papel dono/],
      [f.job({owner:`${P}_owner; DROP DATABASE postgres`}),/papel dono/],
      [f.job({source:`${P}x`}),/banco de origem/],
      [f.job({source:BR}),/destino igual/],
      [f.job({at:'amanhã'}),/instante/],
      [f.job({at:'2026-11-08 12:00:00'}),/instante/],
    ];
    writeFileSync(join(f.jobs,'22222222-2222-2222-2222-222222222222.json'),JSON.stringify({jobId:'33333333-3333-3333-3333-333333333333',source:P,target:BR,owner:`${P}_owner`,at:'2026-11-08T12:00:00Z'}));
    const r=f.sweep();assert.equal(r.status,0,r.stderr);
    for(const [jid,re] of cases){const out=f.result(jid);assert.equal(out.state,'failed');assert.match(out.message,re);}
    assert.match(f.result('22222222-2222-2222-2222-222222222222').message,/identificador/);
    assert.deepEqual(readdirSync(f.scratch),[],'empty draft');
  }finally{f.close();}
});

test('PITR rejects early timestamps and removes scratch data after base corruption',posixOnly,()=>{
  const f=fixture();
  try{
    f.base('20261107T000000Z','2026-11-07T00:00:05Z');f.segments(6,8);
    const antes=f.job({at:'2026-11-06T00:00:00Z'}),corrompida=f.job({at:'2026-11-08T12:00:00Z'});
    assert.equal(f.sweep().status,0);
    assert.match(f.result(antes).message,/fora da janela/);
    const out=f.result(corrompida);assert.equal(out.state,'failed');assert.match(out.message,/não pôde ser extraída/,'WAL integrity: the flaw comes only from the lie base');
    assert.deepEqual(readdirSync(f.scratch),[],'draft deleted also in failure');
    assert.ok(!JSON.stringify(out).includes('segredo-de-teste'));
  }finally{f.close();}
});

test('PITR checks WAL integrity, recovery time and free space before promotion',posixOnly,()=>{
  const f=fixture();
  try{
    f.base('20261107T000000Z','2026-11-07T00:00:05Z');
    f.segments(6,10,[8]); // 8 to go
    const lacuna=f.job({at:'2026-11-08T12:00:00Z'});
    f.sweep();
    assert.equal(f.result(lacuna).state,'failed');assert.match(f.result(lacuna).message,/lacuna: falta o segmento 000000010000000000000008/);
    // integrity, but the instant is after the last segment archived (13:00Z)
    f.segments(8,8);
    const alem=f.job({at:'2026-11-08T14:00:00Z'});
    f.sweep();assert.match(f.result(alem).message,/ainda não foi arquivado/);
    // corrupted
    writeFileSync(join(f.wal,segName(9)+'.gz'),'lixo');
    const ruim=f.job({at:'2026-11-08T12:00:00Z'});
    f.sweep();assert.match(f.result(ruim).message,/corrompido/);
    // full sequence passes through validation and only fails in the lie base
    f.segments(9,9);
    const ok=f.job({at:'2026-11-08T12:00:00Z'});
    f.sweep();assert.match(f.result(ok).message,/não pôde ser extraída/);
    // no space
    const semEspaco=f.job({at:'2026-11-08T12:00:00Z'});
    spawnSync('bash',[engine,'sweep'],{env:{...f.env,LAKEBASE_PITR_SCRATCH_FREE_KB:'10'},encoding:'utf8'});
    assert.match(f.result(semEspaco).message,/sem espaço no rascunho/);
    assert.deepEqual(readdirSync(f.scratch),[]);
  }finally{f.close();}
});

test('PITR ignores linked jobs and prevents privileged symlink writes',posixOnly,()=>{
  const f=fixture();
  try{
    f.base('20261107T000000Z','2026-11-07T00:00:05Z');f.segments(6,8);
    const alvo=join(f.root,'alvo-sensivel');writeFileSync(alvo,'intacto');
    const jid=f.job({at:'2026-11-08T12:00:00Z'});
    // API plant symlinks in the old temporary names and result
    symlinkSync(alvo,join(f.jobs,`.result.${jid}.tmp`));symlinkSync(alvo,join(f.jobs,'.window.tmp'));
    f.sweep();
    assert.equal(readFileSync(alvo,'utf8'),'intacto');
    assert.equal(f.result(jid).state,'failed');
    // result already planted as symlink: job does not rotate
    const jid2=f.job();symlinkSync(alvo,join(f.jobs,`${jid2}.result.json`));
    f.sweep();assert.equal(readFileSync(alvo,'utf8'),'intacto');
    // job that is symlink is ignored
    const jid3=crypto.randomUUID();symlinkSync(alvo,join(f.jobs,`${jid3}.json`));
    f.sweep();assert.ok(!existsSync(join(f.jobs,`${jid3}.result.json`)));assert.equal(readFileSync(alvo,'utf8'),'intacto');
    // archiver window does not follow symlink
    writeFileSync(join(f.wal,'status.json'),'{}');
    const a=spawnSync('bash',[archiver,'once'],{env:f.env,encoding:'utf8'});assert.equal(a.status,0,a.stderr);
    assert.equal(readFileSync(alvo,'utf8'),'intacto');
  }finally{f.close();}
});

test('PITR skips completed jobs and exports window metadata without the WAL volume',posixOnly,()=>{
  const f=fixture();
  try{
    f.base('20261107T000000Z','2026-11-07T00:00:05Z');f.segments(6,8);
    const jid=f.job();
    f.sweep();const first=readFileSync(join(f.jobs,`${jid}.result.json`),'utf8');
    writeFileSync(join(f.jobs,`${jid}.result.json`),first.replace('failed','ok'));
    f.sweep();assert.match(readFileSync(join(f.jobs,`${jid}.result.json`),'utf8'),/"state":"ok"/,'did not re-execute');
    const a=spawnSync('bash',[archiver,'once'],{env:f.env,encoding:'utf8'});assert.equal(a.status,0,a.stderr);
    const w=JSON.parse(readFileSync(join(f.jobs,'window.json'),'utf8'));
    assert.equal(w.retentionDays,7);assert.equal(w.restorableFrom,'2026-11-07T00:00:05Z');assert.equal(w.restorableTo,'2026-11-08T13:00:00Z');
    assert.deepEqual(Object.keys(w).sort(),['restorableFrom','restorableTo','retentionDays','updatedAt'],'only what is required for API');
    assert.ok(existsSync(join(f.wal,'status.json')));
  }finally{f.close();}
});
