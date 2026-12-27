import {readFileSync,writeFileSync} from 'node:fs';
const input=new URL('../../../connectors/dicomweb/ingest.py',import.meta.url);
const source=readFileSync(input,'utf8').replace(/\r\n/g,'\n');
const generated=`// GERADO de connectors/dicomweb/ingest.py; npm run generate:dicomweb.\nexport const dicomwebSource = ${JSON.stringify(source)};\n`;
const target=new URL('../src/generated/dicomweb-source.ts',import.meta.url);
if(process.argv.includes('--check')){
 if(readFileSync(target,'utf8')!==generated)throw new Error('fonte DICOMweb desatualizada');
}else writeFileSync(target,generated);
