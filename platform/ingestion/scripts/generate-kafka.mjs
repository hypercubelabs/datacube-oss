import {readFileSync,writeFileSync} from 'node:fs';
const input=new URL('../../../connectors/kafka/ingest.py',import.meta.url);
const source=readFileSync(input,'utf8').replace(/\r\n/g,'\n');
const generated=`// GERADO de connectors/kafka/ingest.py; npm run generate:kafka.\nexport const kafkaSource = ${JSON.stringify(source)};\n`;
const target=new URL('../src/generated/kafka-source.ts',import.meta.url);
if(process.argv.includes('--check')){
 if(readFileSync(target,'utf8')!==generated)throw new Error('fonte Kafka desatualizada');
}else writeFileSync(target,generated);
