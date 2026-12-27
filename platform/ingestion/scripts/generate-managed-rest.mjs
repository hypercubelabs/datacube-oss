import {readFileSync,writeFileSync} from 'node:fs';
const input=new URL('../../../connectors/managed/rest_source.py',import.meta.url);
const source=readFileSync(input,'utf8').replace(/\r\n/g,'\n');
const generated=`// GERADO de connectors/managed/rest_source.py; npm run generate:managed-rest.\nexport const managedRestSource = ${JSON.stringify(source)};\n`;
const target=new URL('../src/generated/managed-rest-source.ts',import.meta.url);
if(process.argv.includes('--check')){
 if(readFileSync(target,'utf8')!==generated)throw new Error('outdated managed REST runtime source');
}else writeFileSync(target,generated);
