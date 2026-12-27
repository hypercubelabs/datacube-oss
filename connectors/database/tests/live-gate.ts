// Only local evidence: the authorization calls the production permit holder in the test process, with real PostgreSQL/RLS/cofre.
import { readFileSync, writeFileSync } from 'node:fs';
import { createDatabaseGate } from '../egress.ts';
const config = JSON.parse(readFileSync('/proof/gate.json', 'utf8'));
const gate = createDatabaseGate({key:Buffer.from(config.key,'base64'),destinations:config.destinations,
  authorize:async cap=>{
    try {const response=await fetch(config.authorize,{method:'POST',headers:{authorization:`Bearer ${config.authorization}`,'content-type':'application/json'},body:JSON.stringify(cap),signal:AbortSignal.timeout(5000)});return response.status===204;}
    catch {return false;}
  }});
await gate.listen('/socket/database-egress.sock');
writeFileSync('/socket/ready','ready');
for(const signal of ['SIGTERM','SIGINT'] as const)process.on(signal,()=>{void gate.close();});
