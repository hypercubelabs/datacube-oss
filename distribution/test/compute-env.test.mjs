// Persistent configuration public procurement: real functions, without installing or initiating services.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const windows=process.platform==='win32',platform=windows?'Windows':'POSIX';
const modulePath=fileURLToPath(new URL(windows?'../cli/compute-env.ps1':'../cli/compute-env.sh',import.meta.url));
const profilePath=fileURLToPath(new URL('../profiles/compact.json',import.meta.url));
const shellSource=readFileSync(new URL('../cli/datacube.sh',import.meta.url),'utf8');
const profileFunction=shellSource.match(/^profile_value\(\) \{[\s\S]*?^\}/m)[0];
const cleanEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('DATACUBE_APPS')&&!name.startsWith('DATACUBE_LAKEBASE')));
const workerLabel='apps-'+createHash('sha256').update('fixture-compact').digest('hex').slice(0,32);
function fixture(){
 const home=mkdtempSync(join(tmpdir(),'dc-compute-env-')),script=join(home,windows?'probe.ps1':'probe.sh');
 const ps=String.raw`param([string]$Module,[string]$DatacubeHome,[string]$ProfileFile)
$ErrorActionPreference='Stop'
$Profile=Get-Content -Raw $ProfileFile | ConvertFrom-Json
$Project='fixture'
$Port=[int]$env:DATACUBE_PORT
function Fail([string]$Text){throw $Text}
function Invoke-Docker {
 if($args[0] -eq 'volume'){$script:DockerExit=if($env:PROOF_VOLUME_EXISTS -eq '1'){0}else{1};return}
 if($args -notcontains ('label=datacube.worker='+$env:PROOF_WORKER_LABEL)){throw 'alvo incorreto'}
 $script:DockerExit=0
 if($env:PROOF_LIVE_APP -eq '1'){'fixture-app'}
}
function New-RandomHex { 'a' * 64 }
function Write-TextFile([string]$Path,[string]$Text){[IO.File]::WriteAllText($Path,$Text,[Text.UTF8Encoding]::new($false))}
function Write-Secret([string]$Name,[string]$Text){$null=New-Item -Type Directory -Force -Path (Join-Path $DatacubeHome 'secrets');Write-TextFile (Join-Path $DatacubeHome "secrets/$Name") $Text}
function Invoke-TarIn([string]$Directory,[string[]]$Arguments){Push-Location $Directory;try{& tar.exe @Arguments;$script:TarExit=$LASTEXITCODE}finally{Pop-Location}}
. $Module
if($env:PROOF_RESTORE_SOURCE){Restore-ComputeConfiguration $env:PROOF_RESTORE_SOURCE (Join-Path $DatacubeHome 'restored');$DatacubeHome=Join-Path $DatacubeHome 'restored';$Port=18470}
Import-ComputeEnvironment
Import-ComputeEnvironment
if($env:PROOF_INIT_LAKEBASE -eq '1'){Initialize-LakebaseSecrets -ExistingOnly:($env:PROOF_EXISTING_ONLY -eq '1')}
if($env:PROOF_SNAPSHOT -eq '1'){Write-ComputeConfiguration}
if($env:PROOF_DISABLE -eq '1'){Assert-AppsCanDisable}
[ordered]@{mode=$env:DATACUBE_APPS;memory=$env:DATACUBE_APPS_MEMORY_BYTES;count=$env:DATACUBE_APPS_MAX_RUNNING;cpu=$env:DATACUBE_APPS_NANO_CPUS;vm=$ReqVmMib;ram=$ReqRamMib;comfort=$ComfortRamMib;fingerprint=$ComputeOptions;lakebase=$env:DATACUBE_LAKEBASE;managed=$env:DATACUBE_LAKEBASE_MANAGED;port=$env:DATACUBE_LAKEBASE_PORT} | ConvertTo-Json -Compress
`;
 const sh='#!/bin/sh\nset -eu\nfail(){ printf "%s\\n" "$*" >&2; exit 1; }\n'+profileFunction+String.raw`
. "$MODULE_PATH"
if [ -n "$PROOF_RESTORE_SOURCE" ]; then restore_compute_configuration "$PROOF_RESTORE_SOURCE" "$DATACUBE_HOME/restored";DATACUBE_HOME=$DATACUBE_HOME/restored;DATACUBE_PORT=18470;fi
import_compute_environment
import_compute_environment
docker(){
 if [ "$1" = volume ]; then if [ "$PROOF_VOLUME_EXISTS" = 1 ];then return 0;else return 1;fi;fi
 case "$*" in *"label=datacube.worker=$PROOF_WORKER_LABEL"*) ;; *) fail 'alvo incorreto' ;; esac
 [ "$PROOF_LIVE_APP" != 1 ] || printf '%s\n' fixture-app
}
rand_hex(){ printf '%s' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; }
write_secret(){ mkdir -p "$DATACUBE_HOME/secrets";printf '%s' "$2" > "$DATACUBE_HOME/secrets/$1"; }
if [ "$PROOF_INIT_LAKEBASE" = 1 ]; then if [ "$PROOF_EXISTING_ONLY" = 1 ];then ensure_lakebase_secrets existing;else ensure_lakebase_secrets;fi;fi
if [ "$PROOF_SNAPSHOT" = 1 ]; then write_compute_configuration;fi
if [ "$PROOF_DISABLE" = 1 ]; then assert_apps_can_disable; fi
printf '{"mode":"%s","memory":"%s","count":"%s","cpu":"%s","vm":%s,"ram":%s,"comfort":%s,"fingerprint":"%s","lakebase":"%s","managed":"%s","port":"%s"}\n' "$DATACUBE_APPS" "$DATACUBE_APPS_MEMORY_BYTES" "$DATACUBE_APPS_MAX_RUNNING" "$DATACUBE_APPS_NANO_CPUS" "$REQ_VM_MIB" "$REQ_RAM_MIB" "$COMFORT_RAM_MIB" "$COMPUTE_OPTIONS" "$DATACUBE_LAKEBASE" "$DATACUBE_LAKEBASE_MANAGED" "$DATACUBE_LAKEBASE_PORT"
`;
 writeFileSync(script,windows?ps:sh);
 return {home,run(extra={}){return spawnSync(windows?'powershell.exe':'sh',windows?['-NoProfile','-ExecutionPolicy','Bypass','-File',script,modulePath,home,profilePath]:[script],{encoding:'utf8',timeout:15000,env:{...cleanEnv,PROOF_WORKER_LABEL:workerLabel,PROOF_LIVE_APP:'0',PROOF_DISABLE:'0',PROOF_VOLUME_EXISTS:'0',PROOF_INIT_LAKEBASE:'0',PROOF_EXISTING_ONLY:'0',PROOF_SNAPSHOT:'0',PROOF_RESTORE_SOURCE:'',DATACUBE_HOME:home,DATACUBE_PROJECT:'fixture',DATACUBE_PORT:'8470',PROFILE_FILE:profilePath,MODULE_PATH:modulePath,...extra}});},close(){rmSync(home,{recursive:true,force:true});}};
}
test(`compute.env (${platform}) persists across processes, overrides environment values and reserves Apps memory`,()=>{
 const f=fixture();
 try{
  const read=extra=>{const r=f.run(extra);assert.equal(r.status,0,r.stdout+r.stderr);return JSON.parse(r.stdout);};
  assert.deepEqual(read(),{mode:'off',memory:'268435456',count:'1',cpu:'1000000000',vm:6144,ram:2320,comfort:3712,fingerprint:'off',lakebase:'off',managed:'off',port:'8473'});
  assert.equal(read({DATACUBE_PORT:'65535'}).port,'5433','Off option does not invalidate the application maximum port');
  writeFileSync(join(f.home,'compute.env'),'# sem segredo\r\nDATACUBE_APPS = on\r\n');
  const enabled=read({DATACUBE_APPS:'off'});
  assert.deepEqual(enabled,{mode:'on',memory:'268435456',count:'1',cpu:'1000000000',vm:6400,ram:2640,comfort:4224,fingerprint:'on/256/1000000000/1',lakebase:'off',managed:'off',port:'8473'});
  assert.deepEqual(read(),enabled,'a new process rereads the persistent configuration');
  writeFileSync(join(f.home,'compute.env'),'DATACUBE_APPS=off');
  assert.equal(read({DATACUBE_APPS:'on'}).mode,'off');
 }finally{f.close();}
});
test(`compute.env (${platform}) rejects invalid or duplicate options without executing values or abandoning active apps`,()=>{
 const f=fixture(),marker=join(f.home,'never-created'),secret='ficticio-nao-imprimir';
 try{
  const injection=windows?"DATACUBE_APPS=on$(New-Item -ItemType File -LiteralPath '"+marker.replaceAll("'","''")+"')":"DATACUBE_APPS=on$(touch '"+marker.replaceAll("'","'\\''")+"')";
  for(const text of ['DATACUBE_APPS=talvez','DATACUBE_APPS=ON','DATACUBE_APPS=on\nDATACUBE_APPS=off','DATACUBE_LAKEBASE=ON','DATACUBE_LAKEBASE=on\nDATACUBE_LAKEBASE=off','DATACUBE_LAKEBASE_PORT=8470','DATACUBE_LAKEBASE_PORT=65536',`DATACUBE_LAKEBASE_ADMIN_URL=${secret}`,`DATACUBE_PLATFORM_KEY=${secret}`,`DATACUBE_APPS=on$(echo ${secret})`,injection]){
   writeFileSync(join(f.home,'compute.env'),text);const r=f.run();assert.notEqual(r.status,0);assert.ok(!(r.stdout+r.stderr).includes(secret));assert.equal(existsSync(marker),false);
  }
  writeFileSync(join(f.home,'compute.env'),'DATACUBE_APPS=off');
  const active=f.run({PROOF_DISABLE:'1',PROOF_LIVE_APP:'1'});assert.notEqual(active.status,0);assert.match(active.stdout+active.stderr,/DATACUBE_APPS/);
  assert.equal(f.run({PROOF_DISABLE:'1',PROOF_LIVE_APP:'0'}).status,0);
 }finally{f.close();}
});

