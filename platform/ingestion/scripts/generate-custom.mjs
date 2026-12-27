// Platform control code and LakeflowConnect function in the same isolated artifact.
import {readFileSync,writeFileSync} from 'node:fs';
const source=['custom/proxy.py','kafka/transport.py','custom/ingest.py']
 .map(name=>readFileSync(new URL('../../../connectors/'+name,import.meta.url),'utf8').replace(/\r\n/g,'\n').trimEnd())
 .join('\n\n')+'\n';
const generated=`// GERADO de connectors/custom; npm run generate:custom.\nexport const customFunctionSource = ${JSON.stringify(source)};\n`;
const target=new URL('../src/generated/custom-source.ts',import.meta.url);
if(process.argv.includes('--check')){
 if(readFileSync(target,'utf8')!==generated)throw new Error('Custom Font Unupdated Connector');
}else writeFileSync(target,generated);
