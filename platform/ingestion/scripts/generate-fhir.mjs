import {readFileSync,writeFileSync} from 'node:fs';
const input=new URL('../../../connectors/fhir/ingest.py',import.meta.url);
const source=readFileSync(input,'utf8').replace(/\r\n/g,'\n');
const generated=`// GERADO de connectors/fhir/ingest.py; npm run generate:fhir.\nexport const fhirR4Source = ${JSON.stringify(source)};\n`;
const target=new URL('../src/generated/fhir-source.ts',import.meta.url);
if(process.argv.includes('--check')){
 if(readFileSync(target,'utf8')!==generated)throw new Error('FHIR R4 source outdated');
}else writeFileSync(target,generated);
