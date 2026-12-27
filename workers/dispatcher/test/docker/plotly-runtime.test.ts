// DAT-248: rotates the figure of the notebook with the versioned runtime, by the real proxy and sandbox.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import {pythonSource} from '../../../../platform/notebooks/src/python.ts';
import {envelope} from '../../../../platform/notebooks/src/model.ts';
import {createDockerProxy} from '../../src/docker-proxy.ts';
import {createDockerClient} from '../../src/docker-client.ts';
import {profileFromAdapter,treeDigestOf} from '../../src/profiles.ts';
import {dockerSandbox} from '../../src/sandbox.ts';

const root=fileURLToPath(new URL('../../../../',import.meta.url));
const libs=process.env.DATACUBE_PYTHON_DATA_V2_LIBS;
test('python-3.12-data@2 produces a Plotly picture in the notebook envelope, with read-only libraries', {
  skip:!libs?'configure DATACUBE_PYTHON_DATA_V2_LIBS':false,
  timeout:120000,
},async()=>{
  const adapter=JSON.parse(readFileSync(new URL('../../../../adapters/engines/python-data-v2/adapter.json',import.meta.url),'utf8'));
  const profile=profileFromAdapter(adapter,root,libs);
  assert.equal(treeDigestOf(profile.libs!.dir),profile.libs!.treeDigest);
  assert.equal(profile.environment,'python-3.12-data@2');
  const socketPath=process.env.DATACUBE_DOCKER_SOCKET??(process.platform==='win32'?'//./pipe/docker_engine':'/var/run/docker.sock');
  const proxy=createDockerProxy({upstream:{socketPath},profiles:[profile]});
  try{
    const client=createDockerClient(await proxy.listen({host:'127.0.0.1',port:0}));
    await client.ping();
    const id='plotly-'+randomBytes(5).toString('hex');
    const result=await dockerSandbox(client)({
      profile,worker:id,attempt:id,memoryBytes:256*1024**2,timeoutMs:60000,cpuSeconds:20,outputBytes:1048576,
      job:{entrypoint:'main',parameters:{},secrets:{},source:pythonSource(`
import os
import plotly
import plotly.graph_objects as go

print(plotly.__version__, os.getuid(), os.access('/opt/datacube-libs', os.W_OK))
display(go.Figure(data=[go.Bar(x=['jan','fev'], y=[3,5])], layout={'title':'Retiradas'}))
`)},
    });
    assert.equal(result.outcome,'ok',JSON.stringify(result));
    const shown=envelope(result.value,{figures:true});
    assert.equal(shown.failed,false,JSON.stringify(shown));
    const [text,plot]=shown.outputs;
    assert.equal(text?.kind,'text');
    assert.equal(text?.text,'6.9.0 10001 False\n');
    assert.equal(plot?.kind,'plotly');
    assert.deepEqual(plot?.figure?.data[0]?.y,[3,5]);
  }finally{await proxy.close();}
});
