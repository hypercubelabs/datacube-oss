import {readFileSync,writeFileSync} from 'node:fs';
const input=new URL('../../../connectors/hl7-v2/ingest.py',import.meta.url);
const source=readFileSync(input,'utf8').replace(/\r\n/g,'\n');
const generated=`// GERADO de connectors/hl7-v2/ingest.py; npm run generate:hl7.\nexport const hl7V2Source = ${JSON.stringify(source)};\n`;
const target=new URL('../src/generated/hl7-source.ts',import.meta.url);
if(process.argv.includes('--check')){
 if(readFileSync(target,'utf8')!==generated)throw new Error('HL7 v2 source outdated');
}else writeFileSync(target,generated);