test(`compute.env (${platform}) persists database and ingress reservations alongside Apps`,()=>{
 const f=fixture();
 try{
  const read=extra=>{const r=f.run(extra);assert.equal(r.status,0,r.stdout+r.stderr);return JSON.parse(r.stdout);};
  writeFileSync(join(f.home,'compute.env'),'DATACUBE_APPS=on\nDATACUBE_LAKEBASE=on\nDATACUBE_LAKEBASE_PORT=18473\n');
  const enabled=read({DATACUBE_LAKEBASE:'off'});
  assert.equal(enabled.lakebase,'on');assert.equal(enabled.managed,'on');assert.equal(enabled.port,'18473');
  assert.equal(enabled.vm,6848);assert.equal(enabled.ram,3200);assert.equal(enabled.comfort,5120);
  assert.equal(enabled.fingerprint,'on/256/1000000000/1/lakebase/on/256/64/18473');
  assert.deepEqual(read(),enabled,'new process saves options without accumulating the reservation');
  mkdirSync(join(f.home,'secrets'));writeFileSync(join(f.home,'secrets','lakebase_initialized'),'1');
  writeFileSync(join(f.home,'compute.env'),'DATACUBE_LAKEBASE=off');
  const disabled=read();assert.equal(disabled.lakebase,'off');assert.equal(disabled.managed,'on');
  assert.equal(disabled.vm,6592,'managed history remains in the data plan and backup');
  assert.equal(disabled.fingerprint,'off/lakebase/off/256/64/8473');
 }finally{f.close();}
});

