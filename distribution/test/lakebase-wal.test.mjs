// Datacube Database WAL file (DAT-248, CMP-05): the two actual Bash scripts on a temporary folder (without PostgreSQL).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,readdirSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {gunzipSync} from 'node:zlib';
const archive=fileURLToPath(new URL('../compose/config/lakebase-wal-archive.sh',import.meta.url));
const archiver=fileURLToPath(new URL('../compose/config/lakebase-archiver.sh',import.meta.url));
const posixOnly={skip:process.platform==='win32'?'scripts executados em filesystem POSIX do contêiner — validar no Linux':false};
const seg='000000010000000000000007';
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'lakebase-wal-')),dir=join(root,'archive');
  spawnSync('mkdir',['-p',dir]);
  const env={...process.env,LAKEBASE_PITR_BASE:'off',LAKEBASE_WAL_ARCHIVE_DIR:dir,LAKEBASE_WAL_ARCHIVE_UID:String(process.getuid?.()??0)};
  const put=(name,body)=>{const p=join(root,name);writeFileSync(p,body);return p;};
  const run=(src,name)=>spawnSync('bash',[archive,src,name],{env,encoding:'utf8'});
  const gc=(extra={})=>spawnSync('bash',[archiver,'once'],{env:{...env,...extra},encoding:'utf8'});
  const status=()=>JSON.parse(readFileSync(join(dir,'status.json'),'utf8'));
  return {root,dir,put,run,gc,status,close:()=>rmSync(root,{recursive:true,force:true})};
}

test('archive_command compresses WAL losslessly, records success and removes temporary files',posixOnly,()=>{
  const f=fixture();
  try{
    const body=Buffer.alloc(1<<20,7);
    const r=f.run(f.put(seg,body),seg);
    assert.equal(r.status,0,r.stderr);
    assert.deepEqual(readdirSync(f.dir).filter(n=>!n.startsWith('.last-')).sort(),[seg+'.gz']);
    const stored=readFileSync(join(f.dir,seg+'.gz'));
    assert.ok(stored.length<body.length/10,'comprimiu');
    assert.ok(gunzipSync(stored).equals(body));
    assert.ok(existsSync(join(f.dir,'.last-success')));
  }finally{f.close();}
});

test('archive_command accepts identical retries and rejects conflicting content without overwriting',posixOnly,()=>{
  const f=fixture();
  try{
    const src=f.put(seg,'conteudo A');
    assert.equal(f.run(src,seg).status,0);
    const before=readFileSync(join(f.dir,seg+'.gz'));
    assert.equal(f.run(src,seg).status,0,'identical repetition');
    const other=f.put('outro','conteudo B');
    const r=f.run(other,seg);
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/conteúdo diferente/);
    assert.ok(readFileSync(join(f.dir,seg+'.gz')).equals(before),'did not overwrite');
  }finally{f.close();}
});

test('archive failures appear in status until the next successful archive',posixOnly,()=>{
  const f=fixture();
  try{
    const src=f.put(seg,'A');
    f.run(src,seg);
    assert.notEqual(f.run(f.put('outro','B'),seg).status,0);
    assert.ok(existsSync(join(f.dir,'.last-failure')));
    assert.equal(f.gc().status,0);
    let s=f.status();
    assert.match(s.lastFailure.reason,/conteúdo diferente/);
    assert.match(s.lastFailure.at,/^\d{4}-\d\d-\d\dT/);
    assert.ok(s.lastSuccess);
    assert.equal(f.run(f.put('000000010000000000000008','C'),'000000010000000000000008').status,0);
    assert.equal(existsSync(join(f.dir,'.last-failure')),false);
    f.gc();s=f.status();
    assert.equal(s.lastFailure,null);
    assert.equal(s.count,2);
  }finally{f.close();}
});

