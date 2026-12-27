// Apps requirements.txt: PEP 440 specifiers and markers against what runtime has already installed (nothing is installed over the network).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Refusal} from '@datacube/contracts-ts';
import {deploymentSource} from '../../src/hosted-apps/source.ts';
import {evaluateMarker,parseSpec,specHolds} from '../../src/hosted-apps/requirements.ts';
import type {ChannelInfo} from '../../../apps/src/hosted-channel.ts';

const info=(packages:Record<string,string>):ChannelInfo=>({runtimes:[{id:'apps-python',runtime:'python',packages}],memoryBytes:268435456,nanoCpus:1_000_000_000,maxRunning:1,running:0});
const file=(path:string,text:string)=>({path,content:Buffer.from(text).toString('base64')});
const deploy=(requirements:string,packages:Record<string,string>,extra:Array<{path:string;content:string}>=[])=>deploymentSource({files:[file('app.py','print(1)'),file('requirements.txt',requirements),...extra]},info(packages));
const message=(run:()=>unknown)=>{try{run();}catch(e){assert.ok(e instanceof Refusal);assert.equal(e.status,422);assert.equal(e.code,'capability_unsupported');assert.ok(e.details.some(d=>d.field==='requirements.txt'));return e.extras?.message??'';}return assert.fail('expected refusal');};
const holds=(version:string,spec:string)=>spec.split(',').every(part=>specHolds(version,parseSpec(part)!));

test('PEP 440: operators, jokers, pre-release, post, time and place',()=>{
 assert.ok(holds('3.1.3','~=3.1.0')&&holds('3.1.3','~=3.1')&&!holds('3.2','~=3.1.0')&&!holds('3.2','~=4.0')&&holds('2.3.3','~=2.3.3')&&!holds('2.3.2','~=2.3.3'));
 assert.ok(holds('1.4.2','==1.4.*')&&!holds('1.5.0','==1.4.*')&&holds('1.0','==1.0.0')&&holds('1.0+local','==1.0')&&!holds('1.0+local','==1.0+other'));
 assert.ok(holds('2.0','>=1.9,<3,!=2.5')&&!holds('2.5','>=1.9,<3,!=2.5'));
 assert.ok(!holds('3.0','<3')&&!holds('3.0rc1','<3')&&holds('2.9','<3')&&!holds('3.0.post1','>3')&&holds('3.0.1','>3'));
 assert.ok(!holds('1.0rc1','<1.0')&&holds('1.0rc1','>=1.0rc1')&&holds('1.0.dev1','<1.0a1')&&holds('1.0.post1','>=1.0'));
 assert.ok(holds('1!1.0','>=2')&&!holds('1.0','>=1!0.5')&&holds('1.0-1','==1.0.post1')&&holds('2.0','===2.0')&&!holds('2.0','===2.0.0'));
 assert.equal(parseSpec('~=1'),null);assert.equal(parseSpec('>=1.*'),null);assert.equal(parseSpec('=>1'),null);assert.equal(parseSpec('latest'),null);
});
test('Environment markers are evaluated',()=>{
 assert.equal(evaluateMarker('python_version>="3.9"'),true);assert.equal(evaluateMarker("python_version < '3.8'"),false);
 assert.equal(evaluateMarker('sys_platform=="win32" or (os_name=="posix" and python_version>="3.10")'),true);
 assert.equal(evaluateMarker('platform_system != "Linux"'),false);assert.equal(evaluateMarker('"linux" in sys_platform'),true);assert.equal(evaluateMarker('extra=="x"'),false);
 assert.throws(()=>evaluateMarker('python_full_version>="3.12.4"'),Refusal);assert.throws(()=>evaluateMarker('nothing=="x"'),Refusal);assert.throws(()=>evaluateMarker('python_version >='),Refusal);
});
test('requirements.txt: accepts specifiers when installed version satisfies',()=>{
 const packages={flask:'3.1.3',pandas:'2.3.3','python-dotenv':'1.2.4',requests:'2.34.2'};
 const text='# comentário\n\nFlask[async]~=3.1.0  # inline\npandas >=2.0, <3 ; python_version >= "3.9"\npython_dotenv==1.2.*\nrequests (>=2.30,!=2.31.0)\nnumpy>=9 ; python_version < "3.8"\nwindows-only ; sys_platform == "win32"\n';
 assert.equal(deploy(text,packages).runtime,'python');
 assert.equal(deploy('flask \\\n  ~=3.1\n',packages).runtime,'python');
});
test('requirements.txt: refusal with legible motive',()=>{
 const packages={flask:'3.2',pandas:'2.3.3'};
 assert.equal(message(()=>deploy('flask~=4.0\n',packages)),'flask~=4.0 is not satisfied by installed 3.2.');
 assert.equal(message(()=>deploy('streamlit\n',packages)),'streamlit: package streamlit is not available in this runtime.');
 assert.match(message(()=>deploy('flask>=3,<3.2\n',packages)),/flask>=3,<3\.2 is not satisfied by installed 3\.2/);
 assert.match(message(()=>deploy('flask @ https://x.invalid/f.whl\n',packages)),/direct URL/);
 assert.match(message(()=>deploy('--index-url https://x.invalid/simple\nflask\n',packages)),/--index-url.*not supported/);
 assert.match(message(()=>deploy('-r other.txt\n',packages)),/other\.txt is named in requirements\.txt but is not part of the deployment/);
 assert.match(message(()=>deploy('flask==3.2 --hash=sha256:abc\n',packages)),/options/);
 assert.match(message(()=>deploy('flask>>3\n',packages)),/not a valid version specifier/);
 assert.match(message(()=>deploy('flask; python_full_version>"3.12.1"\n',packages)),/python_full_version/);
});
test('requirements.txt: -r e -c only accept files from the deploy itself',()=>{
 const packages={flask:'3.1.3',certifi:'2026.10.18'};
 assert.equal(deploy('-c constraints.txt\nflask~=3.1\ncertifi\n',packages,[file('constraints.txt','# c\ncertifi>=2026.10.18\n')]).runtime,'python');
 assert.equal(message(()=>deploy('-c constraints.txt\ncertifi\n',{certifi:'2025.1.1'},[file('constraints.txt','certifi>=2026.10.18\n')])),'certifi>=2026.10.18 is not satisfied by installed 2025.1.1 (constraint).');
 assert.equal(deploy('-r base.txt\n',packages,[file('base.txt','flask\n')]).runtime,'python');
 assert.match(message(()=>deploy('-r ../x.txt\n',packages)),/outside the app/);
 assert.match(message(()=>deploy('-r a.txt\n',packages,[file('a.txt','-r a.txt\n')])),/more than once/);
});