test(`database startup (${platform}) preserves identity and rejects volumes without keys`,()=>{
 const f=fixture(),foreign=fixture();
 try{
  writeFileSync(join(f.home,'compute.env'),'DATACUBE_LAKEBASE=on');
  const first=f.run({PROOF_INIT_LAKEBASE:'1'});assert.equal(first.status,0,first.stdout+first.stderr);
  const names=['lakebase_superuser_password','lakebase_admin_password','lakebase_admin_url','lakebase_initialized'];
  const before=names.map(n=>readFileSync(join(f.home,'secrets',n)));
  assert.equal(f.run({PROOF_INIT_LAKEBASE:'1',PROOF_VOLUME_EXISTS:'1'}).status,0);
  assert.deepEqual(names.map(n=>readFileSync(join(f.home,'secrets',n))),before);
  assert.ok(!(first.stdout+first.stderr).includes('a'.repeat(64)));
  rmSync(join(f.home,'secrets','lakebase_admin_password'));
  const missing=f.run({PROOF_INIT_LAKEBASE:'1'});assert.notEqual(missing.status,0);assert.equal(existsSync(join(f.home,'secrets','lakebase_admin_password')),false);
  writeFileSync(join(foreign.home,'compute.env'),'DATACUBE_LAKEBASE=on');
  assert.notEqual(foreign.run({PROOF_INIT_LAKEBASE:'1',PROOF_EXISTING_ONLY:'1'}).status,0,'backup requires previous preparation without creating identity');
  assert.equal(existsSync(join(foreign.home,'secrets','lakebase_superuser_password')),false);
  assert.notEqual(foreign.run({PROOF_INIT_LAKEBASE:'1',PROOF_VOLUME_EXISTS:'1'}).status,0);
  assert.equal(existsSync(join(foreign.home,'secrets','lakebase_superuser_password')),false);
 }finally{f.close();foreign.close();}
});

