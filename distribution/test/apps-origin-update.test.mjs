// Update integrity: The generated Host map must exist before the new nginx, without touching the installation during the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve,sep,basename} from 'node:path';
const files=['platform/installation/src/apps-origin.ts','platform/installation/src/idp-configuration.ts','platform/installation/src/idp-file-prepare.ts','distribution/compose/config/nginx.conf','docs/own.md'];
test('POSIX host map changes require a full restart and preserve the previous configuration for standalone nginx and docs',()=>{
 const source=readFileSync(new URL('../cli/atualizar.sh',import.meta.url),'utf8');
 const fn=source.match(/^dev_plan\(\) \{[\s\S]*?^\}/m)[0].replaceAll('\r\n','\n');
 const script='set -eu\n'+fn+'\n'+files.map(file=>`dev_plan '${file}'\nif [ -n "$PLAN_FULL" ]; then printf full; fi\nprintf '|%s\\n' "$PLAN_GATEWAY"`).join('\n');
 // PATH bash can be the undistributed WSL launcher; use the Git installation shell already used by workspace.
 const gitExec=process.platform==='win32'?spawnSync('git',['--exec-path'],{encoding:'utf8'}).stdout.trim():'';
 const shell=process.platform==='win32'?join(gitExec,'..','..','..','bin','bash.exe'):'sh';
 const result=spawnSync(shell,['-s'],{input:script,encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stderr);assert.deepEqual(result.stdout.trim().split(/\r?\n/),['full|0','full|0','full|0','|1','|0']);
});
test('PowerShell regenerates identity before starting nginx',{skip:process.platform!=='win32'},()=>{
 const source=readFileSync(new URL('../cli/atualizar.ps1',import.meta.url),'utf8');
 const fn=source.slice(source.indexOf('function Get-DevPlan('),source.indexOf('function Get-DevBackupDirs'));
 const dir=mkdtempSync(join(tmpdir(),'dc-app-origin-')),script=join(dir,'case.ps1');
 try{
  writeFileSync(script,fn+'\n'+files.map(file=>`$plan=Get-DevPlan @('${file}'); [Console]::WriteLine(([bool]$plan.FullReason).ToString()+'|'+$plan.Gateway.ToString())`).join('\n'));
  const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-File',script],{encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr);assert.deepEqual(result.stdout.trim().split(/\r?\n/),['True|False','True|False','True|False','False|True','False|False']);
 }finally{
  const target=realpathSync(dir),parent=realpathSync(tmpdir());
  if(!resolve(target).startsWith(resolve(parent)+sep)||!basename(target).startsWith('dc-app-origin-'))throw Error('unexpected cleanup target');
  rmSync(target,{recursive:true,force:true});
 }
});
