// Database function: single source embedded in the API image.
import {readFileSync,writeFileSync} from 'node:fs';
const source=readFileSync(new URL('../../../connectors/database/ingest.py',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const output=`// GERADO de connectors/database/ingest.py; npm run generate:database.\nexport const databaseFunctionSource = ${JSON.stringify(source)};\n`;
const target=new URL('../src/generated/database-source.ts',import.meta.url);
if(process.argv.includes('--check')){if(readFileSync(target,'utf8')!==output)throw new Error('fonte database desatualizada');}else writeFileSync(target,output);
