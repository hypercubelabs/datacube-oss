// Transport privacy: real CLI functions without starting installation or Docker.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {platformEnvironment} from '../../workers/dispatcher/src/platform-env.ts';

const psSource=fileURLToPath(new URL('../cli/datacube.ps1',import.meta.url));
const shSource=readFileSync(new URL('../cli/datacube.sh',import.meta.url),'utf8');
const computeSource=readFileSync(new URL('../cli/compute-env.sh',import.meta.url),'utf8');

test('the CLI preserves .env precedence and special characters in protected files',()=>{
 const dir=mkdtempSync(join(tmpdir(),'dc-platform-private-')),home=join(dir,'home'),key='DATACUBE_PLATFORM_TESS_MODEL_API_KEY',value='ficticio " = valor\n$(nao_executar)\n\n';
 mkdirSync(home);const windows=process.platform==='win32';
 const script=join(dir,windows?'snapshot.ps1':'snapshot.sh');
 const content=windows?String.raw`param([string]$Source,[string]$DatacubeHome)
$ErrorActionPreference='Stop'
$Utf8NoBom=New-Object System.Text.UTF8Encoding($false)
function Fail([string]$Text){throw $Text}
function Say([string]$Text){}
$tokens=$null;$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($Source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'CLI inválido'}
foreach($name in @('Write-TextFile','Get-IcaclsEntries','Protect-SecretsDirectory','Import-PlatformEnv','Write-PlatformEnvSnapshot')){
 $fn=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name},$true)
 Invoke-Expression $fn.Extent.Text
}
Import-PlatformEnv
Write-PlatformEnvSnapshot
`: '#!/bin/sh\nset -eu\nfail(){ printf "%s\\n" "$*" >&2; exit 1; }\nsay(){ :; }\n'+['import_platform_env','write_platform_env_snapshot'].map(name=>shSource.match(new RegExp('^'+name+'\\(\\) \\{[\\s\\S]*?^\\}','m'))[0]).join('\n')+'\nimport_platform_env\nwrite_platform_env_snapshot\n';
 writeFileSync(script,content);
 const base=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('DATACUBE_PLATFORM_'))),file=join(home,'secrets','platform_env');
 function run(extra={}){const result=spawnSync(windows?'powershell.exe':'sh',windows?['-NoProfile','-ExecutionPolicy','Bypass','-File',script,psSource,home]:[script],{encoding:'utf8',env:{...base,DATACUBE_HOME:home,...extra},timeout:30000});assert.equal(result.status,0,result.stdout+'\n'+result.stderr);assert.ok(!(result.stdout+result.stderr).includes(value));}
 try{
  run({[key]:value});assert.equal(platformEnvironment({DATACUBE_PLATFORM_SECRET_ENV_FILE:file})[key],value);
  writeFileSync(join(home,'.env'),key+'="override fictício"\n');run({[key]:value});assert.equal(platformEnvironment({DATACUBE_PLATFORM_SECRET_ENV_FILE:file})[key],'override fictício');
  rmSync(join(home,'.env'));run();assert.equal(readFileSync(file).byteLength,0);
  if(!windows){assert.equal(statSync(join(home,'secrets')).mode&0o777,0o700);assert.equal(statSync(file).mode&0o777,0o444);}
 }finally{rmSync(dir,{recursive:true,force:true});}
});


test('purge removes the private snapshot only after successful shutdown and preserves unrelated files',()=>{
 const dir=mkdtempSync(join(tmpdir(),'dc-platform-purge-')),home=join(dir,'home'),windows=process.platform==='win32';
 mkdirSync(join(home,'secrets'),{recursive:true});writeFileSync(join(home,'installation.json'),'{}');writeFileSync(join(home,'secrets','platform_env'),'ficticio privado');writeFileSync(join(home,'secrets','usuario.txt'),'preservar');
 const script=join(dir,windows?'purge.ps1':'purge.sh');
 const content=windows?String.raw`param([string]$Source,[string]$DatacubeHome)
$ErrorActionPreference='Stop'
$DatacubeHome=[IO.Path]::GetFullPath($DatacubeHome)
if(-not $DatacubeHome.StartsWith([IO.Path]::GetFullPath([IO.Path]::GetTempPath()),[StringComparison]::OrdinalIgnoreCase)){throw 'fixture fora da pasta temporária'}
$Rest=@('--yes');$Project='teste';$env:DATACUBE_LEDGER_VOLUME='fixture'
function Say([string]$Text){}
function Fail([string]$Text){throw $Text}
function Set-DatacubeEnvironment{}
function Remove-LakebaseSecrets{}
function Invoke-Compose{$script:ComposeExit=[int]$env:FAKE_PURGE_EXIT}
function Invoke-Docker{$script:DockerExit=1}
$tokens=$null;$errors=$null;$ast=[System.Management.Automation.Language.Parser]::ParseFile($Source,[ref]$tokens,[ref]$errors)
$fn=$ast.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Invoke-Purge'},$true)
Invoke-Expression $fn.Extent.Text
Invoke-Purge
`: String.raw`#!/bin/sh
set -eu
fail(){ exit 1; }
say(){ :; }
export_environment(){ :; }
dc(){ return "$FAKE_PURGE_EXIT"; }
docker(){ return 1; }
`+computeSource.match(/^remove_lakebase_secrets\(\) \{[\s\S]*?^\}/m)[0]+'\n'+shSource.match(/^cmd_purge\(\) \{[\s\S]*?^\}/m)[0]+'\ncmd_purge --yes\n';
 writeFileSync(script,content);const base=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('DATACUBE_PLATFORM_')));
 function run(exit){return spawnSync(windows?'powershell.exe':'sh',windows?['-NoProfile','-ExecutionPolicy','Bypass','-File',script,psSource,home]:[script],{encoding:'utf8',env:{...base,DATACUBE_HOME:home,DATACUBE_PROJECT:'teste',DATACUBE_LEDGER_VOLUME:'fixture',FAKE_PURGE_EXIT:String(exit)},timeout:30000});}
 try{
  assert.notEqual(run(1).status,0);assert.equal(readFileSync(join(home,'secrets','platform_env'),'utf8'),'ficticio privado');
  const result=run(0);assert.equal(result.status,0,result.stdout+result.stderr);assert.throws(()=>readFileSync(join(home,'secrets','platform_env')),{code:'ENOENT'});assert.equal(readFileSync(join(home,'secrets','usuario.txt'),'utf8'),'preservar');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
