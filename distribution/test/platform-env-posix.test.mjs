// Privacy: The updater calls dc in context .
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const source=readFileSync(new URL('../cli/datacube.sh',import.meta.url),'utf8');
const functions=['dc','write_platform_env_snapshot'].map(name=>source.match(new RegExp('^'+name+'\\(\\) \\{[\\s\\S]*?^\\}','m'))[0]).join('\n').replaceAll('\r\n','\n');
test('POSIX permission and publication errors abort sourced scripts',{skip:process.platform==='win32'&&'prova executada no shell POSIX da imagem oficial'},()=>{
 for(const operation of ['protect-directory','chmod','mv','destination-directory']){
  const dir=mkdtempSync(join(tmpdir(),'dc-snapshot-failure-')),home=join(dir,'home'),log=join(dir,'compose.log');mkdirSync(join(home,'secrets'),{recursive:true});
  if(operation==='destination-directory')mkdirSync(join(home,'secrets','platform_env'));else writeFileSync(join(home,'secrets','platform_env'),'original ficticio');
  const script=join(dir,'case.sh');
  writeFileSync(script,`#!/bin/sh
set -eu
EXTERNAL_SOURCES_ON=0; DEV_MODE_ON=0; COMPOSE_FILE=unused
fail(){ exit 1; }
docker(){ printf 'called' >> "$PROOF_LOG"; }
chmod(){ if [ "$OPERATION" = protect-directory ] && [ "$1" = 0700 ]; then return 1; fi; if [ "$OPERATION" = chmod ] && [ "$1" = 0444 ]; then return 1; fi; command chmod "$@"; }
mv(){ if [ "$OPERATION" = mv ]; then return 1; fi; command mv "$@"; }
${functions}
dc run --rm runtime-register || fail
`);
  try{
   const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('DATACUBE_PLATFORM_')));
   const result=spawnSync('sh',[script],{encoding:'utf8',env:{...env,DATACUBE_HOME:home,DATACUBE_PROJECT:'fixture',DATACUBE_PLATFORM_EMAIL_PASSWORD:'new fake secret',PROOF_LOG:log,OPERATION:operation},timeout:10000});
   assert.notEqual(result.status,0,operation);
   if(operation==='destination-directory')assert.deepEqual(readdirSync(join(home,'secrets','platform_env')),[]);else assert.equal(readFileSync(join(home,'secrets','platform_env'),'utf8'),'original ficticio',operation);
   assert.ok(!readdirSync(dir).includes('compose.log'),operation+' não pode iniciar Compose');assert.deepEqual(readdirSync(join(home,'secrets')),['platform_env']);assert.ok(!(result.stdout+result.stderr).includes('new fake secret'));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
});
