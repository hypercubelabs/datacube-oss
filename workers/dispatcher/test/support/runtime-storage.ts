// Own DAT-110 proof infrastructure. Do not use Compose, installation or existing volumes.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {resolve,sep} from 'node:path';
import {createServer} from 'node:net';
import {initPolaris,PolarisClient,S3Client,readPolarisCredential} from '../../../../platform/storage/src/index.ts';
import type {AdapterOptions} from '../../src/python-adapter.ts';

const exec=promisify(execFile);
const images={polaris:'apache/polaris@sha256:c3a05b12a6088a332a4f101a73cbcc38d2c4833179ea2d53cfa58a4f796c8486',admin:'apache/polaris-admin-tool@sha256:fd1075cf4b95d72d42540730eab083925f9df956e79920b2f24429c88054095e',s3:'chrislusf/seaweedfs@sha256:aba492e2a4e4c90bff795745e8e660affa1f09e7650f5981bd7bccd1a06cd931'};
async function docker(...args:string[]):Promise<string>{
  try{return (await exec('docker',args,{timeout:90_000,maxBuffer:1024*1024,windowsHide:true})).stdout.trim();}
  catch{throw new Error(`Docker refused ${args[0]} ${args[1]??''} on the DAT-110 infrastructure`);}
}
async function port():Promise<number>{const s=createServer();await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));const n=(s.address() as {port:number}).port;await new Promise<void>(r=>s.close(()=>r()));return n;}

