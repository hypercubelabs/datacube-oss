// Object storage function: single source embedded in the API image (even generate-database.mjs drawing).
import {readFileSync,writeFileSync} from 'node:fs';
const source=readFileSync(new URL('../../../connectors/object-storage/ingest.py',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const output=`// GERADO de connectors/object-storage/ingest.py; npm run generate:object-storage.\nexport const objectStorageFunctionSource = ${JSON.stringify(source)};\n`;
const target=new URL('../src/generated/object-storage-source.ts',import.meta.url);
if(process.argv.includes('--check')){if(readFileSync(target,'utf8')!==output)throw new Error('fonte object-storage desatualizada');}else writeFileSync(target,output);