// requirements.txt (and constraints.txt) content of github.com/databricks/app-templates, copied as text in 12/11/2026.
const constraints='# Minimum safe versions for packages that templates pull in transitively.\n\ncertifi>=2026.10.18\n';
const templates:Record<string,string>={
 gradio:'-c constraints.txt\ngradio~=6.31.0\npandas~=2.3.3\n',
 streamlit:'-c constraints.txt\nstreamlit~=1.66.1\npandas~=2.3.3\n',
 dash:'-c constraints.txt\ndash~=2.18.2\ndash-bootstrap-components~=1.7.1\npandas~=2.2.3\nplotly~=5.24.1\ndatabricks-sql-connector~=3.7.5\ndatabricks-sdk~=0.157.0\npython-dotenv~=1.2.4\ndash-ag-grid~=31.3.1\n',
 flask:'-c constraints.txt\ndatabricks-sdk~=0.157.0\npandas~=2.3.3\nflask~=3.1.3\npython-dotenv~=1.2.4\n',
};
test('Official templates: accepted when runtime has packages in the requested versions',()=>{
 const runtime={gradio:'6.31.0',streamlit:'1.66.1',pandas:'2.3.3',flask:'3.1.3','databricks-sdk':'0.157.1','python-dotenv':'1.2.4',certifi:'2026.10.18',dash:'2.18.2','dash-bootstrap-components':'1.7.1',plotly:'5.24.1','databricks-sql-connector':'3.7.5','dash-ag-grid':'31.3.1'};
 for(const [name,text] of Object.entries(templates)){
  const ok=name==='dash'?{...runtime,pandas:'2.2.3'}:runtime;
  assert.equal(deploy(text,ok,[file('constraints.txt',constraints)]).runtime,'python',name);
 }
});
test('Official templates against the real lock of runtime Apps: refusal tells what is missing',()=>{
 const packages:Record<string,string>={};
 for(const line of readFileSync(new URL('../../../../adapters/runtimes/apps-python-3.12/requirements.lock',import.meta.url),'utf8').split('\n')){const m=/^([A-Za-z0-9_.-]+)==(\S+)/.exec(line);if(m)packages[m[1]!.toLowerCase().replace(/[-_.]+/g,'-')]=m[2]!;}
 const result=Object.fromEntries(Object.entries(templates).map(([name,text])=>{try{deploy(text,packages,[file('constraints.txt',constraints)]);return [name,'accepted'];}catch(e){return [name,(e as Refusal).extras?.message??'refused'];}}));
 console.log(JSON.stringify(result));
 for(const text of Object.values(result))assert.ok(text==='accepted'||/is not satisfied by installed|is not available in this runtime/.test(text),text);
});

test('package name equal to a prototype property (builder, toString) is refused as not installed without 500', () => {
 for (const name of ['constructor', 'toString', '__proto__']) {
  assert.throws(() => deploy(`${name}\n`, { flask: '3.1.0' }), (e: unknown) => e instanceof Refusal && (e as { status?: number }).status === 422);
  assert.throws(() => deploy(`${name}>=1\n`, { flask: '3.1.0' }), (e: unknown) => e instanceof Refusal);
 }
});
