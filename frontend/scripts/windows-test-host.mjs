// Windows test host: preserves assertions and allows cwd produced by URL.pathname.
// NODE_OPTIONS=--import=file:///C:/.../frontend/scripts/windows-test-host.mjs
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
const original=childProcess.spawnSync;
childProcess.spawnSync=function(command,args,options){
 if(process.platform==='win32'&&typeof options?.cwd==='string'&&/^\/[A-Za-z]:\//.test(options.cwd))options={...options,cwd:decodeURIComponent(options.cwd.slice(1))};
 return original(command,args,options);
};
syncBuiltinESMExports();
await import('./loader/register.mjs');