test('retention preserves recent WAL, history and status markers while removing stale files',posixOnly,()=>{
  const f=fixture();
  try{
    const old=new Date(Date.now()-5*86400e3),fresh=new Date(Date.now()-86400e3);
    for(const n of [seg+'.gz','000000010000000000000008.gz','.orfao.tmp.1','00000002.history.gz','.last-success'])writeFileSync(join(f.dir,n),'x');
    writeFileSync(join(f.dir,'000000010000000000000009.gz'),'x');
    for(const n of [seg+'.gz','000000010000000000000008.gz','.orfao.tmp.1','00000002.history.gz','.last-success'])utimesSync(join(f.dir,n),old,old);
    utimesSync(join(f.dir,'000000010000000000000009.gz'),fresh,fresh);
    const r=f.gc({DATACUBE_LAKEBASE_PITR_RETENTION_DAYS:'2'});
    assert.equal(r.status,0,r.stderr);
    assert.deepEqual(readdirSync(f.dir).sort(),['.last-success','000000010000000000000009.gz','00000002.history.gz','status.json']);
    const s=f.status();
    assert.equal(s.retentionDays,2);assert.equal(s.lastCleanupRemoved,3);assert.equal(s.count,2);
  }finally{f.close();}
});

test('invalid retention periods outside 2 to 30 days trigger a warning and default to seven days',posixOnly,()=>{
  const f=fixture();
  try{
    const r=f.gc({DATACUBE_LAKEBASE_PITR_RETENTION_DAYS:'1',DATACUBE_LAKEBASE_PITR_MAX_GB:'abc'});
    assert.match(r.stderr,/fora de 2\.\.30/);
    const s=f.status();assert.equal(s.retentionDays,7);assert.equal(s.maxGb,10);
  }finally{f.close();}
});

// Synthetic backup base: folder name = base instant; meta.json as script saves.
const stamp=ms=>new Date(Date.now()-ms).toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z');
function base(f,name,startWal,bytes=1000){
  const d=join(f.dir,'base',name);spawnSync('mkdir',['-p',d]);
  const iso=`${name.slice(0,4)}-${name.slice(4,6)}-${name.slice(6,8)}T${name.slice(9,11)}:${name.slice(11,13)}:${name.slice(13,15)}Z`;
  writeFileSync(join(d,'meta.json'),JSON.stringify({name,startedAt:iso,finishedAt:iso,startLsn:'0/5000028',startWal,timeline:1,bytes})+'\n');
  writeFileSync(join(d,'base.tar.gz'),'x');
}

test('cleanup preserves in-window backups, the preceding base and timeline history',posixOnly,()=>{
  const f=fixture();
  try{
    const D=86400e3,b6=stamp(6*D),b4=stamp(4*D),b1=stamp(D),b0=stamp(3600e3);
    base(f,b6,'000000010000000000000001');base(f,b4,'000000010000000000000005');base(f,b1,'000000010000000000000008');base(f,b0,'00000001000000000000000A');
    const old=new Date(Date.now()-5*D);
    const wal=['000000010000000000000003.gz','000000010000000000000004.gz','000000010000000000000003.00000028.backup.gz', // pre- 4 days base, same timeline
      '000000010000000000000005.gz','000000010000000000000006.gz','000000010000000000000009.gz','00000001000000000000000B.gz','00000002.history.gz',
      '000000020000000000000004.gz', // Timeline major: smaller position not enough to delete
      '000000010000000000000005.partial.gz']; // *.partial.gz old comes out by age
    for(const n of wal){writeFileSync(join(f.dir,n),'x');utimesSync(join(f.dir,n),old,old);} // old mtime: age DOES NOT command when there is base
    const r=f.gc({DATACUBE_LAKEBASE_PITR_RETENTION_DAYS:'2'});
    assert.equal(r.status,0,r.stderr);
    assert.deepEqual(readdirSync(join(f.dir,'base')).sort(),[b4,b1,b0].sort());
    assert.deepEqual(readdirSync(f.dir).filter(n=>n.endsWith('.gz')).sort(),['000000010000000000000005.gz','000000010000000000000006.gz','000000010000000000000009.gz','00000001000000000000000B.gz','00000002.history.gz','000000020000000000000004.gz']);
    const s=f.status();
    assert.deepEqual(s.bases.map(b=>b.name),[b4,b1,b0].sort());
    assert.equal(s.basesBytes,3000);
    assert.equal(s.restorableFrom,s.bases[0].finishedAt);
    assert.match(s.restorableTo,/^\d{4}-/);
    assert.equal(s.lastBaseError,null);
  }finally{f.close();}
});

