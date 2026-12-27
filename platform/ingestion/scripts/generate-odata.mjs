// OData function: single source embedded in the API image.
import {readFileSync,writeFileSync} from 'node:fs';
const source=readFileSync(new URL('../../../connectors/odata/ingest.py',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const output=`// GERADO de connectors/odata/ingest.py; npm run generate:odata.\nexport const odataFunctionSource = ${JSON.stringify(source)};\n`;
const target=new URL('../src/generated/odata-source.ts',import.meta.url);
if(process.argv.includes('--check')){if(readFileSync(target,'utf8')!==output)throw new Error('fonte odata desatualizada');}else writeFileSync(target,output);
