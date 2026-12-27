import test from 'node:test';
import assert from 'node:assert/strict';
import {validateJob,appEnvironment} from '../../../python/app_bridge_node.mjs';
const job=()=>({protocol:'datacube.app.v1',runtime:'node',port:8000,command:['node','app.js'],env:{LABEL:'own-proof'},files:{'app.js':12}});
test('Node Apps: header, paths, sizes and environment do not enlarge the sandbox',()=>{
 assert.equal(validateJob(job()).runtime,'node');
 for(const mutate of [j=>j.runtime='python',j=>j.port=80,j=>j.files={'../secret':1},j=>j.files={'a':1,'a-1':1,'a/b':1},j=>j.files={'app.js':4_194_305},j=>j.command=['npm','install'],j=>j.env={NODE_OPTIONS:'--inspect'},j=>j.env={TMPDIR:'/opt'},j=>j.env={NPM_CONFIG_OFFLINE:'false'},j=>j.env={DATACUBE_APP_RESOURCES_URL:'http://other/'},j=>j.resources='true',j=>{j.resources=true;j.port=8001;}]){
  const value=job();mutate(value);assert.throws(()=>validateJob(value),/invalid_app_job/);
 }
 assert.deepEqual(validateJob({...job(),command:['npm','run','start']}).command,['npm','run','start']);
});
test('Apps Node: child receives only explicit env and fixed doors, without inheriting supervisor secret',()=>{
 const prior=process.env.DATACUBE_TEST_PRIVATE;process.env.DATACUBE_TEST_PRIVATE='private-proof';
 try{const env=appEnvironment(validateJob(job()));assert.equal(env.DATACUBE_TEST_PRIVATE,undefined);assert.equal(env.LABEL,'own-proof');assert.equal(env.PORT,'8000');assert.equal(env.npm_config_offline,'true');assert.equal(env.npm_config_ignore_scripts,'true');assert.equal(env.NODE_OPTIONS,undefined);assert.equal(env.DATACUBE_APP_RESOURCES_URL,undefined);assert.equal(appEnvironment(validateJob({...job(),resources:true})).DATACUBE_APP_RESOURCES_URL,'http://127.0.0.1:8001/sql');}finally{if(prior===undefined)delete process.env.DATACUBE_TEST_PRIVATE;else process.env.DATACUBE_TEST_PRIVATE=prior;}
});