test('cleanup falls back to WAL age without a base and defaults invalid base_days to seven',posixOnly,()=>{
  const f=fixture();
  try{
    const old=new Date(Date.now()-5*86400e3);
    writeFileSync(join(f.dir,'000000010000000000000001.gz'),'x');utimesSync(join(f.dir,'000000010000000000000001.gz'),old,old);
    let r=f.gc({DATACUBE_LAKEBASE_PITR_RETENTION_DAYS:'2',DATACUBE_LAKEBASE_PITR_BASE_DAYS:'9'});
    assert.match(r.stderr,/fora de 1\.\.7/);
    assert.equal(existsSync(join(f.dir,'000000010000000000000001.gz')),false);
    let s=f.status();assert.deepEqual(s.bases,[]);assert.equal(s.restorableFrom,null);assert.equal(s.baseDays,7);
    const b1=stamp(86400e3);base(f,b1,'000000010000000000000001');
    writeFileSync(join(f.dir,'000000010000000000000001.gz'),'x');utimesSync(join(f.dir,'000000010000000000000001.gz'),old,old);
    f.gc({DATACUBE_LAKEBASE_PITR_RETENTION_DAYS:'2'});
    assert.equal(existsSync(join(f.dir,'000000010000000000000001.gz')),true,'the base of the window holds her WAL');
    assert.deepEqual(readdirSync(join(f.dir,'base')),[b1]);
  }finally{f.close();}
});

test('pg_basebackup failure records lastBaseError and removes temporary directories',posixOnly,()=>{
  const f=fixture();
  try{
    const r=spawnSync('bash',[archiver,'once'],{env:{...process.env,LAKEBASE_WAL_ARCHIVE_DIR:f.dir,LAKEBASE_WAL_ARCHIVE_UID:'0',LAKEBASE_PG_SOCKET_DIR:join(f.root,'sem-socket'),PATH:'/usr/bin:/bin'},encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    const s=f.status();
    assert.ok(s.lastBaseError&&s.lastBaseError.reason.length>0);
    assert.deepEqual(readdirSync(join(f.dir,'base')),[]);
  }finally{f.close();}
});

test('pg_basebackup timeout records lastBaseError and allows cleanup',posixOnly,()=>{
  const f=fixture();
  try{
    const bin=join(f.root,'bin');spawnSync('mkdir',['-p',bin]);
    writeFileSync(join(bin,'pg_basebackup'),['#!/bin/bash','exec sleep 60',''].join('\n'),{mode:0o755});
    const old=new Date(Date.now()-5*86400e3);
    writeFileSync(join(f.dir,'000000010000000000000001.gz'),'x');utimesSync(join(f.dir,'000000010000000000000001.gz'),old,old);
    const t0=Date.now();
    const r=spawnSync('bash',[archiver,'once'],{env:{...process.env,LAKEBASE_WAL_ARCHIVE_DIR:f.dir,LAKEBASE_WAL_ARCHIVE_UID:'0',LAKEBASE_PITR_BASE_TIMEOUT:'1',DATACUBE_LAKEBASE_PITR_RETENTION_DAYS:'2',PATH:bin+':/usr/bin:/bin'},encoding:'utf8',timeout:30000});
    assert.equal(r.status,0,r.stderr);
    assert.ok(Date.now()-t0<20000,'didn\'t wait for the whole sleep');
    const s=f.status();
    assert.match(s.lastBaseError.reason,/passou de 1s/);
    assert.deepEqual(readdirSync(join(f.dir,'base')),[]);
    assert.equal(existsSync(join(f.dir,'000000010000000000000001.gz')),false,'GC by age swivel after failure');
  }finally{f.close();}
});