export async function runtimeStorage(root:string){
  const adapterImage=process.env.DATACUBE_TEST_ADAPTER_IMAGE;
  if(!adapterImage||!/(?:@|^)sha256:[a-f0-9]{64}$/.test(adapterImage))throw new Error('DATACUBE_TEST_ADAPTER_IMAGE needs to be the dispatcher image by digest, with lock PyIceberg/PyArrow');
  const pg=process.env.DATACUBE_TEST_PG_CONTAINER??'dc110-pg';
  if(!/^dc110-[a-z0-9-]+$/.test(pg))throw new Error('PostgreSQL needs to belong to the dc110-* test');
  const pgUrl=new URL(process.env.DATACUBE_TEST_PG_ADMIN_URL??'');
  if(!['127.0.0.1','localhost'].includes(pgUrl.hostname))throw new Error('proof requires disposable local PostgreSQL');
  const nonce=randomBytes(5).toString('hex'),prefix='dc110-'+nonce,network=prefix+'-data',database='dc110_polaris_'+nonce;
  const dir=resolve(root,'.local',prefix),names:string[]=[];
  mkdirSync(dir,{recursive:true});
  const save=(file:string,value:string)=>writeFileSync(resolve(dir,file),value,{mode:0o600});
  const secret=()=>randomBytes(24).toString('hex');
  const rootSecret=secret(),polarisKey=secret(),polarisSecret=secret(),gatewayKey=secret(),gatewaySecret=secret();
  const s3Name=prefix+'-s3',polarisName=prefix+'-polaris',adapterName=prefix+'-adapter';
  const role=(name:string)=>'arn:aws:iam::000000000000:role/'+name;
  const trust=(user:string)=>({Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{AWS:'arn:aws:iam::000000000000:user/'+user},Action:'sts:AssumeRole'}]});
  save('iam.json',JSON.stringify({identities:[{name:'datacube-polaris',credentials:[{accessKey:polarisKey,secretKey:polarisSecret}],actions:['Read','List','Write','Tagging']},{name:'datacube-gateway',credentials:[{accessKey:gatewayKey,secretKey:gatewaySecret}],actions:['Read','List','Write','Tagging']}],sts:{tokenDuration:'15m',maxSessionLength:'1h',issuer:'datacube-sts',signingKey:secret()},roles:[{roleName:'DatacubeWarehouse',roleArn:role('DatacubeWarehouse'),trustPolicy:trust('datacube-polaris'),attachedPolicies:['DatacubeWarehouse']},{roleName:'DatacubeReader',roleArn:role('DatacubeReader'),trustPolicy:trust('datacube-gateway'),attachedPolicies:['DatacubeReadOnly']}],policies:[{name:'DatacubeWarehouse',document:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['s3:*'],Resource:['arn:aws:s3:::datacube','arn:aws:s3:::datacube/warehouse/*']}]}},{name:'DatacubeReadOnly',document:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['s3:GetObject'],Resource:['arn:aws:s3:::datacube/*']}]}}]}));
  save('bootstrap.yaml',`POLARIS:\n  client-id: dc110-root\n  client-secret: ${rootSecret}\n`);
  save('polaris.env',Object.entries({POLARIS_PERSISTENCE_TYPE:'relational-jdbc',QUARKUS_DATASOURCE_JDBC_URL:`jdbc:postgresql://${pg}:5432/${database}`,QUARKUS_DATASOURCE_USERNAME:decodeURIComponent(pgUrl.username),QUARKUS_DATASOURCE_PASSWORD:decodeURIComponent(pgUrl.password),JAVA_TOOL_OPTIONS:'-Xmx192m -XX:ActiveProcessorCount=2',POLARIS_REALM_CONTEXT_REALMS:'POLARIS',QUARKUS_OTEL_SDK_DISABLED:'true',AWS_REGION:'us-east-1',AWS_ACCESS_KEY_ID:polarisKey,AWS_SECRET_ACCESS_KEY:polarisSecret,'polaris.features."ALLOW_INSECURE_STORAGE_TYPES"':'true','polaris.features."ALLOW_S3_ENDPOINT_URL"':'true','polaris.readiness.ignore-severe-issues':'true'}).map(([k,v])=>`${k}=${v}`).join('\n'));
  let connected=false,createdDb=false,createdNetwork=false;
  const close=async()=>{
    for(const name of names.reverse())await docker('rm','-f',name).catch(()=>{});
    if(connected)await docker('network','disconnect',network,pg);
    if(createdNetwork)await docker('network','rm',network);
    if(createdDb)await docker('exec',pg,'psql','-U',decodeURIComponent(pgUrl.username),'-d','postgres','-v','ON_ERROR_STOP=1','-c',`DROP DATABASE ${database} WITH (FORCE)`);
    const local=resolve(root,'.local');
    if(!dir.startsWith(local+sep)||!/^dc110-[a-f0-9]{10}$/.test(prefix))throw new Error('directory out of the proof');
    rmSync(dir,{recursive:true,force:true});
  };
  const common=(name:string,memory:string)=>['--name',name,'--label','datacube.proof=DAT-110','--network',network,'--memory',memory,'--memory-swap',memory,'--cpus','1','--pids-limit','256','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--tmpfs','/tmp:size=64m,mode=1777','--mount',`type=bind,source=${dir},target=/proof,readonly`];
  try{
    // Bridge for test customers in the host; only published loopback ports.
    // The user code remains in the network=none sandbox outside this storage network.
    await docker('network','create','--label','datacube.proof=DAT-110',network);createdNetwork=true;
    await docker('network','connect',network,pg);connected=true;
    await docker('exec',pg,'psql','-U',decodeURIComponent(pgUrl.username),'-d','postgres','-v','ON_ERROR_STOP=1','-c',`CREATE DATABASE ${database}`);createdDb=true;
    const bootstrap=prefix+'-bootstrap';names.push(bootstrap);
    const log=await docker('run',...common(bootstrap,'448m'),'--user','10000:10001','--env-file',resolve(dir,'polaris.env'),'--entrypoint','java',images.admin,'-jar','/deployments/polaris-admin-tool.jar','bootstrap','--credentials-file=/proof/bootstrap.yaml');save('bootstrap.log',log);
    await docker('rm',bootstrap);names.pop();
    const s3Port=await port(),polarisPort=await port();
    names.push(s3Name);await docker('run','-d',...common(s3Name,'256m'),'--user','1000:1000','--tmpfs','/data:size=64m,uid=1000,gid=1000','-e','GOMEMLIMIT=160MiB','-p',`127.0.0.1:${s3Port}:8333`,images.s3,'mini',`-ip=${s3Name}`,'-ip.bind=0.0.0.0','-dir=/data','-bucket=datacube','-s3.config=/proof/iam.json','-s3.iam.config=/proof/iam.json','-s3.port.iceberg=0','-s3.port.lance=0','-webdav=false','-admin.ui=false','-master.telemetry=false');
    names.push(polarisName);await docker('run','-d',...common(polarisName,'512m'),'--user','10000:10001','--tmpfs','/deployments/data:size=16m,uid=10000,gid=10001,mode=0775','--env-file',resolve(dir,'polaris.env'),'-p',`127.0.0.1:${polarisPort}:8181`,images.polaris,'/opt/jboss/container/java/run/run-java.sh');
    const endpoint=`http://127.0.0.1:${polarisPort}`,credentialFile=resolve(dir,'publisher.json');
    await initPolaris({endpoint,root:{clientId:'dc110-root',clientSecret:rootSecret},catalog:'datacube',storage:{endpoint:`http://${s3Name}:8333`,region:'us-east-1',roleArn:role('DatacubeWarehouse'),allowedLocation:'s3://datacube/warehouse'},publisherCredentialFile:credentialFile,waitMs:60_000});
    names.push(adapterName);await docker('run','-d',...common(adapterName,'256m'),'--mount',`type=bind,source=${root},target=/repo,readonly`,'-e',`DATACUBE_POLARIS_ENDPOINT=http://${polarisName}:8181`,'-e','DATACUBE_POLARIS_CATALOG=datacube','-e','DATACUBE_POLARIS_CREDENTIAL_FILE=/proof/publisher.json','-e',`DATACUBE_STORAGE_ENDPOINT=http://${s3Name}:8333`,'-e','DATACUBE_STORAGE_REGION=us-east-1','-e','DATACUBE_ADAPTER_MEMORY_BYTES=268435456','-e','PYTHONPATH=/opt/pydeps:/repo/adapters/engines/iceberg-publisher/src','-e','PYTHONDONTWRITEBYTECODE=1','-e','ARROW_DEFAULT_MEMORY_POOL=system','-e','ARROW_IO_THREADS=2','-e','OMP_NUM_THREADS=2','-e','OPENBLAS_NUM_THREADS=1','--entrypoint','python',adapterImage,'-c','import time; time.sleep(3600)');
    // Checks the parser versions of files before using it in the proof.
    const versions=await docker('exec',adapterName,'python','-c','import pyiceberg,pyarrow;print(pyiceberg.__version__,pyarrow.__version__)');
    if(versions!=='0.10.0 21.0.0')throw new Error('adapter image differs from lock Iceberg');
    const adapter:AdapterOptions={python:'docker',entry:['exec','-i',adapterName,'python','-m','datacube_iceberg'],memoryBytes:256*1024**2,timeoutMs:60_000};
    const s3=new S3Client({endpoint:`http://127.0.0.1:${s3Port}`,bucket:'datacube',credentials:{accessKeyId:gatewayKey,secretAccessKey:gatewaySecret}});
    const polaris=new PolarisClient({endpoint,catalog:'datacube',credential:()=>readPolarisCredential(credentialFile)});
    return {s3,polaris,adapter,close};
  }catch(e){await close();throw e;}
}