test(`compute backup (${platform}) includes only public topology and restore resets ports and rejects private content`,()=>{
 const f=fixture();
 try{
  writeFileSync(join(f.home,'compute.env'),'DATACUBE_APPS=on\nDATACUBE_LAKEBASE=on\nDATACUBE_LAKEBASE_PORT=28473');
  let r=f.run({PROOF_SNAPSHOT:'1'});assert.equal(r.status,0,r.stdout+r.stderr);
  const snapshot=readFileSync(join(f.home,'compute-config.json'),'utf8');
  assert.deepEqual(JSON.parse(snapshot),{schema:1,apps:'on',lakebase:'on',lakebaseManaged:true});
  writeFileSync(join(f.home,'lakebase-databases.tar'),'fixture-presence-only');
  let archive=spawnSync('tar',['-cf',join(f.home,'config.tar'),'-C',f.home,'compute-config.json'],{encoding:'utf8'});assert.equal(archive.status,0,archive.stderr);
  r=f.run({PROOF_RESTORE_SOURCE:f.home});assert.equal(r.status,0,r.stdout+r.stderr);
  const restored=JSON.parse(r.stdout);assert.equal(restored.port,'18473');assert.equal(restored.lakebase,'on');assert.equal(restored.managed,'on');
  const before=readFileSync(join(f.home,'restored','compute.env'));
  const privateValue='ficticio-nao-publicar';
  writeFileSync(join(f.home,'compute-config.json'),JSON.stringify({...JSON.parse(snapshot),password:privateValue}));
  archive=spawnSync('tar',['-cf',join(f.home,'config.tar'),'-C',f.home,'compute-config.json'],{encoding:'utf8'});assert.equal(archive.status,0,archive.stderr);
  r=f.run({PROOF_RESTORE_SOURCE:f.home});assert.notEqual(r.status,0);assert.ok(!(r.stdout+r.stderr).includes(privateValue));
  assert.deepEqual(readFileSync(join(f.home,'restored','compute.env')),before);
 }finally{f.close();}
});
